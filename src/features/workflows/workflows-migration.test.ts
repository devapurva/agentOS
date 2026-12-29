import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const migration = readFileSync(
    path.resolve(
        import.meta.dirname,
        "../../../supabase/migrations/20261230000000_workflows.sql",
    ),
    "utf8",
);

// These tests only inspect the SQL text. Runtime behavior is covered by
// workflows-database.test.ts, which executes the migration.
describe("workflow migration integrity contract", () => {
    it("validates the complete definition boundary in PostgreSQL", () => {
        expect(migration).toContain(
            "create function public.workflow_definition_is_valid(value jsonb)",
        );
        expect(migration).toContain(
            "value - array['schemaVersion', 'nodes', 'edges']",
        );
        expect(migration).toContain("value -> 'schemaVersion' <> '1'::jsonb");
        expect(migration).toContain("jsonb_array_length(value -> 'nodes') > 200");
        expect(migration).toContain("jsonb_array_length(value -> 'edges') > 500");
        expect(migration).toContain("node ->> 'type' not in (");
        expect(migration).toContain("node -> 'position' -> 'x') <> 'number'");
        expect(migration).toContain("node -> 'data' -> 'label') <> 'string'");
        expect(migration).toContain("edge ->> 'sourceHandle' not in ('true', 'false')");
        expect(migration).toContain("with recursive paths(source_id, target_id)");
        expect(migration).toContain(
            "workflow_definition_is_valid(definition)",
        );
        expect(migration).toContain(
            "pg_catalog.octet_length(definition::text) <= 1048576",
        );
    });

    it("rejects SQL NULL before any other check", () => {
        expect(migration).toMatch(
            /\nbegin\n(?:\s*--.*\n)*\s*if value is null then\s+return false;/,
        );
    });

    it("qualifies cycle-check columns that share names with variables", () => {
        expect(migration).toContain(
            "from paths where paths.source_id = paths.target_id",
        );
    });

    it.each<[string, RegExp]>([
        ["labels", /js_whitespace constant text :=([^;]+);/],
        ["names", /btrim\(\s*name,([^)]+)\)/],
    ])("trims exactly the characters JavaScript trims from %s", (_field, list) => {
        const sqlWhitespace = [
            ...(migration.match(list)?.[1] ?? "").matchAll(/\\u([0-9A-F]{4})/g),
        ].map(([, hex]) => Number.parseInt(hex, 16));
        // Every whitespace character JavaScript trims is in the BMP.
        const jsWhitespace = Array.from({ length: 0x10000 }, (_, code) => code)
            .filter((code) => String.fromCharCode(code).trim() === "");

        expect(sqlWhitespace).toEqual(jsWhitespace);
        expect(migration).toContain(
            "pg_catalog.btrim(node -> 'data' ->> 'label', js_whitespace)",
        );
    });

    it("protects workflow identity with a revoked direct function", () => {
        expect(migration).toContain(
            "create function public.prevent_workflow_identity_change()",
        );
        expect(migration).toContain(
            "new.id is distinct from old.id or new.user_id is distinct from old.user_id",
        );
        expect(migration).toContain(
            "raise exception 'Workflow identity columns are immutable.'",
        );
        expect(migration).toContain(
            "revoke all on function public.prevent_workflow_identity_change() from public, anon, authenticated",
        );
        expect(migration).toContain(
            "create trigger workflows_prevent_identity_change",
        );
    });

    it("keeps the existing owner policies and revision-compatible grants", () => {
        expect(migration).toContain(
            "grant select, insert, update, delete on public.workflows to authenticated",
        );
        expect(migration).toMatch(
            /for update to authenticated[\s\S]*using \(\(select auth\.uid\(\)\) = user_id\)[\s\S]*with check \(\(select auth\.uid\(\)\) = user_id\)/,
        );
    });
});
