/**
 * Executes the workflow migrations in PGlite, an in-memory PostgreSQL, and
 * checks what the database itself accepts. Supabase's auth schema, roles and
 * default privileges are minimal stand-ins, and requests made through the
 * Data API are imitated with SET ROLE.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import {
    afterAll,
    beforeAll,
    beforeEach,
    describe,
    expect,
    it,
    vi,
} from "vitest";
import {
    workflowEventSchema,
    type WorkflowEvent,
} from "@/features/workflows/engine/events";
import { replayEvents } from "@/features/workflows/engine/replay";
import * as engine from "@/features/workflows/engine/test-helpers";
import { ENGINE_MAX_TEXT_LENGTH } from "@/features/workflows/engine/types";
import {
    WORKFLOW_ID_MAX_LENGTH,
    WORKFLOW_MAX_NODES,
} from "@/features/workflows/workflows-data";
import {
    createWorkflow,
    getWorkflow,
    updateWorkflow,
    type WorkflowsSupabaseClient,
} from "@/features/workflows/workflows-repository";
import {
    createWorkflowSchema,
    workflowDefinitionSchema,
} from "@/features/workflows/workflows-schema";

vi.mock("server-only", () => ({}));

// Applied in filename order, as Supabase applies them.
const earlierMigrations = [
    // Provides public.set_updated_at(), which the workflows table relies on.
    "20261222000000_database_foundation.sql",
    "20261229000000_activity_events.sql",
];
const workflowMigrations = [
    "20261230000000_workflows.sql",
    "20261231000000_workflow_node_config.sql",
    "20270101000000_workflow_runs.sql",
    "20270102000000_workflow_run_concurrency_limit.sql",
    "20270103000000_workflow_run_pause_resume.sql",
];
const migrations = [...earlierMigrations, ...workflowMigrations];

const readMigration = (file: string) =>
    readFileSync(
        path.resolve(
            import.meta.dirname,
            "../../../supabase/migrations",
            file,
        ),
        "utf8",
    );

const SUPABASE_STAND_INS = `
    create role anon nologin;
    create role authenticated nologin;
    create role service_role nologin bypassrls;
    create schema auth;
    create table auth.users (id uuid primary key);
    create function auth.uid() returns uuid language sql stable as
        $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema auth, public to anon, authenticated;
    alter default privileges in schema public
        grant all on functions to anon, authenticated;
`;

const OWNER = "a1111111-1111-4111-8111-111111111111";
const OTHER = "b1111111-1111-4111-8111-111111111111";

const db = new PGlite();

beforeAll(async () => {
    await db.exec(SUPABASE_STAND_INS);
    for (const file of migrations) {
        await db.exec(readMigration(file));
    }
    await db.query("insert into auth.users (id) values ($1), ($2)", [
        OWNER,
        OTHER,
    ]);
}, 60_000);

afterAll(() => db.close());

// Runs left by one test would count against the per-user limits of the next:
// the ones still running against the concurrency limit, and every recent one
// against the rate limit. Running ones are removed and the rest are made old,
// because some suites keep runs made once for all their tests. The limits
// themselves are tested in "the per-user limit on running runs" and "the
// per-user rate limit".
beforeEach(async () => {
    await db.exec(
        "delete from public.workflow_runs where status in ('running', 'paused')",
    );
    await db.exec(
        "update public.workflow_runs set created_at = created_at - interval '1 day'",
    );
});

const node = (id: string, type = "agent", label = "L") => ({
    id,
    type,
    position: { x: 1, y: 2 },
    data: { label },
});
const edge = (id: string, source: string, target: string, extra = {}) => ({
    id,
    source,
    target,
    ...extra,
});
const def = (nodes: unknown[], edges: unknown[] = []) => ({
    schemaVersion: 1,
    nodes,
    edges,
});
const labelled = (label: string) => def([node("a", "agent", label)]);
const ab = [node("a"), node("b")];
const abc = [...ab, node("c")];

async function sqlAccepts(value: unknown) {
    const { rows } = await db.query<{ ok: boolean }>(
        "select public.workflow_definition_is_valid($1::text::jsonb) as ok",
        [JSON.stringify(value)],
    );
    return rows[0].ok;
}
const zodAccepts = (value: unknown) =>
    workflowDefinitionSchema.safeParse(value).success;

/** Runs as a signed-in user, or as anon when the ID is null. */
async function as<T>(
    userId: string | null,
    run: () => Promise<T>,
    database = db,
) {
    await database.query("select set_config('request.jwt.claim.sub', $1, false)", [
        userId ?? "",
    ]);
    await database.exec(`set role ${userId ? "authenticated" : "anon"}`);
    try {
        return await run();
    } finally {
        await database.exec("reset role");
    }
}

/** "ok", or the SQLSTATE the statement failed with. */
const outcome = (statement: Promise<unknown>) =>
    statement.then(
        () => "ok",
        (error: { code: string }) => error.code,
    );

const CHECK_VIOLATION = "23514";
const NOT_NULL_VIOLATION = "23502";
const RLS_VIOLATION = "42501";

const insert = (owner: string, definition: unknown, name = "W") =>
    db.query<{ id: string }>(
        `insert into public.workflows (user_id, name, definition)
         values ($1, $2, $3::text::jsonb) returning id`,
        [
            owner,
            name,
            definition === null ? null : JSON.stringify(definition),
        ],
    );

describe("definition validation agrees with the server-side schema", () => {
    it.each<[string, unknown, boolean]>([
        ["80 ASCII characters", labelled("a".repeat(80)), true],
        ["81 ASCII characters", labelled("a".repeat(81)), false],
        ["80 astral characters", labelled("😀".repeat(80)), true],
        ["81 astral characters", labelled("😀".repeat(81)), false],
        ["80 code points of combining pairs", labelled("e\u0301".repeat(40)), true],
        ["82 code points of combining pairs", labelled("e\u0301".repeat(41)), false],
        ["an empty label", labelled(""), false],
        ["a label of EM SPACE", labelled("\u2003"), false],
        ["mixed whitespace", labelled(" \t\n\u2003\u3000\uFEFF"), false],
        ["a padded label", labelled(`\u2003${"a".repeat(80)}\n`), true],
        ["a zero-width space", labelled("\u200B"), true],
        ["a 64-character ID", def([node("😀".repeat(64))]), true],
        ["a 65-character ID", def([node("a".repeat(65))]), false],
        ["an empty ID", def([node("")]), false],
        ["an empty draft", def([]), true],
        ["disconnected nodes", def(ab), true],
        ["JSON null", null, false],
        ["an array", [], false],
        ["a missing node list", { schemaVersion: 1, edges: [] }, false],
        ["another schema version", { ...def([]), schemaVersion: 2 }, false],
        ["an unknown key", { ...def([]), extra: true }, false],
        ["a null node", def([null]), false],
        ["an unknown node type", def([node("a", "loop")]), false],
        ["a numeric ID", def([{ ...node("a"), id: 1 }]), false],
        ["a null label", def([{ ...node("a"), data: { label: null } }]), false],
        ["a text coordinate", def([{ ...node("a"), position: { x: "1", y: 0 } }]), false],
        ["a coordinate out of range", def([{ ...node("a"), position: { x: 1_000_001, y: 0 } }]), false],
        ["duplicate node IDs", def([node("a"), node("a")]), false],
        ["duplicate edge IDs", def(abc, [edge("1", "a", "b"), edge("1", "a", "c")]), false],
        ["a duplicate connection", def(ab, [edge("1", "a", "b"), edge("2", "a", "b")]), false],
        ["a self-loop", def(ab, [edge("1", "a", "a")]), false],
        ["a two-node cycle", def(ab, [edge("1", "a", "b"), edge("2", "b", "a")]), false],
        ["a three-node cycle", def(abc, [edge("1", "a", "b"), edge("2", "b", "c"), edge("3", "c", "a")]), false],
        ["an acyclic diamond", def([...abc, node("d")], [edge("1", "a", "b"), edge("2", "a", "c"), edge("3", "b", "d"), edge("4", "c", "d")]), true],
        ["a missing endpoint", def(ab, [edge("1", "a", "z")]), false],
        ["an edge into an input", def([node("a"), node("b", "input")], [edge("1", "a", "b")]), false],
        ["an edge from an output", def([node("a", "output"), node("b")], [edge("1", "a", "b")]), false],
        ["both condition branches", def([node("a", "condition"), node("b")], [edge("1", "a", "b", { sourceHandle: "true" }), edge("2", "a", "b", { sourceHandle: "false" })]), true],
        ["a condition edge without a branch", def([node("a", "condition"), node("b")], [edge("1", "a", "b")]), false],
        ["a branch on another node type", def(ab, [edge("1", "a", "b", { sourceHandle: "true" })]), false],
        ["201 nodes", def(Array.from({ length: 201 }, (_, i) => node(`n${i}`))), false],
    ])("%s", async (_name, value, expected) => {
        expect({ sql: await sqlAccepts(value), zod: zodAccepts(value) }).toEqual({
            sql: expected,
            zod: expected,
        });
    });

    it("accepts a graph at both size limits", async () => {
        const nodes = Array.from({ length: 200 }, (_, i) => node(`n${i}`));
        // A 199-node chain plus shortcuts: long paths for the cycle check.
        const edges = [1, 2, 3]
            .flatMap((step) =>
                Array.from({ length: 200 - step }, (_, i) =>
                    edge(`e${step}-${i}`, `n${i}`, `n${i + step}`),
                ),
            )
            .slice(0, 500);
        expect(edges).toHaveLength(500);
        expect(await sqlAccepts(def(nodes, edges))).toBe(true);
    });

    it("trims the same characters as JavaScript", async () => {
        const disagreements: number[] = [];
        for (let code = 1; code <= 0xffff; code += 1) {
            if (code >= 0xd800 && code <= 0xdfff) continue;
            const character = String.fromCharCode(code);
            // Every JavaScript whitespace character, plus their neighborhoods.
            if (character.trim() !== "" && code >= 0x3100 && code <= 0xfe00) {
                continue;
            }
            const value = labelled(character);
            if ((await sqlAccepts(value)) !== zodAccepts(value)) {
                disagreements.push(code);
            }
        }
        expect(disagreements).toEqual([]);
    }, 60_000);

    it("returns false for SQL NULL", async () => {
        const { rows } = await db.query(
            "select public.workflow_definition_is_valid(null) as ok",
        );
        expect(rows).toEqual([{ ok: false }]);
    });
});

const configured = (type: string, config: unknown) =>
    def([{ ...node("a", type), data: { label: "L", config } }]);

// Both sides limit length in code points, not in the UTF-16 code units that
// String.prototype.length counts: 501 emoji fit within a limit of 1000.
const characterClasses: [string, string][] = [
    ["ASCII", "a"],
    ["BMP", "\u6F22"],
    ["supplementary-plane", "\u{1F600}"],
];
const around = (limit: number) =>
    characterClasses.flatMap(([kind, character]) =>
        [limit - 1, limit, limit + 1].map(
            (length): [number, string, string, boolean] => [
                length,
                kind,
                character.repeat(length),
                length <= limit,
            ],
        ),
    );

describe("length limits agree with the server-side schema", () => {
    const fields: [string, number, (text: string) => unknown][] = [
        ["node label", 80, labelled],
        ["node ID", 64, (id) => def([node(id)])],
        [
            "edge ID",
            64,
            (id) => def([node("a"), node("b")], [edge(id, "a", "b")]),
        ],
        [
            "edge endpoints",
            64,
            (id) =>
                def(
                    [node(id), node("b"), node("c")],
                    [edge("1", id, "b"), edge("2", "c", id)],
                ),
        ],
        [
            "condition value",
            1000,
            (value) => configured("condition", { value }),
        ],
    ];

    describe.each(fields)("of a %s", (_field, limit, build) => {
        it.each(around(limit))(
            "with %i %s characters",
            async (_length, _kind, text, valid) => {
                const value = build(text);

                expect({
                    sql: await sqlAccepts(value),
                    zod: zodAccepts(value),
                }).toEqual({ sql: valid, zod: valid });
            },
        );
    });

    // Name and description are column checks, not part of the validator.
    const columns: ["name" | "description", number][] = [
        ["name", 120],
        ["description", 500],
    ];

    describe.each(columns)("of a workflow %s", (column, limit) => {
        it.each(around(limit))(
            "with %i %s characters",
            async (_length, _kind, text, valid) => {
                const input = { name: "W", description: "", [column]: text };

                expect(createWorkflowSchema.safeParse(input).success).toBe(
                    valid,
                );
                expect(
                    await as(OWNER, () =>
                        outcome(
                            db.query(
                                `insert into public.workflows (user_id, name, description)
                                 values ($1, $2, $3)`,
                                [OWNER, input.name, input.description],
                            ),
                        ),
                    ),
                ).toBe(valid ? "ok" : CHECK_VIOLATION);
            },
        );
    });
});

const AGENT = "c1111111-1111-4111-8111-111111111111";

describe("node configuration agrees with the server-side schema", () => {
    const condition = (config: object) => configured("condition", config);

    it.each<[string, unknown, boolean]>([
        ["an agent", configured("agent", { agentId: AGENT }), true],
        ["an upper-case agent ID", configured("agent", { agentId: AGENT.toUpperCase() }), true],
        ["the uppercase tool", configured("tool", { toolId: "uppercase" }), true],
        ["the word count tool", configured("tool", { toolId: "word_count" }), true],
        ["the sort lines tool", configured("tool", { toolId: "sort_lines" }), true],
        ["a contains rule", condition({ operator: "contains", value: "a" }), true],
        ["an equals rule", condition({ operator: "equals", value: " a\n" }), true],
        ["a not-equals rule", condition({ operator: "not_equals", value: "a" }), true],
        ["no agent configuration", def([node("a", "agent")]), true],
        ["no tool configuration", def([node("a", "tool")]), true],
        ["no condition configuration", def([node("a", "condition")]), true],
        ["an empty agent configuration", configured("agent", {}), true],
        ["an empty tool configuration", configured("tool", {}), true],
        ["an operator alone", condition({ operator: "equals" }), true],
        ["a value alone", condition({ value: "a" }), true],
        ["an empty value", condition({ value: "" }), true],
        ["1000 characters", condition({ value: "a".repeat(1000) }), true],
        ["1001 characters", condition({ value: "a".repeat(1001) }), false],
        ["1000 astral characters", condition({ value: "😀".repeat(1000) }), true],
        ["1001 astral characters", condition({ value: "😀".repeat(1001) }), false],
        ["an invalid UUID", configured("agent", { agentId: "me" }), false],
        ["an empty agent ID", configured("agent", { agentId: "" }), false],
        ["a UUID with a newline", configured("agent", { agentId: `${AGENT}\n` }), false],
        ["a null agent ID", configured("agent", { agentId: null }), false],
        ["a numeric agent ID", configured("agent", { agentId: 1 }), false],
        ["an unknown tool", configured("tool", { toolId: "shell" }), false],
        ["a null tool ID", configured("tool", { toolId: null }), false],
        ["an unknown operator", condition({ operator: "matches" }), false],
        ["a null operator", condition({ operator: null }), false],
        ["a null value", condition({ value: null }), false],
        ["a numeric value", condition({ value: 1 }), false],
        ["a bad field beside a good one", condition({ operator: "equals", value: 1 }), false],
        ["null configuration", configured("agent", null), false],
        ["array configuration", configured("tool", []), false],
        ["text configuration", configured("tool", "uppercase"), false],
        ["an unknown agent key", configured("agent", { agentId: AGENT, prompt: "x" }), false],
        ["an unknown tool key", configured("tool", { extra: 1 }), false],
        ["an unknown condition key", condition({ toolId: "uppercase" }), false],
        ["another type's field", configured("agent", { toolId: "uppercase" }), false],
        ["configuration on an input", configured("input", {}), false],
        ["configuration on an output", configured("output", {}), false],
        ["configuration on an approval", configured("approval", {}), false],
        ["an unknown data key beside config", def([{ ...node("a"), data: { label: "L", config: {}, x: 1 } }]), false],
        ["configuration without a label", def([{ ...node("a"), data: { config: {} } }]), false],
    ])("%s", async (_name, value, expected) => {
        expect({ sql: await sqlAccepts(value), zod: zodAccepts(value) }).toEqual({
            sql: expected,
            zod: expected,
        });
    });

    // jsonb cannot hold these, so the cast fails before the validator runs.
    it.each(["a\u0000", "a\ud800"])(
        "refuses the unstorable value %j",
        async (text) => {
            const value = condition({ value: text });

            expect(zodAccepts(value)).toBe(false);
            await expect(sqlAccepts(value)).rejects.toThrow();
        },
    );
});

describe("upgrading from the previous validator", () => {
    const upgraded = new PGlite();
    const config = { operator: "equals" as const, value: "  padded\n" };
    const withConfig = {
        schemaVersion: 1 as const,
        nodes: [
            {
                id: "a",
                type: "condition" as const,
                position: { x: 1, y: 2 },
                data: { label: "L", config },
            },
        ],
        edges: [],
    };

    beforeAll(async () => {
        await upgraded.exec(SUPABASE_STAND_INS);
        for (const file of [...earlierMigrations, workflowMigrations[0]]) {
            await upgraded.exec(readMigration(file));
        }
        await upgraded.query("insert into auth.users (id) values ($1)", [OWNER]);
    }, 60_000);

    afterAll(() => upgraded.close());

    it("keeps existing workflows and then stores configuration", async () => {
        const client = repositoryClient(OWNER, upgraded);
        const id = await createWorkflow(client, {
            name: "Old",
            description: "",
        });
        const before = def([node("a", "condition")]) as Parameters<
            typeof updateWorkflow
        >[1]["definition"];
        await updateWorkflow(client, { id, revision: 1, definition: before });

        // The previous validator refuses configuration.
        await expect(
            updateWorkflow(client, { id, revision: 2, definition: withConfig }),
        ).rejects.toMatchObject({ kind: "query_failed" });

        await upgraded.exec(readMigration(workflowMigrations[1]));

        expect((await getWorkflow(client, id))?.definition).toEqual(before);
        expect(
            await updateWorkflow(client, {
                id,
                revision: 2,
                definition: withConfig,
            }),
        ).toEqual({ status: "updated", revision: 3 });
        expect((await getWorkflow(client, id))?.definition).toEqual(withConfig);
    });
});

describe("direct writes by a signed-in user", () => {
    let id: string;

    beforeAll(async () => {
        const definition = def(ab, [edge("1", "a", "b")]);
        id = (await as(OWNER, () => insert(OWNER, definition))).rows[0].id;
    });

    // Bumps the revision, so that a failure comes from what `set` changes.
    const update = (set: string, ...values: unknown[]) =>
        as(OWNER, () =>
            outcome(
                db.query(
                    `update public.workflows
                     set ${set}, revision = revision + 1 where id = $1`,
                    [id, ...values],
                ),
            ),
        );

    it("validates definitions on INSERT", async () => {
        const attempt = (definition: unknown, owner = OWNER) =>
            as(OWNER, () => outcome(insert(owner, definition)));

        expect(await attempt(def([]))).toBe("ok");
        for (const invalid of [
            {},
            labelled("\u2003"),
            def(ab, [edge("1", "a", "a")]),
        ]) {
            expect(await attempt(invalid)).toBe(CHECK_VIOLATION);
        }
        expect(await attempt(null)).toBe(NOT_NULL_VIOLATION);
        expect(await attempt(def([]), OTHER)).toBe(RLS_VIOLATION);
    });

    it("validates definitions on UPDATE", async () => {
        const save = (definition: unknown) =>
            update("definition = $2::text::jsonb", JSON.stringify(definition));
        const cycle = def(ab, [edge("1", "a", "b"), edge("2", "b", "a")]);

        expect(await save(def([]))).toBe("ok");
        expect(await save(labelled("\u2003"))).toBe(CHECK_VIOLATION);
        expect(await save(cycle)).toBe(CHECK_VIOLATION);
        expect(await update("definition = null")).toBe(NOT_NULL_VIOLATION);
    });

    it.each<[string, string, boolean]>([
        ["a plain name", "Triage", true],
        ["120 characters", "a".repeat(120), true],
        ["121 characters", "a".repeat(121), false],
        ["120 astral characters", "😀".repeat(120), true],
        ["121 astral characters", "😀".repeat(121), false],
        ["a padded name", `\u2003${"a".repeat(120)}\u3000`, true],
        ["an empty name", "", false],
        ["spaces", "   ", false],
        ["EM SPACE", "\u2003", false],
        ["mixed whitespace", "\t\n\u00A0\u2028\uFEFF", false],
    ])("checks %s like the server-side schema", async (_case, name, valid) => {
        expect(
            createWorkflowSchema.safeParse({ name, description: "" }).success,
        ).toBe(valid);
        expect(
            await as(OWNER, () => outcome(insert(OWNER, def([]), name))),
        ).toBe(valid ? "ok" : CHECK_VIOLATION);
        expect(await update("name = $2", name)).toBe(
            valid ? "ok" : CHECK_VIOLATION,
        );
    });

    it("must insert at revision 1", async () => {
        const insertAt = (revision: string) =>
            as(OWNER, () =>
                outcome(
                    db.query(
                        `insert into public.workflows (user_id, name, revision)
                         values ($1, 'W', ${revision})`,
                        [OWNER],
                    ),
                ),
            );

        expect(await insertAt("default")).toBe("ok");
        expect(await insertAt("1")).toBe("ok");
        for (const revision of ["0", "2", "2147483647", "null"]) {
            expect(await insertAt(revision)).toBe(CHECK_VIOLATION);
        }
    });

    it.each<[string, string]>([
        ["omitted", "name = 'N'"],
        ["unchanged", "name = 'N', revision = revision"],
        ["decreased", "revision = revision - 1"],
        ["skipped ahead", "revision = revision + 2"],
        ["set arbitrarily", "revision = 1000"],
        ["set to null", "revision = null"],
    ])("rejects an UPDATE with the revision %s", async (_case, set) => {
        const read = () =>
            db.query("select * from public.workflows where id = $1", [id]);
        // Start above 1, so that a decrease stays within the column's range.
        expect(await update("name = name")).toBe("ok");
        const before = (await read()).rows;

        await as(OWNER, () =>
            expect(
                db.query(`update public.workflows set ${set} where id = $1`, [
                    id,
                ]),
            ).rejects.toMatchObject({
                code: CHECK_VIOLATION,
                message: "A workflow update must increment the revision by one.",
            }),
        );
        expect((await read()).rows).toEqual(before);
    });

    it("cannot change identity columns", async () => {
        const { rows } = await db.query(`
            select
                has_function_privilege('authenticated', f, 'execute') as authenticated,
                has_function_privilege('anon', f, 'execute') as anon
            from (values
                ('public.prevent_workflow_identity_change()'),
                ('public.enforce_workflow_revision()')
            ) as t(f)
        `);
        // The triggers still fire although neither role may execute them.
        expect(rows).toEqual([
            { authenticated: false, anon: false },
            { authenticated: false, anon: false },
        ]);
        expect(await update("id = gen_random_uuid()")).toBe(CHECK_VIOLATION);
        expect(await update("user_id = $2", OTHER)).toBe(CHECK_VIOLATION);
    });

    it("hides the row from other users and denies anon", async () => {
        const run = (sql: string) => db.query(sql, [id]);
        const statements = [
            "select 1 from public.workflows where id = $1",
            "update public.workflows set name = 'X', revision = revision + 1 where id = $1 returning 1",
            "delete from public.workflows where id = $1 returning 1",
        ];

        await as(OTHER, async () => {
            for (const sql of statements) {
                expect((await run(sql)).rows).toHaveLength(0);
            }
            // With a WHERE or RETURNING clause that reads the row, the SELECT
            // policy applies too and would hide a broken UPDATE or DELETE
            // policy. These two statements have neither.
            const updated = await db.query(
                "update public.workflows set revision = 2",
            );
            expect(updated.affectedRows).toBe(0);
            const deleted = await db.query("delete from public.workflows");
            expect(deleted.affectedRows).toBe(0);
        });
        // anon has no table privileges, so it is refused before RLS applies.
        await as(null, async () => {
            for (const sql of statements) {
                await expect(run(sql)).rejects.toMatchObject({
                    code: "42501",
                    message: "permission denied for table workflows",
                });
            }
        });
        const own = await as(OWNER, () =>
            run("select 1 from public.workflows where id = $1"),
        );
        expect(own.rows).toHaveLength(1);
    });
});

/**
 * Just enough of the Supabase query builder to run the real repository
 * functions as SQL against this database. Column names come from the
 * repository, never from test input.
 */
function repositoryClient(userId: string, database = db) {
    const from = (table: string) => {
        let values: Record<string, unknown> = {};
        let action: "select" | "insert" | "update" = "select";
        let columns = "*";
        const filters: [string, unknown][] = [];

        const run = async () => {
            const params: unknown[] = [];
            const bind = (value: unknown) =>
                `$${params.push(
                    typeof value === "object" ? JSON.stringify(value) : value,
                )}`;
            const keys = Object.keys(values);
            const assignments = keys.map((key) => bind(values[key]));
            const where = filters.length
                ? ` where ${filters.map(([key, value]) => `${key} = ${bind(value)}`).join(" and ")}`
                : "";
            const sql = {
                select: `select ${columns} from public.${table}${where}`,
                insert: `insert into public.${table} (${keys}) values (${assignments}) returning ${columns}`,
                update: `update public.${table} set ${keys.map((key, i) => `${key} = ${assignments[i]}`)}${where} returning ${columns}`,
            }[action];
            try {
                const { rows } = await as(
                    userId,
                    () => database.query(sql, params),
                    database,
                );
                return { data: rows[0] ?? null, error: null };
            } catch (error) {
                return { data: null, error };
            }
        };

        const query = {
            insert(row: Record<string, unknown>) {
                [action, values] = ["insert", row];
                return query;
            },
            update(row: Record<string, unknown>) {
                [action, values] = ["update", row];
                return query;
            },
            select(list: string) {
                columns = list;
                return query;
            },
            eq(column: string, value: unknown) {
                filters.push([column, value]);
                return query;
            },
            single: () => query,
            maybeSingle: () => query,
            overrideTypes: run,
        };
        return query;
    };

    return {
        auth: {
            getUser: async () => ({
                data: { user: { id: userId } },
                error: null,
            }),
        },
        from,
    } as unknown as WorkflowsSupabaseClient;
}

describe("repository saves against the database", () => {
    const client = repositoryClient(OWNER);
    const updatedAt = async (id: string) =>
        (
            await db.query<{ at: string }>(
                "select updated_at::text as at from public.workflows where id = $1",
                [id],
            )
        ).rows[0].at;

    it("creates, saves repeatedly and rejects a stale revision", async () => {
        const id = await createWorkflow(client, {
            name: "Triage",
            description: "",
        });
        expect((await getWorkflow(client, id))?.revision).toBe(1);
        // Backdated, so that the save below cannot share this timestamp.
        await db.exec("alter table public.workflows disable trigger user");
        await db.query(
            "update public.workflows set updated_at = $2 where id = $1",
            [id, "2000-01-01T00:00:00Z"],
        );
        await db.exec("alter table public.workflows enable trigger user");
        const backdated = await updatedAt(id);

        const draft = workflowDefinitionSchema.parse(def(ab));
        const save = (revision: number) =>
            updateWorkflow(client, { id, revision, definition: draft });

        expect(await save(1)).toEqual({ status: "updated", revision: 2 });
        expect(await updatedAt(id)).not.toBe(backdated);
        expect(await save(2)).toEqual({ status: "updated", revision: 3 });
        expect(await save(2)).toEqual({ status: "conflict" });
        expect(await getWorkflow(client, id)).toMatchObject({
            revision: 3,
            definition: draft,
        });
        expect(
            await updateWorkflow(repositoryClient(OTHER), {
                id,
                revision: 3,
                definition: draft,
            }),
        ).toEqual({ status: "not_found" });
    });
});

type StoredEvent = {
    run_id: string;
    seq: number;
    type: string;
    node_id: string | null;
    payload: unknown;
    created_at: Date;
};

/** The engine event a stored row stands for. */
const restore = (row: StoredEvent) => ({
    runId: row.run_id,
    seq: row.seq,
    timestamp: row.created_at.toISOString(),
    type: row.type,
    ...(row.node_id === null ? {} : { nodeId: row.node_id }),
    payload: row.payload,
});

type Started = { run_id: string; status: string; created: boolean };
type Claimed = {
    outcome: "claimed" | "approval_pending" | "cancelled";
    mode: "start" | "paused" | "interrupted" | null;
    token: string | null;
    last_event_seq: number;
    expires_at: string | null;
    run_status: string;
};

/** The run functions as called by one user, or by anon when the ID is null. */
function runsApi(userId: string | null, database = db) {
    const call = <T>(sql: string, params: unknown[]) =>
        as(
            userId,
            async () => (await database.query<T>(sql, params)).rows[0],
            database,
        );
    const status = (sql: string, params: unknown[]) =>
        call<{ status: string }>(`select ${sql} as status`, params).then(
            (row) => row.status,
        );
    // The lease this caller holds on each run it has claimed, so that the
    // tests that only care about events need not manage tokens.
    const leases = new Map<string, string>();
    const claim = async (runId: string, key: string | null = null) => {
        const row = await call<Claimed>(
            "select * from public.claim_workflow_run_execution($1, $2)",
            [runId, key],
        );
        if (row.token) leases.set(runId, row.token);
        return row;
    };
    const lease = async (runId: string) =>
        leases.get(runId) ??
        (await claim(runId)).token ??
        crypto.randomUUID();
    return {
        claim,
        lease,
        start: (
            workflowId: string,
            key: string = crypto.randomUUID(),
            revision = 1,
            input = "hi",
        ) =>
            call<Started>(
                "select * from public.start_workflow_run($1, $2, $3, $4)",
                [workflowId, revision, input, key],
            ),
        append: async (runId: string, event: unknown, token?: string | null) =>
            status(
                "public.append_workflow_run_event($1, $2::text::jsonb, $3)",
                [
                    runId,
                    JSON.stringify(event),
                    token === undefined ? await lease(runId) : token,
                ],
            ),
        pause: (runId: string) =>
            status("public.request_workflow_run_pause($1)", [runId]),
        decide: (runId: string, nodeId: string, decision: string) =>
            status("public.decide_workflow_run_approval($1, $2, $3)", [
                runId,
                nodeId,
                decision,
            ]),
        renew: (runId: string, token: string) =>
            call<{ renewed: string }>(
                "select public.renew_workflow_run_lease($1, $2) as renewed",
                [runId, token],
            ).then((row) => row.renewed),
        cancel: (runId: string) =>
            status("public.request_workflow_run_cancel($1)", [runId]),
        interrupt: (runId: string) =>
            status("public.mark_workflow_run_interrupted($1)", [runId]),
    };
}

const newWorkflow = async (definition: unknown = engine.linear) =>
    (await insert(OWNER, definition, "Triage")).rows[0].id;

const readRun = async (id: string) =>
    (
        await db.query<Record<string, unknown>>(
            "select * from public.workflow_runs where id = $1",
            [id],
        )
    ).rows[0];

const readEvents = async (id: string) =>
    (
        await db.query<StoredEvent>(
            "select * from public.workflow_run_events where run_id = $1 order by seq",
            [id],
        )
    ).rows;

const INVALID_AUTHORIZATION = "28000";
const NOT_FOUND = "P0002";
const NOT_READY = "55000";
const UNIQUE_VIOLATION = "23505";
const OUT_OF_SEQUENCE = "22023";
const LIMIT_EXCEEDED = "54000";
const TOO_MANY_RUNS = "53400";
const DENIED = "42501";

const owner = runsApi(OWNER);
const other = runsApi(OTHER);
const anon = runsApi(null);

/** A run as the executor has it: created, and claimed for its first event. */
const startRun = async (workflowId?: string) => {
    const { run_id } = await owner.start(workflowId ?? (await newWorkflow()));
    await owner.lease(run_id);
    return run_id;
};

/** Hand-written events, for histories the engine would not produce. */
const makeEvent = (
    runId: string,
    seq: number,
    type: string,
    payload: unknown,
    extra = {},
) => ({
    runId,
    seq,
    timestamp: "2026-01-01T00:00:00.123Z",
    type,
    payload,
    ...extra,
});
const started = (runId: string, seq = 1) =>
    makeEvent(runId, seq, "run.started", { input: "hi", nodeIds: ["a"] });
const nodeStarted = (runId: string, seq: number, input = "x") =>
    makeEvent(runId, seq, "node.started", { input }, { nodeId: "a" });
const succeeded = (runId: string, seq: number) =>
    makeEvent(runId, seq, "run.succeeded", {
        outputs: [{ nodeId: "a", output: "x" }],
    });
const failed = (
    runId: string,
    seq: number,
    code: string,
    message = `Message of ${code}`,
) =>
    makeEvent(runId, seq, "run.failed", {
        nodeId: "a",
        error: { code, message },
    });

// Control characters take the most room in stored JSON: six bytes a unit.
const WORST_CASE_TEXT = "\u0001";

/**
 * The largest run.succeeded the engine can emit: an output for every node but
 * the input, each at the length limit, with node IDs at theirs.
 */
const maximumSucceeded = (runId: string, seq = WORKFLOW_MAX_EVENTS) =>
    makeEvent(runId, seq, "run.succeeded", {
        outputs: Array.from({ length: WORKFLOW_MAX_NODES - 1 }, (_, i) => ({
            // Distinct, and every character the worst case.
            nodeId: `${String.fromCharCode(0x0e + (i % 18), 0x0e + Math.floor(i / 18))}${WORST_CASE_TEXT.repeat(WORKFLOW_ID_MAX_LENGTH - 2)}`,
            output: WORST_CASE_TEXT.repeat(ENGINE_MAX_TEXT_LENGTH),
        })),
    }) as {
        payload: { outputs: { nodeId: string; output: string }[] };
    } & ReturnType<typeof makeEvent>;

const TOTAL_LIMIT = 24 * 1024 * 1024;
const WORKFLOW_MAX_EVENTS = 1 + 2 * WORKFLOW_MAX_NODES + 1;
// The values stated in the migration, which the tests below derive again.
const migrationConstant = (name: string) =>
    Number(
        new RegExp(`${name} constant integer := (\\d+);`).exec(
            readMigration("20270101000000_workflow_runs.sql"),
        )?.[1],
    );
const TERMINAL_RESERVE = migrationConstant("terminal_reserve");
const SKIPPED_MAX = migrationConstant("skipped_max");
// What every event other than those of a failing run leaves for the three
// recoveries a run has, of run.resumed at 163 bytes each.
const RESUMED_MAX = 163;
const RESUME_SLACK = 3 * RESUMED_MAX;

const setTotal = (runId: string, total: number) =>
    db.query(
        "update public.workflow_runs set event_bytes = $2 where id = $1",
        [runId, total],
    );

describe("starting workflow runs", () => {
    it("snapshots the saved workflow", async () => {
        const workflowId = await newWorkflow();
        const key = crypto.randomUUID();
        const run = await owner.start(workflowId, key);

        expect(run).toEqual({
            run_id: expect.any(String),
            status: "running",
            created: true,
        });
        expect(await readRun(run.run_id)).toMatchObject({
            user_id: OWNER,
            workflow_id: workflowId,
            workflow_name: "Triage",
            workflow_revision: 1,
            definition: engine.linear,
            input: "hi",
            status: "running",
            outputs: null,
            error_code: null,
            error_message: null,
            idempotency_key: key,
            cancel_requested_at: null,
            last_seq: 0,
            event_bytes: 0,
            completed_at: null,
        });
    });

    it("returns the original run for a repeated key", async () => {
        const workflowId = await newWorkflow();
        const key = crypto.randomUUID();
        const { run_id } = await owner.start(workflowId, key);
        const repeated = { run_id, status: "running", created: false };

        expect(await owner.start(workflowId, key)).toEqual(repeated);

        // Also after the run ended and the workflow was edited or deleted.
        await owner.append(run_id, started(run_id));
        await owner.append(run_id, succeeded(run_id, 2));
        await db.query(
            "update public.workflows set revision = 2 where id = $1",
            [workflowId],
        );
        const ended = { ...repeated, status: "succeeded" };
        expect(await owner.start(workflowId, key)).toEqual(ended);
        await db.query("delete from public.workflows where id = $1", [
            workflowId,
        ]);
        expect(await owner.start(workflowId, key)).toEqual(ended);
    });

    it("scopes keys to the user", async () => {
        const key = crypto.randomUUID();
        const own = await owner.start(await newWorkflow(), key);
        const theirs = (await insert(OTHER, engine.linear)).rows[0].id;
        const run = await other.start(theirs, key);

        expect(run.created).toBe(true);
        expect(run.run_id).not.toBe(own.run_id);
    });

    it("refuses missing, foreign and stale workflows", async () => {
        const workflowId = await newWorkflow();

        expect(await outcome(other.start(workflowId))).toBe(NOT_FOUND);
        expect(await outcome(owner.start(crypto.randomUUID()))).toBe(NOT_FOUND);
        expect(await outcome(owner.start(workflowId, undefined, 2))).toBe(
            NOT_READY,
        );
    });

    it("limits the input", async () => {
        const start = async (length: number) =>
            outcome(
                owner.start(
                    await newWorkflow(),
                    undefined,
                    1,
                    "a".repeat(length),
                ),
            );

        expect(await start(16_000)).toBe("ok");
        expect(await start(16_001)).toBe(CHECK_VIOLATION);
    });

    it("allows one running run per workflow, and any number in turn", async () => {
        const workflowId = await newWorkflow();
        for (let i = 0; i < 3; i += 1) {
            const runId = await startRun(workflowId);
            expect(await outcome(owner.start(workflowId))).toBe(
                UNIQUE_VIOLATION,
            );
            await owner.append(runId, started(runId));
            await owner.append(runId, succeeded(runId, 2));
        }
        // Another workflow is not affected by a running one.
        await startRun(workflowId);
        expect(await outcome(startRun())).toBe("ok");
    });

    it("keeps an ended run and its events when the workflow is deleted", async () => {
        const workflowId = await newWorkflow();
        const runId = await startRun(workflowId);
        await owner.append(runId, started(runId));
        await owner.append(runId, succeeded(runId, 2));
        const before = await readRun(runId);

        const deleted = await as(OWNER, () =>
            db.query("delete from public.workflows where id = $1", [workflowId]),
        );
        expect(deleted.affectedRows).toBe(1);

        expect(await readRun(runId)).toEqual({ ...before, workflow_id: null });
        expect(await readEvents(runId)).toHaveLength(2);
    });

    it("deletes a user's runs and events with the user", async () => {
        const user = crypto.randomUUID();
        await db.query("insert into auth.users (id) values ($1)", [user]);
        const workflowId = (await insert(user, engine.linear)).rows[0].id;
        const api = runsApi(user);
        const { run_id } = await api.start(workflowId);
        await api.append(run_id, started(run_id));

        await db.query("delete from auth.users where id = $1", [user]);

        expect(await readRun(run_id)).toBeUndefined();
        expect(await readEvents(run_id)).toEqual([]);
    });
});

describe("workflow run constraints", () => {
    it.each<[string, string]>([
        ["an unknown status", "status = 'queued'"],
        ["success without outputs", "status = 'succeeded', completed_at = now()"],
        ["failure without an error", "status = 'failed', completed_at = now()"],
        ["an ended run without an end", "status = 'failed', error_code = 'X', error_message = 'x'"],
        ["a cancellation nobody asked for", "status = 'cancelled', completed_at = now(), error_code = 'RUN_CANCELLED', error_message = 'x'"],
        ["a cancellation with another error", "status = 'cancelled', cancel_requested_at = now(), completed_at = now(), error_code = 'RUN_TIMEOUT', error_message = 'x'"],
        ["an end on a running run", "completed_at = now()"],
        ["an end before the start", "status = 'failed', completed_at = '2000-01-01Z', error_code = 'X', error_message = 'x'"],
        ["an empty name", "workflow_name = ' '"],
        ["a negative revision", "workflow_revision = -1"],
        ["a negative sequence", "last_seq = -1"],
        ["too many events", "last_seq = 449"],
        ["too much event data", "event_bytes = 25165825"],
    ])("reject %s, even from the table owner", async (_case, set) => {
        const runId = await startRun();
        expect(
            await outcome(
                db.query(`update public.workflow_runs set ${set} where id = $1`, [
                    runId,
                ]),
            ),
        ).toBe(CHECK_VIOLATION);
    });
});

describe("workflow run events", () => {
    /** Runs the engine with every event stored, as an orchestrator would. */
    async function execute(options: Parameters<typeof engine.run>[0] = {}) {
        const runId = await startRun(
            await newWorkflow(options.definition ?? engine.linear),
        );
        const events: WorkflowEvent[] = [];
        const statuses: string[] = [];
        const { result } = await engine.run({
            ...options,
            runId,
            onEvent: async (event) => {
                events.push(event);
                statuses.push(await owner.append(runId, event));
            },
        });
        return { runId, events, statuses, result };
    }

    it.each<[string, Parameters<typeof engine.run>[0]]>([
        ["a successful run", {}],
        ["skipped branches", { definition: engine.branching }],
        [
            "a failed run",
            {
                handlers: {
                    ...engine.fakeHandlers(),
                    agent: async () => {
                        throw new Error("secret");
                    },
                },
            },
        ],
        [
            "token usage and unusual text",
            {
                input: '😀 "quoted" \\ \n\u2028\u0001',
                now: () => new Date("2026-02-28T23:59:59.007Z"),
                handlers: {
                    ...engine.fakeHandlers(),
                    agent: async ({ input }) => ({
                        output: input,
                        usage: {
                            inputTokens: 1,
                            outputTokens: null,
                            totalTokens: 0,
                        },
                    }),
                },
            },
        ],
    ])("restore %s exactly", async (_case, options) => {
        const { runId, events, statuses, result } = await execute(options);
        const restored = (await readEvents(runId)).map(restore);

        expect(restored).toEqual(events);
        expect(replayEvents(restored)).toEqual(replayEvents(events));

        const run = await readRun(runId);
        expect(statuses.at(-1)).toBe(result.status);
        expect(new Set(statuses.slice(0, -1))).toEqual(new Set(["running"]));
        expect(run).toMatchObject({
            status: result.status,
            last_seq: events.length,
            completed_at: run.heartbeat_at,
        });
        const { rows } = await db.query(
            `select sum(octet_length(event::text))::int as bytes
             from unnest($1::text[]::jsonb[]) as event`,
            [events.map((event) => JSON.stringify(event))],
        );
        expect(rows).toEqual([{ bytes: run.event_bytes }]);
        if (result.status === "succeeded") {
            expect(run).toMatchObject({
                outputs: result.outputs,
                error_code: null,
                error_message: null,
            });
        } else {
            expect(run).toMatchObject({
                outputs: null,
                error_code: "NODE_FAILED",
                error_message: "The node could not be completed.",
            });
        }
    });

    it("must arrive exactly in sequence", async () => {
        const runId = await startRun();
        const append = (event: unknown) => outcome(owner.append(runId, event));

        expect(await append(nodeStarted(runId, 1))).toBe(OUT_OF_SEQUENCE);
        expect(await append(started(runId, 2))).toBe(OUT_OF_SEQUENCE);
        expect(await append(started(runId))).toBe("ok");
        expect(await append(started(runId))).toBe(OUT_OF_SEQUENCE);
        expect(await append(started(runId, 2))).toBe(OUT_OF_SEQUENCE);
        expect(await append(nodeStarted(runId, 3))).toBe(OUT_OF_SEQUENCE);
        expect(await append(nodeStarted(runId, 2))).toBe("ok");
        expect(await append(nodeStarted(runId, 1))).toBe(OUT_OF_SEQUENCE);

        expect((await readRun(runId)).last_seq).toBe(2);
        expect((await readEvents(runId)).map(({ seq }) => seq)).toEqual([1, 2]);
    });

    it("are stored together with the run's progress or not at all", async () => {
        const runId = await startRun();
        await owner.append(runId, started(runId));
        await db.query(
            "update public.workflow_runs set heartbeat_at = '2000-01-01Z' where id = $1",
            [runId],
        );
        const before = await readRun(runId);

        // Fails the last statement of the function, after the insert.
        await db.exec(`
            create function public.fail_update() returns trigger
                language plpgsql as $$ begin raise exception 'no'; end $$;
            create trigger fail_update before update on public.workflow_runs
                for each row execute function public.fail_update();
        `);
        try {
            expect(await outcome(owner.append(runId, succeeded(runId, 2)))).toBe(
                "P0001",
            );
        } finally {
            await db.exec("drop function public.fail_update() cascade");
        }
        expect(await readRun(runId)).toEqual(before);
        expect(await readEvents(runId)).toHaveLength(1);

        expect(await owner.append(runId, nodeStarted(runId, 2))).toBe("running");
        const after = await readRun(runId);
        expect(after.last_seq).toBe(2);
        expect(after.heartbeat_at).not.toEqual(before.heartbeat_at);
    });

    it("belong to a run of the caller", async () => {
        const runId = await startRun();

        expect(await outcome(other.append(runId, started(runId)))).toBe(
            NOT_FOUND,
        );
        expect(
            await outcome(owner.append(runId, started(crypto.randomUUID()))),
        ).toBe(CHECK_VIOLATION);
        // The owner column cannot disagree with the run, even for the table owner.
        expect(
            await outcome(
                db.query(
                    `insert into public.workflow_run_events
                     values ($1, $2, 1, 'run.started', null, '{}', now())`,
                    [runId, OTHER],
                ),
            ),
        ).toBe("23503");
        expect(await readEvents(runId)).toEqual([]);
    });

    it.each(["succeeded", "failed"])(
        "are refused after a run has %s",
        async (status) => {
            const runId = await startRun();
            await owner.append(runId, started(runId));
            await owner.append(
                runId,
                status === "succeeded"
                    ? succeeded(runId, 2)
                    : failed(runId, 2, "NODE_FAILED"),
            );
            const before = await readRun(runId);
            expect(before.status).toBe(status);

            for (const event of [
                nodeStarted(runId, 3),
                succeeded(runId, 3),
                failed(runId, 3, "RUN_CANCELLED"),
            ]) {
                expect(await outcome(owner.append(runId, event))).toBe(
                    NOT_READY,
                );
            }
            expect(await readRun(runId)).toEqual(before);
        },
    );

    /** input -> tools -> output, with every node succeeding. */
    const chain = (length: number) => {
        const ids = Array.from({ length }, (_, i) => `n${1000 + i}`);
        return engine.configured(
            engine.definition(
                ids.map((id, i) =>
                    engine.node(
                        id,
                        i === 0 ? "input" : i === length - 1 ? "output" : "tool",
                    ),
                ),
                ids.slice(1).map((id, i) => engine.edge(ids[i], id)),
            ),
            Object.fromEntries(
                ids.slice(1, -1).map((id) => [id, { toolId: "uppercase" }]),
            ),
        );
    };

    it("are limited to 448 per run, of which a 200-node workflow needs 402", async () => {
        const { events, statuses, runId } = await execute({
            definition: chain(200),
        });
        expect(events).toHaveLength(402);
        expect(events.at(-1)).toMatchObject({ type: "run.succeeded", seq: 402 });
        expect(statuses.at(-1)).toBe("succeeded");
        expect(await readRun(runId)).toMatchObject({
            status: "succeeded",
            last_seq: 402,
        });
        expect(await readEvents(runId)).toHaveLength(402);
        expect(replayEvents((await readEvents(runId)).map(restore)).status).toBe(
            "succeeded",
        );

        // One more is refused, by the function and by the table.
        const extra = await startRun();
        await owner.append(extra, started(extra));
        await db.query(
            "update public.workflow_runs set last_seq = 448 where id = $1",
            [extra],
        );
        expect(await outcome(owner.append(extra, nodeStarted(extra, 449)))).toBe(
            LIMIT_EXCEEDED,
        );
        expect(
            await outcome(
                db.query(
                    `insert into public.workflow_run_events
                     values ($1, $2, 449, 'run.started', null, '{}', now())`,
                    [extra, OWNER],
                ),
            ),
        ).toBe(CHECK_VIOLATION);
        expect(await readEvents(extra)).toHaveLength(1);
    }, 60_000);

    it("keeps the run's progress when an event is refused for its size", async () => {
        const runId = await startRun();
        await owner.append(runId, started(runId));
        await setTotal(runId, TOTAL_LIMIT - TERMINAL_RESERVE);
        const before = await readRun(runId);

        expect(await outcome(owner.append(runId, nodeStarted(runId, 2)))).toBe(
            LIMIT_EXCEEDED,
        );
        expect(await readRun(runId)).toEqual(before);
        expect(await readEvents(runId)).toHaveLength(1);
    });

    describe("within the byte limit", () => {
        const eventBytes = async (value: unknown) =>
            (
                await db.query<{ bytes: number }>(
                    "select octet_length($1::text::jsonb::text) as bytes",
                    [JSON.stringify(value)],
                )
            ).rows[0].bytes;
        /** A run that has recorded run.started, and has `total` bytes. */
        const runWith = async (total: number) => {
            const runId = await startRun();
            await owner.append(runId, started(runId));
            await setTotal(runId, total);
            return runId;
        };
        const unusable = TOTAL_LIMIT - TERMINAL_RESERVE;

        it("derives the reservation from the engine's limits", async () => {
            const runId = crypto.randomUUID();
            const maximum = maximumSucceeded(runId);

            expect(workflowEventSchema.safeParse(maximum).success).toBe(true);
            expect(maximum.payload.outputs).toHaveLength(WORKFLOW_MAX_NODES - 1);
            expect(await eventBytes(maximum)).toBe(TERMINAL_RESERVE);
            expect(
                (WORKFLOW_MAX_NODES - 1) *
                    (ENGINE_MAX_TEXT_LENGTH * 6 +
                        WORKFLOW_ID_MAX_LENGTH * 6 +
                        28) +
                    (WORKFLOW_MAX_NODES - 2) * 2 +
                    155,
            ).toBe(TERMINAL_RESERVE);
            // The bound on one skip, which a failure needs room for.
            const skip = makeEvent(
                runId,
                402,
                "node.skipped",
                { reason: "branch_not_taken" },
                { nodeId: "\u0001".repeat(WORKFLOW_ID_MAX_LENGTH) },
            );
            expect(workflowEventSchema.safeParse(skip).success).toBe(true);
            expect(await eventBytes(skip)).toBe(SKIPPED_MAX);
            expect(TERMINAL_RESERVE).toBeLessThan(TOTAL_LIMIT);
        });

        it("keeps room for the largest success", async () => {
            const runId = await runWith(unusable);
            // With the sequence number it has at the largest workflow.
            const maximum = maximumSucceeded(runId, 2);
            const size = await eventBytes(maximum);
            expect(size).toBeLessThanOrEqual(TERMINAL_RESERVE);

            // Nothing else may use what is reserved.
            for (const event of [
                nodeStarted(runId, 2),
                makeEvent(runId, 2, "node.completed", { output: "" }, { nodeId: "a" }),
                makeEvent(
                    runId,
                    2,
                    "node.skipped",
                    { reason: "branch_not_taken" },
                    { nodeId: "a" },
                ),
            ]) {
                expect(await outcome(owner.append(runId, event))).toBe(
                    LIMIT_EXCEEDED,
                );
            }
            expect(await owner.append(runId, maximum)).toBe("succeeded");

            const run = await readRun(runId);
            expect(run).toMatchObject({
                status: "succeeded",
                last_seq: 2,
                event_bytes: unusable + size,
            });
            expect(run.event_bytes).toBeLessThanOrEqual(TOTAL_LIMIT);
        }, 60_000);

        it("lets non-terminal events use everything else", async () => {
            // Not a node.started, which also leaves room to start again.
            const large = makeEvent(
                "00000000-0000-4000-8000-000000000000",
                2,
                "node.completed",
                { output: "é".repeat(1024 * 1024) },
                { nodeId: "a" },
            );
            const bytes = await eventBytes(large);
            // Bytes, not characters.
            expect(bytes).toBeGreaterThan(2 * 1024 * 1024);

            const refused = await runWith(unusable - RESUME_SLACK - bytes + 1);
            expect(
                await outcome(
                    owner.append(refused, { ...large, runId: refused }),
                ),
            ).toBe(LIMIT_EXCEEDED);
            expect(await readEvents(refused)).toHaveLength(1);

            const fits = await runWith(unusable - RESUME_SLACK - bytes);
            expect(
                await owner.append(fits, { ...large, runId: fits }),
            ).toBe("running");
            expect((await readRun(fits)).event_bytes).toBe(
                unusable - RESUME_SLACK,
            );
            // The largest success still fits after it.
            const last = maximumSucceeded(fits, 3);
            expect(await owner.append(fits, last)).toBe("succeeded");
            expect((await readRun(fits)).event_bytes).toBe(
                unusable - RESUME_SLACK + (await eventBytes(last)),
            );
            expect((await readRun(fits)).event_bytes).toBeLessThanOrEqual(
                TOTAL_LIMIT,
            );
        }, 60_000);

        it("never stores more than the limit", async () => {
            const runId = await runWith(unusable);
            // Smaller terminal events leave the rest unused.
            expect(await owner.append(runId, succeeded(runId, 2))).toBe(
                "succeeded",
            );
            const total = (await readRun(runId)).event_bytes as number;
            expect(total).toBeLessThan(TOTAL_LIMIT);

            // The table refuses a total above the limit, whatever wrote it.
            expect(
                await outcome(setTotal(runId, TOTAL_LIMIT + 1)),
            ).toBe(CHECK_VIOLATION);
        });

        it("refuses a terminal event larger than the reservation", async () => {
            const oversizedSuccess = async () => {
                const runId = await runWith(0);
                const event = maximumSucceeded(runId, 2);
                // Six bytes over the engine's limit for the first output.
                event.payload.outputs[0].output += "\u0001";
                return { runId, event };
            };
            const { runId, event } = await oversizedSuccess();
            expect(workflowEventSchema.safeParse(event).success).toBe(true);
            expect(await eventBytes(event)).toBeGreaterThan(TERMINAL_RESERVE);
            expect(await outcome(owner.append(runId, event))).toBe(
                LIMIT_EXCEEDED,
            );

            const failure = await runWith(0);
            expect(
                await outcome(
                    owner.append(
                        failure,
                        failed(
                            failure,
                            2,
                            "X",
                            "\u0001".repeat(
                                Math.ceil(TERMINAL_RESERVE / 6) + 1,
                            ),
                        ),
                    ),
                ),
            ).toBe(LIMIT_EXCEEDED);

            for (const id of [runId, failure]) {
                expect(await readRun(id)).toMatchObject({
                    status: "running",
                    last_seq: 1,
                });
                expect(await readEvents(id)).toHaveLength(1);
            }
        }, 60_000);

        it("keeps room to end a failed run", async () => {
            const skips = WORKFLOW_MAX_NODES - 1;
            const failure = (runId: string) =>
                makeEvent(
                    runId,
                    2,
                    "node.failed",
                    { error: { code: "X", message: "m" } },
                    { nodeId: "a" },
                );
            const size = await eventBytes(failure(crypto.randomUUID()));
            // What node.failed leaves room for: itself again, the skips, and
            // the run.resumed of each recovery the run has left.
            const room = size + skips * SKIPPED_MAX + RESUME_SLACK;

            // One byte too many for the room, so the failure is not accepted.
            const tooLate = await runWith(TOTAL_LIMIT - size - room + 1);
            expect(
                await outcome(owner.append(tooLate, failure(tooLate))),
            ).toBe(LIMIT_EXCEEDED);

            // The least that can still end: the whole room is used by the
            // events that follow, and the total reaches the limit but not more.
            const runId = await runWith(TOTAL_LIMIT - size - room);
            expect(await owner.append(runId, failure(runId))).toBe("running");
            for (let i = 0; i < skips; i += 1) {
                const skip = makeEvent(
                    runId,
                    3 + i,
                    "node.skipped",
                    { reason: "run_failed" },
                    { nodeId: "\u0001".repeat(WORKFLOW_ID_MAX_LENGTH) },
                );
                expect(await owner.append(runId, skip)).toBe("running");
            }
            const end = makeEvent(runId, 3 + skips, "run.failed", {
                nodeId: "a",
                error: { code: "X", message: "m" },
            });
            expect(await owner.append(runId, end)).toBe("failed");
            expect((await readRun(runId)).event_bytes).toBeLessThanOrEqual(
                TOTAL_LIMIT,
            );
        });

        it("ends a failure when the other events used all they could", async () => {
            const runId = await runWith(unusable);
            expect(
                await owner.append(
                    runId,
                    makeEvent(
                        runId,
                        2,
                        "node.failed",
                        { error: { code: "RUN_TIMEOUT", message: "m" } },
                        { nodeId: "a" },
                    ),
                ),
            ).toBe("running");
            expect(
                await owner.append(
                    runId,
                    failed(runId, 3, "RUN_TIMEOUT"),
                ),
            ).toBe("failed");
        });
    });
});

describe("event validation agrees with workflowEventSchema", () => {
    const at = { nodeId: "a" };
    const event = (type: string, payload: unknown, extra = {}) =>
        makeEvent("r", 1, type, payload, extra);
    const usage = { inputTokens: 1, outputTokens: 0, totalTokens: null };
    const completed = (extra: object) =>
        event("node.completed", { output: "x", ...extra }, at);
    const error = { code: "X", message: "m" };
    const valid = started("r");
    const without = (key: string) =>
        Object.fromEntries(Object.entries(valid).filter(([k]) => k !== key));

    it.each<[string, unknown, boolean]>([
        ["run.started", valid, true],
        ["no nodes", event("run.started", { input: "", nodeIds: [] }), false],
        ["an empty node ID in the order", event("run.started", { input: "", nodeIds: [""] }), false],
        ["a numeric node ID in the order", event("run.started", { input: "", nodeIds: [1] }), false],
        ["node IDs that are not a list", event("run.started", { input: "", nodeIds: "a" }), false],
        ["a missing input", event("run.started", { nodeIds: ["a"] }), false],
        ["a node ID on a run event", { ...valid, nodeId: "a" }, false],
        ["node.started", event("node.started", { input: "" }, at), true],
        ["a null input", event("node.started", { input: null }, at), false],
        ["an unknown payload key", event("node.started", { input: "", x: 1 }, at), false],
        ["a missing node ID", event("node.started", { input: "" }), false],
        ["an empty node ID", event("node.started", { input: "" }, { nodeId: "" }), false],
        ["a null node ID", event("node.started", { input: "" }, { nodeId: null }), false],
        ["node.completed", completed({}), true],
        ["a branch and usage", completed({ branch: "true", usage }), true],
        ["null usage", completed({ usage: null }), true],
        ["a boolean branch", completed({ branch: true }), false],
        ["a null branch", completed({ branch: null }), false],
        ["partial usage", completed({ usage: { inputTokens: 1 } }), false],
        ["extra usage", completed({ usage: { ...usage, x: 1 } }), false],
        ["negative usage", completed({ usage: { ...usage, inputTokens: -1 } }), false],
        ["fractional usage", completed({ usage: { ...usage, inputTokens: 1.5 } }), false],
        ["textual usage", completed({ usage: { ...usage, inputTokens: "1" } }), false],
        ["the largest usage", completed({ usage: { ...usage, inputTokens: 2 ** 53 - 1 } }), true],
        ["unsafe usage", completed({ usage: { ...usage, inputTokens: 2 ** 53 } }), false],
        ["usage that is a list", completed({ usage: [] }), false],
        ["a missing output", event("node.completed", {}, at), false],
        ["node.failed", event("node.failed", { error }, at), true],
        ["empty error text", event("node.failed", { error: { code: "", message: "" } }, at), true],
        ["an error without a message", event("node.failed", { error: { code: "X" } }, at), false],
        ["an error with a stack", event("node.failed", { error: { ...error, stack: "s" } }, at), false],
        ["an error that is text", event("node.failed", { error: "X" }, at), false],
        ["a node ID in a node failure's payload", event("node.failed", { error, nodeId: "a" }, at), false],
        ["node.skipped", event("node.skipped", { reason: "run_failed" }, at), true],
        ["an unknown reason", event("node.skipped", { reason: "x" }, at), false],
        ["run.succeeded", succeeded("r", 1), true],
        ["no outputs", event("run.succeeded", { outputs: [] }), false],
        ["outputs that are not objects", event("run.succeeded", { outputs: ["a"] }), false],
        ["an output without a node", event("run.succeeded", { outputs: [{ output: "x" }] }), false],
        ["a numeric output", event("run.succeeded", { outputs: [{ nodeId: "a", output: 1 }] }), false],
        ["run.failed", failed("r", 1, "X"), true],
        ["a run failure without a node", event("run.failed", { error }), false],
        ["a run failure without an error", event("run.failed", { nodeId: "a" }), false],
        ["an unknown type", event("run.cancelled", { nodeId: "a", error }), false],
        ["an unknown key", { ...valid, extra: 1 }, false],
        ...["runId", "seq", "timestamp", "type", "payload"].map(
            (key): [string, unknown, boolean] => [`no ${key}`, without(key), false],
        ),
        ["an empty run ID", { ...valid, runId: "" }, false],
        ["seq 0", { ...valid, seq: 0 }, false],
        ["a fractional seq", { ...valid, seq: 1.5 }, false],
        ["a textual seq", { ...valid, seq: "1" }, false],
        ["an offset timestamp", { ...valid, timestamp: "2026-01-01T00:00:00.000+01:00" }, false],
        ["February 30", { ...valid, timestamp: "2026-02-30T00:00:00.000Z" }, false],
        ["hour 24", { ...valid, timestamp: "2026-01-01T24:00:00.000Z" }, false],
        ["second 60", { ...valid, timestamp: "2026-01-01T00:00:60.000Z" }, false],
        ["a payload that is a list", { ...valid, payload: [] }, false],
        ["a null payload", { ...valid, payload: null }, false],
        ["a list", [], false],
        ["JSON null", null, false],
        ["text", "run.started", false],
    ])("%s", async (_case, value, expected) => {
        const { rows } = await db.query<{ ok: boolean }>(
            "select public.workflow_run_event_is_valid($1::text::jsonb) as ok",
            [JSON.stringify(value)],
        );
        expect({
            sql: rows[0].ok,
            zod: workflowEventSchema.safeParse(value).success,
        }).toEqual({ sql: expected, zod: expected });
    });

    it("refuses a malformed event without a trace", async () => {
        const runId = await startRun();
        for (const malformed of [
            null,
            {},
            { ...started(runId), extra: 1 },
            // Valid for the schema, but it could not be restored exactly.
            { ...started(runId), timestamp: "2026-01-01T00:00:00Z" },
        ]) {
            expect(await outcome(owner.append(runId, malformed))).toBe(
                CHECK_VIOLATION,
            );
        }
        // SQL NULL rather than JSON null.
        const token = await owner.lease(runId);
        const sqlNull = as(OWNER, () =>
            db.query("select public.append_workflow_run_event($1, null, $2)", [
                runId,
                token,
            ]),
        );
        expect(await outcome(sqlNull)).toBe(CHECK_VIOLATION);
        expect((await readRun(runId)).last_seq).toBe(0);
        expect(await readEvents(runId)).toEqual([]);
    });
});

// PGlite has one connection, so these play out each order in which concurrent
// requests can take the row lock, not the waiting itself.
describe("cancelling workflow runs", () => {
    const begin = async () => {
        const runId = await startRun();
        await owner.append(runId, started(runId));
        return runId;
    };

    it("records the first request and leaves the run running", async () => {
        const runId = await begin();
        expect(await owner.cancel(runId)).toBe("running");
        const first = await readRun(runId);
        expect(first).toMatchObject({
            status: "running",
            cancel_requested_at: expect.any(Date),
        });

        expect(await owner.cancel(runId)).toBe("running");
        expect(await readRun(runId)).toEqual(first);
        // The engine still records what it does until it stops.
        expect(await owner.append(runId, nodeStarted(runId, 2))).toBe("running");
    });

    it.each<[string, boolean, string, string]>([
        ["a requested cancellation", true, "RUN_CANCELLED", "cancelled"],
        ["an abort nobody requested", false, "RUN_CANCELLED", "failed"],
        ["a timeout", false, "RUN_TIMEOUT", "failed"],
        ["a timeout after a request", true, "RUN_TIMEOUT", "failed"],
        ["another failure after a request", true, "NODE_FAILED", "failed"],
    ])("records %s", async (_case, requested, code, status) => {
        const runId = await begin();
        if (requested) await owner.cancel(runId);

        expect(await owner.append(runId, failed(runId, 2, code))).toBe(status);
        expect(await readRun(runId)).toMatchObject({
            status,
            outputs: null,
            error_code: code,
            error_message: `Message of ${code}`,
        });
        expect(
            await outcome(owner.append(runId, succeeded(runId, 3))),
        ).toBe(NOT_READY);
    });

    it("records a cancellation reported by the engine", async () => {
        const runId = await startRun();
        const controller = new AbortController();
        const statuses: string[] = [];
        await engine.run({
            runId,
            signal: controller.signal,
            onEvent: async (event) => {
                statuses.push(await owner.append(runId, event));
                if (event.type === "node.started") {
                    await owner.cancel(runId);
                    controller.abort();
                }
            },
        });

        expect(statuses.at(-1)).toBe("cancelled");
        const restored = (await readEvents(runId)).map(restore);
        // The history keeps the engine's own account of it.
        expect(replayEvents(restored).status).toBe("failed");
    });

    it("keeps a success, whichever request came first", async () => {
        const requestFirst = await begin();
        await owner.cancel(requestFirst);
        expect(
            await owner.append(requestFirst, succeeded(requestFirst, 2)),
        ).toBe("succeeded");

        const successFirst = await begin();
        await owner.append(successFirst, succeeded(successFirst, 2));
        const before = await readRun(successFirst);
        expect(await owner.cancel(successFirst)).toBe("succeeded");
        expect(await readRun(successFirst)).toEqual(before);
        expect(before.cancel_requested_at).toBeNull();
    });

    it("is limited to the owner", async () => {
        const runId = await begin();
        expect(await outcome(other.cancel(runId))).toBe(NOT_FOUND);
        expect((await readRun(runId)).cancel_requested_at).toBeNull();
    });
});

describe("interrupted workflow runs", () => {
    const silentFor = (runId: string, interval: string) =>
        db.query(
            `update public.workflow_runs
             set heartbeat_at = clock_timestamp() - $2::interval,
                 lease_expires_at = case
                     when lease_expires_at is not null
                         then clock_timestamp() - $2::interval
                 end
             where id = $1`,
            [runId, interval],
        );

    it("can only be marked by the owner after 15 silent minutes", async () => {
        const workflowId = await newWorkflow();
        const runId = await startRun(workflowId);
        expect(await owner.interrupt(runId)).toBe("running");
        await silentFor(runId, "14 minutes 50 seconds");
        expect(await owner.interrupt(runId)).toBe("running");

        await silentFor(runId, "15 minutes 1 second");
        expect(await outcome(other.interrupt(runId))).toBe(NOT_FOUND);
        expect(await owner.interrupt(runId)).toBe("failed");
        expect(await readRun(runId)).toMatchObject({
            status: "failed",
            error_code: "RUN_INTERRUPTED",
        });

        // A process that was only slow cannot continue, and the workflow is
        // free to run again.
        expect(await outcome(owner.append(runId, started(runId)))).toBe(
            NOT_READY,
        );
        expect(await outcome(owner.start(workflowId))).toBe("ok");
    });

    it("do not include ended runs", async () => {
        const runId = await startRun();
        await owner.append(runId, started(runId));
        await owner.append(runId, succeeded(runId, 2));
        await silentFor(runId, "1 day");
        const before = await readRun(runId);

        expect(await owner.interrupt(runId)).toBe("succeeded");
        expect(await readRun(runId)).toEqual(before);
    });
});

describe("access to workflow runs", () => {
    const TABLES = ["public.workflow_runs", "public.workflow_run_events"];
    let runId: string;

    beforeAll(async () => {
        runId = await startRun();
        await owner.append(runId, started(runId));
    });

    it.each(TABLES)("shows %s to the owner only", async (table) => {
        const count = async (user: string) =>
            (
                await as(user, () =>
                    db.query(`select 1 from ${table} where user_id = $1`, [
                        OWNER,
                    ]),
                )
            ).rows.length;

        expect(await count(OWNER)).toBeGreaterThan(0);
        expect(await count(OTHER)).toBe(0);
        expect(
            await outcome(as(null, () => db.query(`select 1 from ${table}`))),
        ).toBe(DENIED);
    });

    it.each(TABLES)("refuses direct writes to %s", async (table) => {
        const { rows } = await db.query<{ enabled: boolean }>(
            "select relrowsecurity as enabled from pg_class where oid = $1::regclass",
            [table],
        );
        expect(rows).toEqual([{ enabled: true }]);

        const name = table.replace("public.", "");
        for (const user of [OWNER, null]) {
            for (const sql of [
                `insert into ${table} select * from ${table}`,
                `insert into ${table} default values`,
                `update ${table} set user_id = user_id`,
                `delete from ${table}`,
                `truncate ${table} cascade`,
            ]) {
                await expect(as(user, () => db.query(sql))).rejects.toMatchObject(
                    {
                        code: DENIED,
                        message: `permission denied for table ${name}`,
                    },
                );
            }
        }
    });

    it("refuses callers who are not signed in", async () => {
        for (const call of [
            () => anon.start(crypto.randomUUID()),
            () => anon.append(runId, nodeStarted(runId, 2)),
            () => anon.cancel(runId),
            () => anon.interrupt(runId),
            () => anon.claim(runId),
            () => anon.renew(runId, runId),
            () => anon.pause(runId),
            () => anon.decide(runId, "a", "approved"),
        ]) {
            expect(await outcome(call())).toBe(DENIED);
        }
        // The authenticated role without a user, as from a malformed token.
        await db.query("select set_config('request.jwt.claim.sub', '', false)");
        await db.exec("set role authenticated");
        try {
            for (const sql of [
                `public.start_workflow_run('${runId}', 1, '', '${runId}')`,
                `public.append_workflow_run_event('${runId}', '{}', null)`,
                `public.claim_workflow_run_execution('${runId}', null)`,
                `public.renew_workflow_run_lease('${runId}', '${runId}')`,
                `public.request_workflow_run_pause('${runId}')`,
                `public.decide_workflow_run_approval('${runId}', 'a', 'approved')`,
                `public.request_workflow_run_cancel('${runId}')`,
                `public.mark_workflow_run_interrupted('${runId}')`,
            ]) {
                expect(await outcome(db.query(`select ${sql}`))).toBe(
                    INVALID_AUTHORIZATION,
                );
            }
        } finally {
            await db.exec("reset role");
        }
    });
});

describe("workflows privileges", () => {
    // The worst case: a migration role other than the superuser, whose default
    // privileges hand every new table and function to everyone.
    const PERMISSIVE_MIGRATOR = `
        create role migrator nologin;
        grant usage, create on schema public to migrator;
        grant usage on schema auth to migrator;
        grant references on auth.users to migrator;
        alter default privileges for role migrator in schema public
            grant all on tables to public, anon, authenticated, service_role;
        alter default privileges for role migrator in schema public
            grant all on functions to public, anon, authenticated, service_role;
    `;
    const ALL = [
        "DELETE",
        "INSERT",
        "MAINTAIN",
        "REFERENCES",
        "SELECT",
        "TRIGGER",
        "TRUNCATE",
        "UPDATE",
    ];
    const EXPECTED = {
        public: [],
        anon: [],
        authenticated: ["DELETE", "INSERT", "SELECT", "UPDATE"],
        service_role: [],
    };

    const permissive = new PGlite();

    beforeAll(async () => {
        await permissive.exec(SUPABASE_STAND_INS);
        for (const file of earlierMigrations) {
            await permissive.exec(readMigration(file));
        }
        await permissive.exec(PERMISSIVE_MIGRATOR);
        await permissive.exec("set role migrator");
        // Controls show what the defaults do without a REVOKE.
        await permissive.exec("create table public.control ()");
        await permissive.exec(
            "create function public.control() returns int language sql return 1",
        );
        for (const file of workflowMigrations) {
            await permissive.exec(readMigration(file));
        }
        await permissive.exec("reset role");
        await permissive.query(
            "insert into auth.users (id) values ($1), ($2)",
            [OWNER, OTHER],
        );
    }, 60_000);

    afterAll(() => permissive.close());

    /** Effective privileges, including any inherited through PUBLIC. */
    async function privileges(database: PGlite, table: string) {
        const { rows } = await database.query<{
            role: string;
            privilege: string;
            granted: boolean;
        }>(
            `select role, privilege,
                    has_table_privilege(role, $1, privilege) as granted
             from unnest($2::text[]) as role, unnest($3::text[]) as privilege
             order by privilege`,
            [table, Object.keys(EXPECTED), ALL],
        );
        return Object.fromEntries(
            Object.keys(EXPECTED).map((role) => [
                role,
                rows
                    .filter((row) => row.role === role && row.granted)
                    .map((row) => row.privilege),
            ]),
        );
    }

    it("starts from defaults that would grant everything", async () => {
        expect(await privileges(permissive, "public.control")).toEqual({
            public: ALL,
            anon: ALL,
            authenticated: ALL,
            service_role: ALL,
        });
    });

    it.each<[string, PGlite]>([
        ["no default table grants", db],
        ["permissive defaults of another migration role", permissive],
    ])("are exactly the intended ones with %s", async (_case, database) => {
        expect(await privileges(database, "public.workflows")).toEqual(EXPECTED);
        for (const table of ["workflow_runs", "workflow_run_events"]) {
            expect(await privileges(database, `public.${table}`)).toEqual({
                ...EXPECTED,
                // The runs are readable by column, see the test below.
                authenticated: table === "workflow_runs" ? [] : ["SELECT"],
            });
        }
    });

    const VALIDATOR = "public.workflow_definition_is_valid(jsonb)";
    const ROLES = Object.keys(EXPECTED);

    async function executors(database: PGlite, signature: string) {
        const { rows } = await database.query<{ role: string }>(
            `select role from unnest($2::text[]) as role
             where has_function_privilege(role, $1, 'execute')`,
            [signature, ROLES],
        );
        return rows.map((row) => row.role);
    }

    it("starts from defaults that would let everyone execute", async () => {
        expect(await executors(permissive, "public.control()")).toEqual(ROLES);
    });

    it.each<[string, PGlite]>([
        ["no default table grants", db],
        ["permissive defaults of another migration role", permissive],
    ])(
        "lets only authenticated run the validator with %s",
        async (_case, database) => {
            expect(await executors(database, VALIDATOR)).toEqual([
                "authenticated",
            ]);
        },
    );

    const RUN_FUNCTIONS = [
        "append_workflow_run_event",
        "claim_workflow_run_execution",
        "decide_workflow_run_approval",
        "mark_workflow_run_interrupted",
        "renew_workflow_run_lease",
        "request_workflow_run_cancel",
        "request_workflow_run_pause",
        "start_workflow_run",
    ];
    // Called by the functions above, as their owner, and by nobody else.
    const INTERNAL_FUNCTIONS = [
        "workflow_run_cancel_now",
        "workflow_run_event_is_valid",
        "workflow_run_store_event",
        "workflow_run_timestamp",
    ];

    it.each<[string, PGlite]>([
        ["no default table grants", db],
        ["permissive defaults of another migration role", permissive],
    ])("locks down the run functions with %s", async (_case, database) => {
        // Found by name, so that a new or overloaded function shows up here.
        const { rows } = await database.query<{
            name: string;
            signature: string;
            definer: boolean;
            config: string[];
        }>(
            `select proname as name, oid::regprocedure::text as signature,
                    prosecdef as definer, proconfig as config
             from pg_proc
             where pronamespace = 'public'::regnamespace
                 and proname like '%workflow_run%'
             order by proname`,
        );
        expect(
            rows.map(({ name, definer, config }) => ({ name, definer, config })),
        ).toEqual([
            ...RUN_FUNCTIONS.map((name) => ({
                name,
                definer: true,
                config: ['search_path=""'],
            })),
            ...INTERNAL_FUNCTIONS.map((name) => ({
                name,
                definer: false,
                config: ['search_path=""'],
            })),
        ]);
        for (const { name, signature } of rows) {
            expect(await executors(database, signature)).toEqual(
                RUN_FUNCTIONS.includes(name) ? ["authenticated"] : [],
            );
        }
    });

    it.each<[string, PGlite]>([
        ["no default table grants", db],
        ["permissive defaults of another migration role", permissive],
    ])(
        "locks down the trigger function that guards workflow deletion with %s",
        async (_case, database) => {
            // Its name has no workflow_run in it, so the test above does not
            // find it.
            const { rows } = await database.query<{
                signature: string;
                definer: boolean;
                config: string[];
                trigger: string;
                enabled: string;
                timing: number;
            }>(
                `select p.oid::regprocedure::text as signature,
                        p.prosecdef as definer, p.proconfig as config,
                        t.tgname as trigger, t.tgenabled as enabled,
                        t.tgtype as timing
                 from pg_proc p
                 join pg_trigger t on t.tgfoid = p.oid
                 where p.pronamespace = 'public'::regnamespace
                     and p.proname = 'prevent_workflow_delete_with_active_runs'
                     and t.tgrelid = 'public.workflows'::regclass
                     and not t.tgisinternal`,
            );
            expect(rows).toHaveLength(1);
            expect(rows[0]).toMatchObject({
                definer: true,
                config: ['search_path=""'],
                trigger: "workflows_prevent_delete_with_active_runs",
                enabled: "O",
            });
            // tgtype bits: ROW 1, BEFORE 2, INSERT 4, DELETE 8, UPDATE 16.
            expect(rows[0].timing & (1 | 2 | 4 | 8 | 16)).toBe(1 | 2 | 8);
            // Called by the trigger as its owner, and by nobody else.
            expect(await executors(database, rows[0].signature)).toEqual([]);
        },
    );

    it("supports runs when the functions' owner is not a superuser", async () => {
        const { rows } = await permissive.query<{ id: string }>(
            `insert into public.workflows (user_id, name, definition)
             values ($1, 'W', $2::text::jsonb) returning id`,
            [OWNER, JSON.stringify(engine.linear)],
        );
        const api = runsApi(OWNER, permissive);
        const { run_id: runId } = await api.start(rows[0].id);

        expect(await api.append(runId, started(runId))).toBe("running");
        expect(await api.cancel(runId)).toBe("running");
        expect(await api.interrupt(runId)).toBe("running");
        expect(
            await outcome(runsApi(OTHER, permissive).cancel(runId)),
        ).toBe(NOT_FOUND);
        expect(await api.append(runId, failed(runId, 2, "RUN_CANCELLED"))).toBe(
            "cancelled",
        );
        await as(
            OWNER,
            () => permissive.query("delete from public.workflows"),
            permissive,
        );
        const visible = await as(
            OWNER,
            () => permissive.query("select workflow_id from public.workflow_runs"),
            permissive,
        );
        expect(visible.rows).toEqual([{ workflow_id: null }]);
    });

    it("supports real writes under permissive defaults", async () => {
        const asUser = <T>(userId: string | null, run: () => Promise<T>) =>
            as(userId, run, permissive);
        const query = <T = unknown>(sql: string, params: unknown[] = []) =>
            permissive.query<T>(sql, params);
        const validate = () =>
            query(
                "select public.workflow_definition_is_valid($1::text::jsonb) as ok",
                [JSON.stringify(def(ab))],
            );
        // Timestamps are fixed in the past: now() can return the same value
        // for consecutive statements, so it cannot show that a row was touched.
        const insertFor = (owner: string) =>
            query<{ id: string }>(
                `insert into public.workflows (user_id, name, created_at, updated_at)
                 values ($1, 'W', '2000-01-01Z', '2000-01-01Z') returning id`,
                [owner],
            );

        // The triggers below must work without any of this.
        for (const trigger of [
            "public.enforce_workflow_revision()",
            "public.prevent_workflow_identity_change()",
        ]) {
            expect(await executors(permissive, trigger)).not.toContain(
                "authenticated",
            );
        }

        await asUser(OWNER, async () => {
            expect((await validate()).rows).toEqual([{ ok: true }]);

            const { id } = (await insertFor(OWNER)).rows[0];
            // The trigger must overwrite even a supplied updated_at with the
            // time of this statement's transaction.
            const updated = await query(
                `update public.workflows
                 set definition = $2::text::jsonb, revision = revision + 1,
                     updated_at = '2001-01-01Z'
                 where id = $1
                 returning revision,
                     updated_at = now() as touched,
                     created_at = '2000-01-01Z' as kept`,
                [id, JSON.stringify(def(ab, [edge("1", "a", "b")]))],
            );
            expect(updated.rows).toEqual([
                { revision: 2, touched: true, kept: true },
            ]);

            // The constraint and both triggers still reject bad writes.
            for (const set of [
                "definition = '{}', revision = revision + 1",
                "name = 'N'",
                "id = gen_random_uuid(), revision = revision + 1",
            ]) {
                expect(
                    await outcome(query(`update public.workflows set ${set}`)),
                ).toBe(CHECK_VIOLATION);
            }
            expect(await outcome(insertFor(OTHER))).toBe(RLS_VIOLATION);
        });

        await asUser(OTHER, async () => {
            expect(
                (await query("select 1 from public.workflows")).rows,
            ).toHaveLength(0);
            for (const sql of [
                "update public.workflows set revision = 3",
                "delete from public.workflows",
            ]) {
                expect((await query(sql)).affectedRows).toBe(0);
            }
        });

        await asUser(null, async () => {
            await expect(validate()).rejects.toMatchObject({
                code: "42501",
                message:
                    "permission denied for function workflow_definition_is_valid",
            });
            await expect(
                query("select 1 from public.workflows"),
            ).rejects.toMatchObject({
                code: "42501",
                message: "permission denied for table workflows",
            });
        });

        const deleted = await asUser(OWNER, () =>
            query("delete from public.workflows"),
        );
        expect(deleted.affectedRows).toBe(1);
    });
});

describe("the per-user limit on running runs", () => {
    const LIMIT = 3;
    const startMany = async (api: ReturnType<typeof runsApi>, count: number) => {
        const ids: string[] = [];
        for (let i = 0; i < count; i += 1) {
            ids.push((await api.start(await newWorkflowFor(api))).run_id);
        }
        return ids;
    };
    // Each workflow may have one running run, so every start needs its own.
    const newWorkflowFor = async (api: ReturnType<typeof runsApi>) =>
        (await insert(api === other ? OTHER : OWNER, engine.linear, "W")).rows[0]
            .id as string;

    it("states the limit the tests below assume", () => {
        expect(
            readMigration("20270102000000_workflow_run_concurrency_limit.sql"),
        ).toContain(`max_running_runs constant integer := ${LIMIT};`);
    });

    it("allows the limit and refuses the next start, creating nothing", async () => {
        await startMany(owner, LIMIT);
        const before = await db.query(
            "select 1 from public.workflow_runs where user_id = $1",
            [OWNER],
        );

        expect(await outcome(owner.start(await newWorkflowFor(owner)))).toBe(
            TOO_MANY_RUNS,
        );

        const after = await db.query(
            "select 1 from public.workflow_runs where user_id = $1",
            [OWNER],
        );
        expect(after.rows).toHaveLength(before.rows.length);
    });

    it("counts per user", async () => {
        await startMany(owner, LIMIT);

        expect(await outcome(other.start(await newWorkflowFor(other)))).toBe(
            "ok",
        );
    });

    it("frees a slot when a run ends", async () => {
        const [first] = await startMany(owner, LIMIT);
        await owner.append(first, started(first));
        await owner.append(first, failed(first, 2, "NODE_FAILED"));

        expect(await outcome(owner.start(await newWorkflowFor(owner)))).toBe(
            "ok",
        );
        expect(await outcome(owner.start(await newWorkflowFor(owner)))).toBe(
            TOO_MANY_RUNS,
        );
    });

    it("does not count ended runs", async () => {
        for (const id of await startMany(owner, LIMIT)) {
            await owner.append(id, started(id));
            await owner.append(id, failed(id, 2, "NODE_FAILED"));
        }

        expect(await startMany(owner, LIMIT)).toHaveLength(LIMIT);
    });

    it("returns the original run for a repeated key even at the limit", async () => {
        const workflowId = await newWorkflowFor(owner);
        const key = crypto.randomUUID();
        const original = await owner.start(workflowId, key);
        await startMany(owner, LIMIT - 1);

        const repeat = await owner.start(workflowId, key);

        expect(repeat).toMatchObject({ run_id: original.run_id, created: false });
    });

    it("reports a workflow that does not exist before the limit", async () => {
        await startMany(owner, LIMIT);

        expect(await outcome(owner.start(crypto.randomUUID()))).toBe(NOT_FOUND);
    });

    it("still refuses anonymous callers", async () => {
        expect(await outcome(anon.start(crypto.randomUUID()))).toBe(DENIED);
    });

    it("serialises a user's starts before counting", async () => {
        // PGlite has one connection, so a race cannot be run here, and this
        // only checks the order of the steps in the function's source: the
        // transaction-scoped lock, a second look for the key, the count and
        // then the insert. The comments are stripped so that they cannot
        // satisfy it.
        const { rows } = await db.query<{ source: string }>(
            "select prosrc as source from pg_proc where proname = 'start_workflow_run'",
        );
        const source = rows[0].source.replace(/--.*$/gm, "");
        const lookup = "runs.idempotency_key = p_idempotency_key";
        const first = source.indexOf(lookup);
        const lock = source.indexOf("pg_catalog.pg_advisory_xact_lock");
        const second = source.indexOf(lookup, lock);
        const count = source.indexOf("active.status in");
        const inserted = source.indexOf("insert into public.workflow_runs");

        expect(first).toBeGreaterThan(-1);
        expect(lock).toBeGreaterThan(first);
        expect(second).toBeGreaterThan(lock);
        expect(count).toBeGreaterThan(second);
        expect(inserted).toBeGreaterThan(count);
        expect(source).toContain("caller::text");
    });

    it("documents the isolation level it depends on", () => {
        expect(
            readMigration("20270102000000_workflow_run_concurrency_limit.sql"),
        ).toContain("READ\n-- COMMITTED");
    });
});

describe("the per-user rate limit", () => {
    const LIMIT = 10;
    const RATE_LIMITED = "54429";
    const apiOf = (user: string) => (user === OWNER ? owner : other);

    const workflowOf = async (user: string) =>
        (await insert(user, engine.linear, "W")).rows[0].id as string;

    /** Starts a run and ends it, so that it uses the rate and not concurrency. */
    async function startAndEnd(user = OWNER) {
        const api = apiOf(user);
        const { run_id: runId } = await api.start(await workflowOf(user));
        await api.append(runId, started(runId));
        await api.append(runId, failed(runId, 2, "NODE_FAILED"));
        return runId;
    }
    async function fillWindow(user = OWNER, count = LIMIT) {
        const ids: string[] = [];
        for (let i = 0; i < count; i += 1) ids.push(await startAndEnd(user));
        return ids;
    }
    const age = (runId: string, interval: string) =>
        db.query(
            "update public.workflow_runs set created_at = now() - $2::interval where id = $1",
            [runId, interval],
        );
    const countRuns = async (user = OWNER) =>
        (
            await db.query<{ n: number }>(
                // Earlier tests' runs have been made old by beforeEach.
                `select count(*)::int as n from public.workflow_runs
                 where user_id = $1 and created_at > now() - interval '1 hour'`,
                [user],
            )
        ).rows[0].n;

    it("states the limits the tests below assume", () => {
        const sql = readMigration(
            "20270102000000_workflow_run_concurrency_limit.sql",
        );
        expect(sql).toContain(`max_runs_per_window constant integer := ${LIMIT};`);
        expect(sql).toContain("rate_window constant interval := interval '10 minutes';");
        expect(sql).toContain("errcode = '54429'");
    });

    it("allows 10 runs in the window and refuses the 11th, creating nothing", async () => {
        await fillWindow();

        expect(await outcome(owner.start(await workflowOf(OWNER)))).toBe(
            RATE_LIMITED,
        );
        expect(await countRuns()).toBe(LIMIT);
    });

    it("counts ended runs as well as running ones", async () => {
        // Ten ended runs, none running: only the rate can be what refuses.
        await fillWindow();
        const { rows } = await db.query(
            "select 1 from public.workflow_runs where status = 'running'",
        );
        expect(rows).toHaveLength(0);

        expect(await outcome(owner.start(await workflowOf(OWNER)))).toBe(
            RATE_LIMITED,
        );
    });

    it("does not count a refused start, so the refusal does not extend itself", async () => {
        const ids = await fillWindow();
        for (let i = 0; i < 3; i += 1) {
            expect(await outcome(owner.start(await workflowOf(OWNER)))).toBe(
                RATE_LIMITED,
            );
        }
        expect(await countRuns()).toBe(LIMIT);

        await age(ids[0], "11 minutes");

        // One slot frees up when the oldest leaves the window: not three.
        expect(await outcome(owner.start(await workflowOf(OWNER)))).toBe("ok");
    });

    it("lets runs leave the window, at 10 minutes", async () => {
        const ids = await fillWindow();
        await age(ids[0], "9 minutes");
        expect(await outcome(owner.start(await workflowOf(OWNER)))).toBe(
            RATE_LIMITED,
        );

        await age(ids[0], "11 minutes");
        expect(await outcome(owner.start(await workflowOf(OWNER)))).toBe("ok");
        // That start took the slot again.
        expect(await outcome(owner.start(await workflowOf(OWNER)))).toBe(
            RATE_LIMITED,
        );
    });

    it("frees every slot once the whole window has passed", async () => {
        for (const id of await fillWindow()) await age(id, "11 minutes");

        for (let i = 0; i < 3; i += 1) {
            expect(await outcome(owner.start(await workflowOf(OWNER)))).toBe("ok");
        }
    });

    it("returns the original run for a repeated key, at the limit", async () => {
        await fillWindow(OWNER, LIMIT - 1);
        const workflowId = await workflowOf(OWNER);
        const key = crypto.randomUUID();
        const original = await owner.start(workflowId, key);
        // The window is now full.
        expect(await outcome(owner.start(await workflowOf(OWNER)))).toBe(
            RATE_LIMITED,
        );

        const repeat = await owner.start(workflowId, key);

        expect(repeat).toMatchObject({ run_id: original.run_id, created: false });
        expect(await countRuns()).toBe(LIMIT);
    });

    it("returns the original run even when its workflow has since gone", async () => {
        const workflowId = await workflowOf(OWNER);
        const key = crypto.randomUUID();
        const original = await owner.start(workflowId, key);
        await fillWindow(OWNER, LIMIT - 1);
        // A workflow with a run that has not ended cannot be deleted.
        await owner.cancel(original.run_id);
        await db.query("delete from public.workflows where id = $1", [workflowId]);

        expect(await owner.start(workflowId, key)).toMatchObject({
            run_id: original.run_id,
            created: false,
        });
    });

    it("counts runs of workflows that were deleted", async () => {
        await fillWindow();
        await db.query("delete from public.workflows where user_id = $1", [OWNER]);

        expect(await countRuns()).toBe(LIMIT);
        expect(await outcome(owner.start(await workflowOf(OWNER)))).toBe(
            RATE_LIMITED,
        );
    });

    it("keeps a separate window for each user", async () => {
        await fillWindow(OWNER);

        expect(await outcome(other.start(await workflowOf(OTHER)))).toBe("ok");
        expect(await countRuns(OTHER)).toBe(1);
    });

    it("checks the concurrency limit first, and keeps both limits", async () => {
        // Seven ended and three running: both limits are reached together.
        await fillWindow(OWNER, LIMIT - 3);
        const running: string[] = [];
        for (let i = 0; i < 3; i += 1) {
            running.push((await owner.start(await workflowOf(OWNER))).run_id);
        }

        expect(await outcome(owner.start(await workflowOf(OWNER)))).toBe(
            TOO_MANY_RUNS,
        );

        // Ending the three leaves the rate as the only thing in the way.
        for (const id of running) {
            await owner.append(id, started(id));
            await owner.append(id, failed(id, 2, "NODE_FAILED"));
        }
        expect(await outcome(owner.start(await workflowOf(OWNER)))).toBe(
            RATE_LIMITED,
        );
        expect(await countRuns()).toBe(LIMIT);
    });

    it("does not let a refused start use any capacity of the other limit", async () => {
        await fillWindow();
        const before = await countRuns();

        await outcome(owner.start(await workflowOf(OWNER)));

        // Refused for the rate: nothing running was created either.
        expect(await countRuns()).toBe(before);
        const { rows } = await db.query(
            "select 1 from public.workflow_runs where status = 'running'",
        );
        expect(rows).toHaveLength(0);
    });

    it("is refused to anonymous callers, and leaves the other functions' errors alone", async () => {
        expect(await outcome(anon.start(crypto.randomUUID()))).toBe(DENIED);
        expect(await outcome(owner.start(crypto.randomUUID()))).toBe(NOT_FOUND);
    });

    it("takes the lock before it counts anything, and counts after looking for the key again", async () => {
        // Order of the statements only: PGlite has one connection, so it
        // cannot show two starts waiting for each other.
        const { rows } = await db.query<{ source: string }>(
            "select prosrc as source from pg_proc where proname = 'start_workflow_run'",
        );
        const source = rows[0].source.replace(/--.*$/gm, "");
        const lookup = "runs.idempotency_key = p_idempotency_key";
        const lock = source.indexOf("pg_catalog.pg_advisory_xact_lock");
        const second = source.indexOf(lookup, lock);
        const concurrency = source.indexOf("active.status in");
        const rate = source.indexOf("recent.created_at");
        const inserted = source.indexOf("insert into public.workflow_runs");

        expect(lock).toBeGreaterThan(-1);
        expect(second).toBeGreaterThan(lock);
        expect(concurrency).toBeGreaterThan(second);
        expect(rate).toBeGreaterThan(concurrency);
        expect(inserted).toBeGreaterThan(rate);
    });

    it("has an index for the rate count", async () => {
        const { rows } = await db.query<{ indexdef: string }>(
            "select indexdef from pg_indexes where indexname = 'workflow_runs_user_id_created_at_idx'",
        );
        expect(rows[0]?.indexdef).toContain("(user_id, created_at DESC)");
    });
});

// ---------------------------------------------------------------------------
// Pausing, approvals and leases (20270103000000_workflow_run_pause_resume).
//
// PGlite has a single connection, so these tests prove what each statement
// does and what state it leaves. They do not prove that two concurrent
// connections are serialised by the run's row lock; that needs a real
// PostgreSQL with two sessions.
// ---------------------------------------------------------------------------

const LEASE_LOST = "55L01";
const NO_APPROVAL = "55L02";
const DECISION_CONFLICT = "55L03";
const BUDGET_EXHAUSTED = "54430";
const LIVE_LEASE = "55006";
const DELETE_BLOCKED = "23503";

const waitingEvent = (runId: string, seq: number, nodeId = "a") =>
    makeEvent(runId, seq, "node.waiting", {}, { nodeId });
const pausedEvent = (runId: string, seq: number, reason = "approval") =>
    makeEvent(runId, seq, "run.paused", { reason });
const resumedEvent = (runId: string, seq: number, reason = "paused") =>
    makeEvent(runId, seq, "run.resumed", { reason });
const decidedEvent = (runId: string, seq: number, decision = "approved") =>
    makeEvent(runId, seq, "approval.decided", { decision }, { nodeId: "a" });
const completedEvent = (runId: string, seq: number, output = "x") =>
    makeEvent(runId, seq, "node.completed", { output }, { nodeId: "a" });

const expireLease = (runId: string) =>
    db.query(
        `update public.workflow_runs
         set lease_expires_at = clock_timestamp() - interval '1 second'
         where id = $1`,
        [runId],
    );

/** A run that has started node a and recorded that it waits for approval. */
const waitingRun = async () => {
    const runId = await startRun();
    await owner.append(runId, started(runId));
    await owner.append(runId, nodeStarted(runId, 2));
    await owner.append(runId, waitingEvent(runId, 3));
    return runId;
};

/** The same, paused for the approval. */
const pausedForApproval = async () => {
    const runId = await waitingRun();
    expect(await owner.append(runId, pausedEvent(runId, 4))).toBe("paused");
    return runId;
};

const validEvent = async (event: unknown) =>
    (
        await db.query<{ ok: boolean }>(
            "select public.workflow_run_event_is_valid($1::text::jsonb) as ok",
            [JSON.stringify(event)],
        )
    ).rows[0].ok;

describe("the events of pausing and approvals", () => {
    const id = "00000000-0000-4000-8000-000000000001";

    it.each<[string, unknown]>([
        ["node.waiting", waitingEvent(id, 3)],
        ["approval.decided approved", decidedEvent(id, 5, "approved")],
        ["approval.decided rejected", decidedEvent(id, 5, "rejected")],
        ["run.paused for an approval", pausedEvent(id, 4, "approval")],
        ["run.paused by a request", pausedEvent(id, 4, "manual")],
        ["run.resumed from a pause", resumedEvent(id, 6, "paused")],
        ["run.resumed after an interruption", resumedEvent(id, 6, "interrupted")],
    ])("accepts %s", async (_name, event) => {
        expect(await validEvent(event)).toBe(true);
        expect(workflowEventSchema.safeParse(event).success).toBe(true);
    });

    it.each<[string, unknown]>([
        ["node.waiting with a payload", makeEvent(id, 3, "node.waiting", { x: 1 }, { nodeId: "a" })],
        ["node.waiting without a node", makeEvent(id, 3, "node.waiting", {})],
        ["node.waiting with a null payload", makeEvent(id, 3, "node.waiting", null, { nodeId: "a" })],
        ["approval.decided without a decision", makeEvent(id, 5, "approval.decided", {}, { nodeId: "a" })],
        ["approval.decided with another decision", decidedEvent(id, 5, "maybe")],
        ["approval.decided with a number", makeEvent(id, 5, "approval.decided", { decision: 1 }, { nodeId: "a" })],
        ["approval.decided with an extra field", makeEvent(id, 5, "approval.decided", { decision: "approved", by: "x" }, { nodeId: "a" })],
        ["approval.decided without a node", makeEvent(id, 5, "approval.decided", { decision: "approved" })],
        ["run.paused without a reason", makeEvent(id, 4, "run.paused", {})],
        ["run.paused with another reason", pausedEvent(id, 4, "cancel")],
        ["run.paused with an extra field", makeEvent(id, 4, "run.paused", { reason: "manual", x: 1 })],
        ["run.paused with a node", makeEvent(id, 4, "run.paused", { reason: "manual" }, { nodeId: "a" })],
        ["run.resumed without a reason", makeEvent(id, 6, "run.resumed", {})],
        ["run.resumed with another reason", resumedEvent(id, 6, "approval")],
        ["run.resumed with an extra field", makeEvent(id, 6, "run.resumed", { reason: "paused", x: 1 })],
        ["run.resumed with a node", makeEvent(id, 6, "run.resumed", { reason: "paused" }, { nodeId: "a" })],
    ])("refuses %s", async (_name, event) => {
        expect(await validEvent(event)).toBe(false);
        expect(workflowEventSchema.safeParse(event).success).toBe(false);
    });

    it("stores a node ID only for the events that have one", async () => {
        const runId = await startRun();
        await owner.append(runId, started(runId));
        for (const [type, payload] of [
            ["run.paused", { reason: "manual" }],
            ["run.resumed", { reason: "paused" }],
        ] as const) {
            await expect(
                db.query(
                    `insert into public.workflow_run_events
                         (run_id, user_id, seq, type, node_id, payload, created_at)
                     values ($1, $2, 2, $3, 'a', $4::text::jsonb, now())`,
                    [runId, OWNER, type, JSON.stringify(payload)],
                ),
            ).rejects.toMatchObject({ code: CHECK_VIOLATION });
        }
        await expect(
            db.query(
                `insert into public.workflow_run_events
                     (run_id, user_id, seq, type, node_id, payload, created_at)
                 values ($1, $2, 2, 'node.waiting', null, '{}'::jsonb, now())`,
                [runId, OWNER],
            ),
        ).rejects.toMatchObject({ code: CHECK_VIOLATION });
    });
});

describe("claiming a run for execution", () => {
    it("claims a new run to start it", async () => {
        const { run_id } = await owner.start(await newWorkflow());
        const claim = await owner.claim(run_id);
        expect(claim).toMatchObject({
            outcome: "claimed",
            mode: "start",
            last_event_seq: 0,
            run_status: "running",
        });
        expect(claim.token).toEqual(expect.any(String));
        expect(new Date(claim.expires_at as string).getTime()).toBeGreaterThan(
            Date.now(),
        );
        expect((await readRun(run_id)).lease_token).toBe(claim.token);
    });

    it("refuses a second claim while the lease is live", async () => {
        const { run_id } = await owner.start(await newWorkflow());
        await owner.claim(run_id);
        expect(await outcome(owner.claim(run_id))).toBe(LIVE_LEASE);
        expect(await outcome(owner.claim(run_id, crypto.randomUUID()))).toBe(
            LIVE_LEASE,
        );
    });

    it("answers a repeated claim with its key by the same lease", async () => {
        const { run_id } = await owner.start(await newWorkflow());
        const key = crypto.randomUUID();
        const first = await owner.claim(run_id, key);
        const again = await owner.claim(run_id, key);
        expect(again).toEqual(first);
        // Another key is another claimant.
        expect(await outcome(owner.claim(run_id, crypto.randomUUID()))).toBe(
            LIVE_LEASE,
        );
    });

    it("does not keep the claim key of a run once it has ended", async () => {
        const { run_id } = await owner.start(await newWorkflow());
        const key = crypto.randomUUID();
        await owner.claim(run_id, key);
        await owner.append(run_id, started(run_id));
        await owner.append(run_id, failed(run_id, 2, "NODE_FAILED"));
        expect(await outcome(owner.claim(run_id, key))).toBe(NOT_READY);
        expect(await readRun(run_id)).toMatchObject({
            lease_token: null,
            lease_expires_at: null,
            lease_claim_key: null,
        });
    });

    it("claims a run whose lease has expired as an interruption", async () => {
        const runId = await startRun();
        await owner.append(runId, started(runId));
        await owner.append(runId, nodeStarted(runId, 2));
        await expireLease(runId);

        const claim = await owner.claim(runId);
        expect(claim).toMatchObject({
            outcome: "claimed",
            mode: "interrupted",
            last_event_seq: 2,
        });
        expect(await readRun(runId)).toMatchObject({
            recovery_count: 1,
            resume_reason: "interrupted",
        });
    });

    it("demands run.resumed as the first event after a claim", async () => {
        const runId = await startRun();
        await owner.append(runId, started(runId));
        await owner.append(runId, nodeStarted(runId, 2));
        await expireLease(runId);
        await owner.claim(runId);

        expect(
            await outcome(owner.append(runId, completedEvent(runId, 3))),
        ).toBe(OUT_OF_SEQUENCE);
        expect(
            await outcome(owner.append(runId, resumedEvent(runId, 3, "paused"))),
        ).toBe(OUT_OF_SEQUENCE);
        expect(
            await owner.append(runId, resumedEvent(runId, 3, "interrupted")),
        ).toBe("running");
        expect((await readRun(runId)).resume_reason).toBeNull();
        // It is not an event a run may record on its own.
        expect(
            await outcome(owner.append(runId, resumedEvent(runId, 4, "interrupted"))),
        ).toBe(OUT_OF_SEQUENCE);
    });

    it("allows three recoveries and no fourth", async () => {
        const runId = await startRun();
        await owner.append(runId, started(runId));
        let seq = 2;
        for (let recovery = 1; recovery <= 3; recovery++) {
            await expireLease(runId);
            expect((await owner.claim(runId)).mode).toBe("interrupted");
            await owner.append(runId, resumedEvent(runId, seq++, "interrupted"));
            expect((await readRun(runId)).recovery_count).toBe(recovery);
        }
        await expireLease(runId);
        expect(await outcome(owner.claim(runId))).toBe(BUDGET_EXHAUSTED);
        // Nothing was changed by the refusal, so the run can still be ended.
        expect((await readRun(runId)).recovery_count).toBe(3);
        await db.query(
            `update public.workflow_runs
             set heartbeat_at = clock_timestamp() - interval '1 hour'
             where id = $1`,
            [runId],
        );
        expect(await owner.interrupt(runId)).toBe("failed");
    });

    it("refuses a run that has ended", async () => {
        const runId = await startRun();
        await owner.append(runId, started(runId));
        await owner.append(runId, succeeded(runId, 2));
        expect(await outcome(owner.claim(runId))).toBe(NOT_READY);
    });

    it("refuses another user's run", async () => {
        const { run_id } = await owner.start(await newWorkflow());
        expect(await outcome(other.claim(run_id))).toBe(NOT_FOUND);
        expect(await outcome(owner.claim(crypto.randomUUID()))).toBe(NOT_FOUND);
    });

    it("cancels a run that nobody is executing, when that was asked", async () => {
        const runId = await startRun();
        await owner.append(runId, started(runId));
        expect(await owner.cancel(runId)).toBe("running");
        await expireLease(runId);

        expect(await owner.claim(runId)).toMatchObject({
            outcome: "cancelled",
            token: null,
            run_status: "cancelled",
        });
        expect(await readRun(runId)).toMatchObject({ status: "cancelled" });
    });
});

describe("fencing by the lease token", () => {
    it("refuses events from an executor that has lost its lease", async () => {
        const runId = await startRun();
        const stale = await owner.lease(runId);
        await owner.append(runId, started(runId), stale);
        await expireLease(runId);
        const fresh = await owner.claim(runId);
        await owner.append(runId, resumedEvent(runId, 2, "interrupted"), fresh.token);

        expect(
            await outcome(owner.append(runId, nodeStarted(runId, 3), stale)),
        ).toBe(LEASE_LOST);
        expect(
            await owner.append(runId, nodeStarted(runId, 3), fresh.token),
        ).toBe("running");
        expect((await readEvents(runId)).map((e) => e.seq)).toEqual([1, 2, 3]);
    });

    it.each<[string, string | null]>([
        ["no token", null],
        ["a token nobody holds", "00000000-0000-4000-8000-0000000000aa"],
    ])("refuses %s", async (_name, token) => {
        const runId = await startRun();
        expect(await outcome(owner.append(runId, started(runId), token))).toBe(
            LEASE_LOST,
        );
        expect(await readEvents(runId)).toHaveLength(0);
    });

    it("refuses the old two-argument function, which is gone", async () => {
        const { rows } = await db.query(
            `select 1 from pg_proc
             where proname = 'append_workflow_run_event'
                 and pronargs = 2`,
        );
        expect(rows).toEqual([]);
    });

    it("refuses an append with the current token once its lease has expired", async () => {
        const runId = await startRun();
        const token = await owner.lease(runId);
        await owner.append(runId, started(runId), token);
        await expireLease(runId);
        const before = await readRun(runId);

        expect(await outcome(owner.append(runId, nodeStarted(runId, 2), token))).toBe(
            LEASE_LOST,
        );
        // Nothing was written, and the refused append did not renew the lease.
        expect((await readEvents(runId)).map((e) => e.seq)).toEqual([1]);
        expect(await readRun(runId)).toMatchObject({
            lease_token: token,
            last_seq: before.last_seq,
            lease_expires_at: before.lease_expires_at,
        });
    });

    it("accepts an append with the current token while its lease is live", async () => {
        const runId = await startRun();
        const token = await owner.lease(runId);
        await owner.append(runId, started(runId), token);
        expect(await owner.append(runId, nodeStarted(runId, 2), token)).toBe(
            "running",
        );
        expect(
            new Date((await readRun(runId)).lease_expires_at as Date).getTime(),
        ).toBeGreaterThan(Date.now());
    });

    it("refuses an old token after its expired lease was claimed", async () => {
        const runId = await startRun();
        const stale = await owner.lease(runId);
        await owner.append(runId, started(runId), stale);
        await expireLease(runId);
        const fresh = await owner.claim(runId);
        expect(fresh.token).not.toBe(stale);

        expect(await outcome(owner.append(runId, nodeStarted(runId, 2), stale))).toBe(
            LEASE_LOST,
        );
        expect(await outcome(owner.renew(runId, stale))).toBe(LEASE_LOST);
        expect((await readRun(runId)).lease_token).toBe(fresh.token);
    });

    it("renews a live lease, and only for its holder", async () => {
        const runId = await startRun();
        const token = await owner.lease(runId);
        await owner.append(runId, started(runId), token);
        const before = new Date((await readRun(runId)).lease_expires_at as Date);

        const renewed = new Date(await owner.renew(runId, token));
        expect(renewed.getTime()).toBeGreaterThan(Date.now());
        expect(renewed.getTime()).toBeGreaterThanOrEqual(before.getTime());
        expect(await outcome(owner.claim(runId))).toBe(LIVE_LEASE);

        expect(
            await outcome(owner.renew(runId, "00000000-0000-4000-8000-0000000000aa")),
        ).toBe(LEASE_LOST);
        expect(await outcome(other.renew(runId, token))).toBe(NOT_FOUND);
    });

    it("refuses to renew the current token once its lease has expired", async () => {
        const runId = await startRun();
        const token = await owner.lease(runId);
        await expireLease(runId);
        const before = await readRun(runId);

        expect(await outcome(owner.renew(runId, token))).toBe(LEASE_LOST);
        expect((await readRun(runId)).lease_expires_at).toEqual(
            before.lease_expires_at,
        );
        // The run is still claimable by a replacement executor.
        expect((await owner.claim(runId)).token).not.toBe(token);
    });

    it("does not renew the lease of a run that has ended", async () => {
        const runId = await startRun();
        const token = await owner.lease(runId);
        await owner.append(runId, started(runId), token);
        await owner.append(runId, succeeded(runId, 2), token);
        expect(await outcome(owner.renew(runId, token))).toBe(NOT_READY);
    });

    it("renews the lease with every event", async () => {
        const runId = await startRun();
        const token = await owner.lease(runId);
        await db.query(
            `update public.workflow_runs
             set lease_expires_at = clock_timestamp() + interval '1 second'
             where id = $1`,
            [runId],
        );
        await owner.append(runId, started(runId), token);
        expect(
            new Date((await readRun(runId)).lease_expires_at as Date).getTime(),
        ).toBeGreaterThan(Date.now() + 60_000);
    });
});

describe("approvals", () => {
    it("pauses the run when the approval starts waiting", async () => {
        const runId = await pausedForApproval();
        expect(await readRun(runId)).toMatchObject({
            status: "paused",
            pause_reason: "approval",
            waiting_node_id: "a",
            approval_decision: null,
            lease_token: null,
            lease_expires_at: null,
            lease_claim_key: null,
            wait_count: 1,
            pause_count: 0,
            paused_at: expect.any(Date),
        });
    });

    it("refuses events that skip the approval", async () => {
        const runId = await waitingRun();
        expect(
            await outcome(owner.append(runId, completedEvent(runId, 4))),
        ).toBe(OUT_OF_SEQUENCE);
        expect(
            await outcome(owner.append(runId, nodeStarted(runId, 4))),
        ).toBe(OUT_OF_SEQUENCE);
        expect(
            await outcome(owner.append(runId, pausedEvent(runId, 4, "manual"))),
        ).toBe(OUT_OF_SEQUENCE);
    });

    it("refuses a pause for an approval that is not waiting", async () => {
        const runId = await startRun();
        await owner.append(runId, started(runId));
        await owner.append(runId, nodeStarted(runId, 2));
        expect(
            await outcome(owner.append(runId, pausedEvent(runId, 3, "approval"))),
        ).toBe(OUT_OF_SEQUENCE);
    });

    it("refuses writes to a paused run, which holds no lease", async () => {
        const runId = await pausedForApproval();
        expect(
            await outcome(owner.append(runId, resumedEvent(runId, 5), null)),
        ).toBe(LEASE_LOST);
    });

    it("records an approval, and continues it as its own output", async () => {
        const runId = await pausedForApproval();
        expect(await owner.decide(runId, "a", "approved")).toBe("approved");
        expect(await readRun(runId)).toMatchObject({
            status: "paused",
            approval_decision: "approved",
            last_seq: 5,
        });
        const decision = (await readEvents(runId)).at(-1);
        expect(decision).toMatchObject({
            seq: 5,
            type: "approval.decided",
            node_id: "a",
            payload: { decision: "approved" },
        });

        const claim = await owner.claim(runId);
        expect(claim).toMatchObject({
            outcome: "claimed",
            mode: "paused",
            last_event_seq: 5,
            run_status: "running",
        });
        // A wrong first event, then the right one.
        expect(
            await outcome(owner.append(runId, completedEvent(runId, 6))),
        ).toBe(OUT_OF_SEQUENCE);
        expect(await owner.append(runId, resumedEvent(runId, 6, "paused"))).toBe(
            "running",
        );
        expect(await readRun(runId)).toMatchObject({
            pause_reason: null,
            waiting_node_id: "a",
            approval_decision: "approved",
            resume_reason: null,
            paused_at: null,
        });
        expect(
            await outcome(owner.append(runId, failed(runId, 7, "NODE_FAILED"))),
        ).toBe(OUT_OF_SEQUENCE);
        expect(await owner.append(runId, completedEvent(runId, 7))).toBe("running");
        expect(await readRun(runId)).toMatchObject({
            waiting_node_id: null,
            approval_decision: null,
        });
        expect(await owner.append(runId, succeeded(runId, 8))).toBe("succeeded");
    });

    it("refuses an approved approval that completes differently", async () => {
        const runId = await pausedForApproval();
        await owner.decide(runId, "a", "approved");
        await owner.claim(runId);
        await owner.append(runId, resumedEvent(runId, 6));
        expect(
            await outcome(
                owner.append(
                    runId,
                    failed(runId, 7, "APPROVAL_REJECTED", "Rejected"),
                ),
            ),
        ).toBe(OUT_OF_SEQUENCE);
        expect(
            await outcome(
                owner.append(
                    runId,
                    makeEvent(runId, 7, "node.completed", { output: "x", usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 } }, { nodeId: "a" }),
                ),
            ),
        ).toBe(OUT_OF_SEQUENCE);
    });

    it("fails a rejected approval as APPROVAL_REJECTED only", async () => {
        const runId = await pausedForApproval();
        expect(await owner.decide(runId, "a", "rejected")).toBe("rejected");
        await owner.claim(runId);
        await owner.append(runId, resumedEvent(runId, 6));
        expect(
            await outcome(owner.append(runId, completedEvent(runId, 7))),
        ).toBe(OUT_OF_SEQUENCE);
        const rejected = makeEvent(
            runId,
            7,
            "node.failed",
            { error: { code: "APPROVAL_REJECTED", message: "Rejected" } },
            { nodeId: "a" },
        );
        expect(await owner.append(runId, rejected)).toBe("running");
        expect(await readRun(runId)).toMatchObject({
            waiting_node_id: null,
            approval_decision: null,
        });
        expect(
            await owner.append(runId, failed(runId, 8, "APPROVAL_REJECTED", "Rejected")),
        ).toBe("failed");
    });

    it("writes the decision event only through its own function", async () => {
        const runId = await pausedForApproval();
        expect(
            await outcome(owner.append(runId, decidedEvent(runId, 5), null)),
        ).toBe(LEASE_LOST);
        await owner.decide(runId, "a", "approved");
        await owner.claim(runId);
        await owner.append(runId, resumedEvent(runId, 6));
        expect(
            await outcome(owner.append(runId, decidedEvent(runId, 7, "rejected"))),
        ).toBe(OUT_OF_SEQUENCE);
    });

    it("decides idempotently, and refuses a different decision", async () => {
        const runId = await pausedForApproval();
        expect(await owner.decide(runId, "a", "approved")).toBe("approved");
        expect(await owner.decide(runId, "a", "approved")).toBe("approved");
        expect(await readEvents(runId)).toHaveLength(5);
        expect(await outcome(owner.decide(runId, "a", "rejected"))).toBe(
            DECISION_CONFLICT,
        );

        // Still so once the run has gone on, and even after it ended.
        await owner.claim(runId);
        await owner.append(runId, resumedEvent(runId, 6));
        expect(await owner.decide(runId, "a", "approved")).toBe("approved");
        expect(await outcome(owner.decide(runId, "a", "rejected"))).toBe(
            DECISION_CONFLICT,
        );
        await owner.append(runId, completedEvent(runId, 7));
        await owner.append(runId, succeeded(runId, 8));
        expect(await owner.decide(runId, "a", "approved")).toBe("approved");
        expect(await readEvents(runId)).toHaveLength(8);
    });

    it("refuses a decision where no approval is waiting", async () => {
        const running = await waitingRun();
        // Waiting, but not paused yet.
        expect(await outcome(owner.decide(running, "a", "approved"))).toBe(
            NO_APPROVAL,
        );
        const paused = await pausedForApproval();
        expect(await outcome(owner.decide(paused, "b", "approved"))).toBe(
            NO_APPROVAL,
        );
        const plain = await startRun();
        await owner.append(plain, started(plain));
        expect(await outcome(owner.decide(plain, "a", "approved"))).toBe(
            NO_APPROVAL,
        );
    });

    it("refuses a malformed decision and another user's run", async () => {
        const runId = await pausedForApproval();
        expect(await outcome(owner.decide(runId, "a", "maybe"))).toBe(
            CHECK_VIOLATION,
        );
        expect(await outcome(owner.decide(runId, "", "approved"))).toBe(
            CHECK_VIOLATION,
        );
        expect(await outcome(other.decide(runId, "a", "approved"))).toBe(NOT_FOUND);
        expect(await outcome(owner.decide(crypto.randomUUID(), "a", "approved"))).toBe(
            NOT_FOUND,
        );
        expect((await readRun(runId)).approval_decision).toBeNull();
    });

    it("answers a claim with no decision as pending, and changes nothing", async () => {
        const runId = await pausedForApproval();
        const before = await readRun(runId);
        expect(await owner.claim(runId)).toMatchObject({
            outcome: "approval_pending",
            token: null,
            run_status: "paused",
        });
        expect(await readRun(runId)).toEqual(before);
    });

    it("repairs a run that waits but was not paused, without raising", async () => {
        const runId = await waitingRun();
        await expireLease(runId);

        const claim = await owner.claim(runId);
        expect(claim).toMatchObject({
            outcome: "approval_pending",
            token: null,
            last_event_seq: 4,
            run_status: "paused",
        });
        const repaired = (await readEvents(runId)).at(-1);
        expect(repaired).toMatchObject({
            seq: 4,
            type: "run.paused",
            node_id: null,
            payload: { reason: "approval" },
        });
        expect(await readRun(runId)).toMatchObject({
            status: "paused",
            pause_reason: "approval",
            waiting_node_id: "a",
            lease_token: null,
            last_seq: 4,
        });
        // The repair is done once; the run can then be decided and resumed.
        expect(await owner.claim(runId)).toMatchObject({
            outcome: "approval_pending",
            last_event_seq: 4,
        });
        expect(await readEvents(runId)).toHaveLength(4);
        expect(await owner.decide(runId, "a", "approved")).toBe("approved");
    });

    it("clears the approval state of a waiting run that is marked interrupted", async () => {
        const runId = await waitingRun();
        await expireLease(runId);
        await db.query(
            `update public.workflow_runs
             set heartbeat_at = clock_timestamp() - interval '1 hour'
             where id = $1`,
            [runId],
        );
        expect(await owner.interrupt(runId)).toBe("failed");
        expect(await readRun(runId)).toMatchObject({
            status: "failed",
            waiting_node_id: null,
            lease_token: null,
            pause_reason: null,
        });
    });

    it("uses at most five approvals in a run", async () => {
        const runId = await startRun();
        await owner.append(runId, started(runId));
        let seq = 2;
        // Each node runs once, so each approval is at its own node.
        const at = (id: string) => ({ nodeId: id });
        for (let approval = 1; approval <= 5; approval++) {
            const id = `ap${approval}`;
            await owner.append(
                runId,
                makeEvent(runId, seq++, "node.started", { input: "x" }, at(id)),
            );
            await owner.append(runId, waitingEvent(runId, seq++, id));
            await owner.append(runId, pausedEvent(runId, seq++));
            await owner.decide(runId, id, "approved");
            seq++;
            await owner.claim(runId);
            await owner.append(runId, resumedEvent(runId, seq++));
            await owner.append(
                runId,
                makeEvent(runId, seq++, "node.completed", { output: "x" }, at(id)),
            );
            expect((await readRun(runId)).wait_count).toBe(approval);
        }
        await owner.append(
            runId,
            makeEvent(runId, seq++, "node.started", { input: "x" }, { nodeId: "ap6" }),
        );
        expect(
            await outcome(owner.append(runId, waitingEvent(runId, seq, "ap6"))),
        ).toBe(BUDGET_EXHAUSTED);
    });

    it("refuses to start a workflow with more than five approvals", async () => {
        const nodes = Array.from({ length: 6 }, (_, i) =>
            engine.node(`ap${i}`, "approval"),
        );
        const workflow = await newWorkflow(engine.definition(nodes, []));
        expect(await outcome(owner.start(workflow))).toBe(LIMIT_EXCEEDED);
    });
});

describe("manual pauses", () => {
    const begin = async () => {
        const runId = await startRun();
        await owner.append(runId, started(runId));
        await owner.append(runId, nodeStarted(runId, 2));
        return runId;
    };

    it("records a request, and pauses when the engine writes the event", async () => {
        const runId = await begin();
        expect(await owner.pause(runId)).toBe("running");
        const requested = (await readRun(runId)).pause_requested_at;
        expect(requested).toEqual(expect.any(Date));
        // Repeated requests keep the first.
        expect(await owner.pause(runId)).toBe("running");
        expect((await readRun(runId)).pause_requested_at).toEqual(requested);

        expect(
            await owner.append(runId, pausedEvent(runId, 3, "manual")),
        ).toBe("paused");
        expect(await readRun(runId)).toMatchObject({
            status: "paused",
            pause_reason: "manual",
            pause_count: 1,
            pause_requested_at: null,
            waiting_node_id: null,
            lease_token: null,
            paused_at: expect.any(Date),
        });
    });

    it("refuses a pause nobody asked for", async () => {
        const runId = await begin();
        expect(
            await outcome(owner.append(runId, pausedEvent(runId, 3, "manual"))),
        ).toBe(OUT_OF_SEQUENCE);
    });

    it("resumes from a manual pause by a claim", async () => {
        const runId = await begin();
        await owner.pause(runId);
        await owner.append(runId, pausedEvent(runId, 3, "manual"));

        // A manual pause needs no decision: the claim continues it.
        expect(await owner.claim(runId)).toMatchObject({
            outcome: "claimed",
            mode: "paused",
            last_event_seq: 3,
        });
        expect(
            await outcome(owner.append(runId, resumedEvent(runId, 4, "interrupted"))),
        ).toBe(OUT_OF_SEQUENCE);
        expect(await owner.append(runId, resumedEvent(runId, 4, "paused"))).toBe(
            "running",
        );
        expect(await readRun(runId)).toMatchObject({
            status: "running",
            pause_reason: null,
            paused_at: null,
        });
    });

    it("answers a request for a run that is paused or has ended with its status", async () => {
        const runId = await begin();
        await owner.pause(runId);
        await owner.append(runId, pausedEvent(runId, 3, "manual"));
        const paused = await readRun(runId);
        expect(await owner.pause(runId)).toBe("paused");
        expect(await readRun(runId)).toEqual(paused);

        const ended = await startRun();
        await owner.append(ended, started(ended));
        await owner.append(ended, succeeded(ended, 2));
        expect(await owner.pause(ended)).toBe("succeeded");
        expect((await readRun(ended)).pause_requested_at).toBeNull();
    });

    it("lets a requested cancellation win over a pause", async () => {
        const runId = await begin();
        await owner.cancel(runId);
        expect(await owner.pause(runId)).toBe("running");
        expect((await readRun(runId)).pause_requested_at).toBeNull();
    });

    it("allows ten pauses and refuses the eleventh request", async () => {
        const runId = await begin();
        let seq = 3;
        for (let pause = 1; pause <= 10; pause++) {
            await owner.pause(runId);
            await owner.append(runId, pausedEvent(runId, seq++, "manual"));
            await owner.claim(runId);
            await owner.append(runId, resumedEvent(runId, seq++, "paused"));
            expect((await readRun(runId)).pause_count).toBe(pause);
        }
        expect(await outcome(owner.pause(runId))).toBe(BUDGET_EXHAUSTED);
        expect((await readRun(runId)).pause_requested_at).toBeNull();
    });

    it("refuses a pause past the budget even if the request was forced", async () => {
        const runId = await begin();
        await db.query(
            `update public.workflow_runs
             set pause_count = 10, pause_requested_at = now() where id = $1`,
            [runId],
        );
        expect(
            await outcome(owner.append(runId, pausedEvent(runId, 3, "manual"))),
        ).toBe(BUDGET_EXHAUSTED);
    });

    it("is limited to the owner", async () => {
        const runId = await begin();
        expect(await outcome(other.pause(runId))).toBe(NOT_FOUND);
        expect(await outcome(owner.pause(crypto.randomUUID()))).toBe(NOT_FOUND);
    });
});

describe("cancelling paused runs and runs nobody executes", () => {
    it("cancels a run paused for an approval at once, with no event", async () => {
        const runId = await pausedForApproval();
        const events = await readEvents(runId);
        expect(await owner.cancel(runId)).toBe("cancelled");
        expect(await readRun(runId)).toMatchObject({
            status: "cancelled",
            error_code: "RUN_CANCELLED",
            completed_at: expect.any(Date),
            cancel_requested_at: expect.any(Date),
            waiting_node_id: null,
            approval_decision: null,
            pause_reason: null,
            paused_at: null,
            lease_token: null,
        });
        expect(await readEvents(runId)).toEqual(events);
        expect(await owner.cancel(runId)).toBe("cancelled");
        expect(await outcome(owner.claim(runId))).toBe(NOT_READY);
        expect(await outcome(owner.decide(runId, "a", "approved"))).toBe(
            NO_APPROVAL,
        );
    });

    it("cancels a manually paused run at once", async () => {
        const runId = await startRun();
        await owner.append(runId, started(runId));
        await owner.pause(runId);
        await owner.append(runId, pausedEvent(runId, 2, "manual"));
        expect(await owner.cancel(runId)).toBe("cancelled");
        expect((await readRun(runId)).pause_count).toBe(1);
    });

    it("cancels a decided approval that was never resumed", async () => {
        const runId = await pausedForApproval();
        await owner.decide(runId, "a", "approved");
        expect(await owner.cancel(runId)).toBe("cancelled");
        expect(await readRun(runId)).toMatchObject({
            approval_decision: null,
            waiting_node_id: null,
        });
    });

    it("only records the request while a live lease holds the run", async () => {
        const runId = await startRun();
        await owner.append(runId, started(runId));
        expect(await owner.cancel(runId)).toBe("running");
        expect(await readRun(runId)).toMatchObject({
            status: "running",
            cancel_requested_at: expect.any(Date),
            lease_token: expect.any(String),
        });
    });

    it("cancels a running run whose lease has expired", async () => {
        const runId = await startRun();
        await owner.append(runId, started(runId));
        await expireLease(runId);
        expect(await owner.cancel(runId)).toBe("cancelled");
        expect(await readRun(runId)).toMatchObject({
            status: "cancelled",
            lease_token: null,
            lease_expires_at: null,
        });
    });

    it("cancels a run that has been created and never claimed", async () => {
        const { run_id } = await owner.start(await newWorkflow());
        expect(await owner.cancel(run_id)).toBe("cancelled");
    });

    it("leaves the tokens of a cancelled run unusable", async () => {
        const runId = await startRun();
        const token = await owner.lease(runId);
        await owner.append(runId, started(runId), token);
        await expireLease(runId);
        await owner.cancel(runId);
        expect(await outcome(owner.append(runId, nodeStarted(runId, 2), token))).toBe(
            NOT_READY,
        );
        expect(await outcome(owner.renew(runId, token))).toBe(NOT_READY);
    });
});

describe("the event limit with pauses, approvals and recoveries", () => {
    it("holds a 200-node run with 5 approvals, 10 pauses and 3 recoveries in 448 events", async () => {
        const runId = await startRun();
        await owner.append(runId, started(runId));
        let seq = 2;
        const at = (id: string) => ({ nodeId: id });
        const approvalNodes = new Set([20, 40, 60, 80, 100].map((i) => `n${i}`));
        const pauseBefore = new Set(
            Array.from({ length: 10 }, (_, i) => `n${10 + i * 15}`),
        );
        const recoverAt = new Set(["n5", "n55", "n155"]);
        let recoveries = 0;

        for (let i = 0; i < 200; i++) {
            const id = `n${i}`;
            if (pauseBefore.has(id)) {
                await owner.pause(runId);
                await owner.append(runId, pausedEvent(runId, seq++, "manual"));
                await owner.claim(runId);
                await owner.append(runId, resumedEvent(runId, seq++, "paused"));
            }
            const start = () =>
                owner.append(
                    runId,
                    makeEvent(runId, seq++, "node.started", { input: "x" }, at(id)),
                );
            await start();
            if (recoverAt.has(id)) {
                await expireLease(runId);
                expect((await owner.claim(runId)).mode).toBe("interrupted");
                await owner.append(
                    runId,
                    resumedEvent(runId, seq++, "interrupted"),
                );
                await start();
                recoveries++;
            }
            if (approvalNodes.has(id)) {
                await owner.append(runId, waitingEvent(runId, seq++, id));
                await owner.append(runId, pausedEvent(runId, seq++));
                await owner.decide(runId, id, "approved");
                seq++;
                await owner.claim(runId);
                await owner.append(runId, resumedEvent(runId, seq++));
            }
            await owner.append(
                runId,
                makeEvent(runId, seq++, "node.completed", { output: "x" }, at(id)),
            );
        }
        expect(recoveries).toBe(3);
        expect(seq).toBe(448);
        expect(await owner.append(runId, succeeded(runId, seq))).toBe("succeeded");
        expect(await readRun(runId)).toMatchObject({
            last_seq: 448,
            wait_count: 5,
            pause_count: 10,
            recovery_count: 3,
            lease_token: null,
        });
        expect(await readEvents(runId)).toHaveLength(448);
    });
});

describe("byte reservations for what a run owes", () => {
    const sizeOf = async (event: unknown) =>
        (
            await db.query<{ n: number }>(
                "select octet_length($1::text::jsonb::text) as n",
                [JSON.stringify(event)],
            )
        ).rows[0].n;
    const MAX = 25165824;
    const APPROVAL_RESERVE = 97440;
    const APPROVAL_COMPLETION_MAX = 96553;

    // The most the run may hold before `event` for it to be accepted: the
    // total after it, the reservation and what it leaves for the others.
    const atBoundary = async (
        runId: string,
        event: unknown,
        leaves: number,
    ) => {
        const size = await sizeOf(event);
        return MAX - size - TERMINAL_RESERVE - leaves;
    };

    it("lets node.waiting in only if the whole approval will still fit", async () => {
        const runId = await startRun();
        await owner.append(runId, started(runId));
        await owner.append(runId, nodeStarted(runId, 2));
        const event = waitingEvent(runId, 3);
        const limit = await atBoundary(
            runId,
            event,
            RESUME_SLACK + APPROVAL_RESERVE,
        );

        await setTotal(runId, limit + 1);
        expect(await outcome(owner.append(runId, event))).toBe(LIMIT_EXCEEDED);
        await setTotal(runId, limit);
        expect(await owner.append(runId, event)).toBe("running");
    });

    it("lets a manual pause in only if the resume will still fit", async () => {
        const runId = await startRun();
        await owner.append(runId, started(runId));
        await owner.pause(runId);
        const event = pausedEvent(runId, 2, "manual");
        const limit = await atBoundary(runId, event, RESUME_SLACK + RESUMED_MAX);

        await setTotal(runId, limit + 1);
        expect(await outcome(owner.append(runId, event))).toBe(LIMIT_EXCEEDED);
        await setTotal(runId, limit);
        expect(await owner.append(runId, event)).toBe("paused");
    });

    it("leaves a copy of node.started for each recovery that is left", async () => {
        const runId = await startRun();
        await owner.append(runId, started(runId));
        const event = nodeStarted(runId, 2, "y".repeat(1000));
        const size = await sizeOf(event);
        const limit = await atBoundary(runId, event, RESUME_SLACK + 3 * size);

        await setTotal(runId, limit + 1);
        expect(await outcome(owner.append(runId, event))).toBe(LIMIT_EXCEEDED);
        await setTotal(runId, limit);
        expect(await owner.append(runId, event)).toBe("running");
    });

    it("leaves less for a run that has used its recoveries", async () => {
        const runId = await startRun();
        await owner.append(runId, started(runId));
        await db.query(
            "update public.workflow_runs set recovery_count = 3 where id = $1",
            [runId],
        );
        const event = nodeStarted(runId, 2);
        const limit = await atBoundary(runId, event, 0);
        await setTotal(runId, limit + 1);
        expect(await outcome(owner.append(runId, event))).toBe(LIMIT_EXCEEDED);
        await setTotal(runId, limit);
        expect(await owner.append(runId, event)).toBe("running");
    });

    it("keeps room for recoveries at every ordinary event", async () => {
        const runId = await startRun();
        await owner.append(runId, started(runId));
        const event = makeEvent(runId, 2, "node.completed", { output: "x" }, { nodeId: "a" });
        const limit = await atBoundary(runId, event, RESUME_SLACK);
        await setTotal(runId, limit + 1);
        expect(await outcome(owner.append(runId, event))).toBe(LIMIT_EXCEEDED);
        await setTotal(runId, limit);
        expect(await owner.append(runId, event)).toBe("running");
    });

    it("refuses an approval that completes with more than was reserved", async () => {
        const runId = await pausedForApproval();
        await owner.decide(runId, "a", "approved");
        await owner.claim(runId);
        await owner.append(runId, resumedEvent(runId, 6));

        const empty = completedEvent(runId, 7, "");
        const room = APPROVAL_COMPLETION_MAX - (await sizeOf(empty));
        const tooBig = completedEvent(runId, 7, "y".repeat(room + 1));
        expect(await sizeOf(tooBig)).toBe(APPROVAL_COMPLETION_MAX + 1);
        expect(await outcome(owner.append(runId, tooBig))).toBe(LIMIT_EXCEEDED);
        const fits = completedEvent(runId, 7, "y".repeat(room));
        expect(await owner.append(runId, fits)).toBe("running");
    });

    it("sizes its reservations from the largest events", async () => {
        const id = "00000000-0000-4000-8000-000000000001";
        const wide = "\u0001".repeat(64);
        const wideText = "\u0001".repeat(16000);
        const nodeId = { nodeId: wide };
        const sizes = {
            resumed: await sizeOf(resumedEvent(id, 448, "interrupted")),
            paused: await sizeOf(pausedEvent(id, 448, "approval")),
            decided: await sizeOf(
                makeEvent(id, 448, "approval.decided", { decision: "approved" }, nodeId),
            ),
            completed: await sizeOf(
                makeEvent(id, 448, "node.completed", { output: wideText }, nodeId),
            ),
        };
        expect(sizes.resumed).toBe(RESUMED_MAX);
        expect(sizes.paused).toBe(159);
        expect(sizes.decided).toBe(565);
        expect(sizes.completed).toBe(APPROVAL_COMPLETION_MAX);
        expect(
            sizes.paused + sizes.decided + sizes.resumed + sizes.completed,
        ).toBe(APPROVAL_RESERVE);
    });

    it("states the reservation constants where they are used", () => {
        const newer = readMigration("20270103000000_workflow_run_pause_resume.sql");
        for (const [name, value] of [
            ["waiting_max", "539"],
            ["paused_max", "159"],
        ]) {
            expect(newer).toContain(`${name} constant integer := ${value};`);
        }
        // request_workflow_run_pause repeats the limits of the store.
        const request = newer.slice(
            newer.indexOf("function public.request_workflow_run_pause"),
            newer.indexOf("function public.decide_workflow_run_approval"),
        );
        for (const name of ["max_bytes", "terminal_reserve", "resumed_max"]) {
            const pattern = new RegExp(`${name} constant integer := (\\d+);`);
            expect(pattern.exec(request)?.[1]).toBeDefined();
            expect(pattern.exec(request)?.[1]).toBe(pattern.exec(newer)?.[1]);
        }
    });

    it("keeps the terminal reservation and the skipped-node size", () => {
        const older = readMigration("20270101000000_workflow_runs.sql");
        const newer = readMigration("20270103000000_workflow_run_pause_resume.sql");
        for (const name of ["terminal_reserve", "skipped_max"]) {
            const pattern = new RegExp(`${name} constant integer := (\\d+);`);
            expect(pattern.exec(newer)?.[1]).toBe(pattern.exec(older)?.[1]);
        }
    });
});

describe("how many runs are active", () => {
    it("counts paused runs against the limit of three", async () => {
        const api = runsApi(OWNER);
        const runs: string[] = [];
        for (let i = 0; i < 3; i++) {
            const { run_id } = await api.start(await newWorkflow());
            runs.push(run_id);
        }
        // Pause one: it is still active, so nothing is freed.
        await api.claim(runs[0]);
        await api.append(runs[0], started(runs[0]));
        await api.pause(runs[0]);
        await api.append(runs[0], pausedEvent(runs[0], 2, "manual"));
        expect(await outcome(api.start(await newWorkflow()))).toBe(TOO_MANY_RUNS);

        // Ending one frees a slot, and resuming does not need one.
        await api.cancel(runs[1]);
        const fourth = await api.start(await newWorkflow());
        expect(fourth.created).toBe(true);
        expect((await api.claim(runs[0])).mode).toBe("paused");
    });

    it("allows one active run per workflow, paused or not", async () => {
        const workflow = await newWorkflow();
        const run = await owner.start(workflow);
        expect(await outcome(owner.start(workflow))).toBe(UNIQUE_VIOLATION);
        await owner.claim(run.run_id);
        await owner.append(run.run_id, started(run.run_id));
        await owner.pause(run.run_id);
        await owner.append(run.run_id, pausedEvent(run.run_id, 2, "manual"));
        expect(await outcome(owner.start(workflow))).toBe(UNIQUE_VIOLATION);
        await owner.cancel(run.run_id);
        expect((await owner.start(workflow)).created).toBe(true);
    });
});

describe("workflows with runs that have not ended", () => {
    const deleteWorkflow = (workflowId: string) =>
        as(OWNER, () =>
            db.query("delete from public.workflows where id = $1", [workflowId]),
        );

    it("cannot be deleted while a run is running or paused", async () => {
        const workflowId = await newWorkflow();
        const { run_id } = await owner.start(workflowId);
        expect(await outcome(deleteWorkflow(workflowId))).toBe(DELETE_BLOCKED);

        await owner.claim(run_id);
        await owner.append(run_id, started(run_id));
        await owner.pause(run_id);
        await owner.append(run_id, pausedEvent(run_id, 2, "manual"));
        expect(await outcome(deleteWorkflow(workflowId))).toBe(DELETE_BLOCKED);

        await owner.cancel(run_id);
        expect(await outcome(deleteWorkflow(workflowId))).toBe("ok");
        expect(await readRun(run_id)).toMatchObject({
            status: "cancelled",
            workflow_id: null,
        });
    });

    it("cannot be deleted by the table owner either", async () => {
        const workflowId = await newWorkflow();
        await owner.start(workflowId);
        expect(
            await outcome(
                db.query("delete from public.workflows where id = $1", [workflowId]),
            ),
        ).toBe(DELETE_BLOCKED);
    });

    it("does not block deleting a user with runs that have not ended", async () => {
        const user = crypto.randomUUID();
        await db.query("insert into auth.users (id) values ($1)", [user]);
        const workflowId = (await insert(user, engine.linear)).rows[0].id;
        const api = runsApi(user);
        const { run_id } = await api.start(workflowId);
        await api.claim(run_id);
        await api.append(run_id, started(run_id));
        await api.pause(run_id);
        await api.append(run_id, pausedEvent(run_id, 2, "manual"));
        await db.query("delete from auth.users where id = $1", [user]);
        expect(await readRun(run_id)).toBeUndefined();
    });
});

describe("permissions on the pause and approval columns", () => {
    const readColumns = (columns: string) =>
        as(OWNER, () =>
            db.query(`select ${columns} from public.workflow_runs limit 1`),
        );

    it.each(["lease_token", "lease_claim_key", "*"])(
        "hides %s from signed-in users",
        async (column) => {
            await startRun();
            expect(await outcome(readColumns(column))).toBe(DENIED);
        },
    );

    it("lets them read the rest of the run", async () => {
        await startRun();
        const columns = [
            "id", "status", "pause_reason", "waiting_node_id",
            "approval_decision", "pause_requested_at", "pause_count",
            "recovery_count", "wait_count", "resume_reason",
            "lease_expires_at", "paused_at", "last_seq", "event_bytes",
        ];
        expect(await outcome(readColumns(columns.join(", ")))).toBe("ok");
    });

    it("never shows a token to the user the run belongs to, through the events", async () => {
        const runId = await pausedForApproval();
        const text = JSON.stringify(await readEvents(runId));
        const token = (await readRun(runId)).lease_token;
        expect(token).toBeNull();
        expect(text).not.toMatch(/lease/);
    });

    it("answers each function for another user as not found, and changes nothing", async () => {
        const runId = await pausedForApproval();
        const before = await readRun(runId);
        const events = await readEvents(runId);
        for (const call of [
            () => other.claim(runId),
            () => other.pause(runId),
            () => other.decide(runId, "a", "approved"),
            () => other.renew(runId, crypto.randomUUID()),
            () => other.cancel(runId),
            () => other.interrupt(runId),
            () => other.append(runId, resumedEvent(runId, 5), crypto.randomUUID()),
        ]) {
            expect(await outcome(call())).toBe(NOT_FOUND);
        }
        expect(await readRun(runId)).toEqual(before);
        expect(await readEvents(runId)).toEqual(events);
    });
});

describe("what an ended run keeps of the active state", () => {
    const endings: [string, () => Promise<string>][] = [
        ["succeeded", async () => {
            const r = await startRun();
            await owner.append(r, started(r));
            await owner.append(r, succeeded(r, 2));
            return r;
        }],
        ["failed", async () => {
            const r = await startRun();
            await owner.append(r, started(r));
            await owner.append(r, failed(r, 2, "NODE_FAILED"));
            return r;
        }],
        ["cancelled while paused", async () => {
            const r = await pausedForApproval();
            await owner.cancel(r);
            return r;
        }],
        ["failed after an approval", async () => {
            const r = await pausedForApproval();
            await owner.decide(r, "a", "rejected");
            await owner.claim(r);
            await owner.append(r, resumedEvent(r, 6));
            await owner.append(
                r,
                makeEvent(
                    r,
                    7,
                    "node.failed",
                    { error: { code: "APPROVAL_REJECTED", message: "Rejected" } },
                    { nodeId: "a" },
                ),
            );
            await owner.append(r, failed(r, 8, "APPROVAL_REJECTED", "Rejected"));
            return r;
        }],
    ];

    it.each(endings)("holds nothing of a run that %s", async (_name, end) => {
        const runId = await end();
        expect(await readRun(runId)).toMatchObject({
            lease_token: null,
            lease_expires_at: null,
            lease_claim_key: null,
            pause_reason: null,
            waiting_node_id: null,
            approval_decision: null,
            pause_requested_at: null,
            resume_reason: null,
            paused_at: null,
        });
    });

    it.each<[string, string]>([
        ["a terminal run with a lease", "lease_token = gen_random_uuid(), lease_expires_at = now()"],
        ["a terminal run waiting at a node", "waiting_node_id = 'a'"],
        ["a terminal run with a pause reason", "pause_reason = 'manual'"],
        ["a terminal run with a decision", "waiting_node_id = 'a', approval_decision = 'approved'"],
    ])("rejects %s", async (_name, set) => {
        const runId = await startRun();
        await owner.append(runId, started(runId));
        await owner.append(runId, succeeded(runId, 2));
        expect(
            await outcome(
                db.query(`update public.workflow_runs set ${set} where id = $1`, [
                    runId,
                ]),
            ),
        ).toBe(CHECK_VIOLATION);
    });

    it.each<[string, string]>([
        ["a paused run with a lease", "status = 'paused', pause_reason = 'manual', paused_at = now(), lease_token = gen_random_uuid(), lease_expires_at = now()"],
        ["a paused run with no reason", "status = 'paused', paused_at = now(), lease_token = null, lease_expires_at = null"],
        ["an approval pause without a node", "status = 'paused', pause_reason = 'approval', paused_at = now(), lease_token = null, lease_expires_at = null"],
        ["a manual pause at a node", "status = 'paused', pause_reason = 'manual', waiting_node_id = 'a', paused_at = now(), lease_token = null, lease_expires_at = null"],
        ["a decision with no node", "approval_decision = 'approved'"],
        ["a token without an expiry", "lease_token = gen_random_uuid(), lease_expires_at = null"],
        ["a claim key without a token", "lease_claim_key = gen_random_uuid(), lease_token = null, lease_expires_at = null"],
        ["a resume reason without a lease", "resume_reason = 'paused', lease_token = null, lease_expires_at = null"],
        ["too many pauses", "pause_count = 11"],
        ["too many recoveries", "recovery_count = 4"],
        ["too many approvals", "wait_count = 6"],
        ["an unknown pause reason", "pause_reason = 'later'"],
        ["an unknown decision", "waiting_node_id = 'a', approval_decision = 'maybe'"],
    ])("rejects %s", async (_name, set) => {
        const runId = await startRun();
        expect(
            await outcome(
                db.query(`update public.workflow_runs set ${set} where id = $1`, [
                    runId,
                ]),
            ),
        ).toBe(CHECK_VIOLATION);
    });
});

describe("reservations that a run's own transitions depend on", () => {
    const MAX = 25165824;
    const WAITING_MAX = 539;
    const PAUSED_MAX = 159;
    const APPROVAL_RESERVE = 97440;
    const sizeOf = async (event: unknown) =>
        (
            await db.query<{ n: number }>(
                "select octet_length($1::text::jsonb::text) as n",
                [JSON.stringify(event)],
            )
        ).rows[0].n;
    const nodeStart = (runId: string, seq: number, nodeId: string) =>
        makeEvent(runId, seq, "node.started", { input: "x" }, { nodeId });

    /** A run of the workflow with an approval node ok, after run.started. */
    const approvingRun = async () => {
        const runId = await startRun(await newWorkflow(engine.approving));
        await owner.append(runId, started(runId));
        return runId;
    };

    /** The most a run may hold before the start of an approval node. */
    const approvalStartLimit = (size: number, recoveriesUsed: number) =>
        MAX -
        size -
        TERMINAL_RESERVE -
        (3 - recoveriesUsed) * RESUMED_MAX -
        (3 - recoveriesUsed) * size -
        WAITING_MAX -
        APPROVAL_RESERVE;

    describe("starting an approval node (M1)", () => {
        it.each([0, 3])(
            "refuses the start that would leave no room to wait, with %i recoveries used",
            async (used) => {
                const runId = await approvingRun();
                await db.query(
                    "update public.workflow_runs set recovery_count = $2 where id = $1",
                    [runId, used],
                );
                const event = nodeStart(runId, 2, "ok");
                const limit = approvalStartLimit(await sizeOf(event), used);

                await setTotal(runId, limit + 1);
                expect(await outcome(owner.append(runId, event))).toBe(
                    LIMIT_EXCEEDED,
                );
                expect((await readRun(runId)).last_seq).toBe(1);
                await setTotal(runId, limit);
                expect(await owner.append(runId, event)).toBe("running");
            },
        );

        it("lets the approval that was let in wait, pause, be decided and complete", async () => {
            const runId = await approvingRun();
            const event = nodeStart(runId, 2, "ok");
            await setTotal(runId, approvalStartLimit(await sizeOf(event), 0));
            await owner.append(runId, event);
            expect(await owner.append(runId, waitingEvent(runId, 3, "ok"))).toBe(
                "running",
            );
            expect(await owner.append(runId, pausedEvent(runId, 4))).toBe("paused");
            expect(await owner.decide(runId, "ok", "approved")).toBe("approved");
            await owner.claim(runId);
            await owner.append(runId, resumedEvent(runId, 6));
            expect(
                await owner.append(
                    runId,
                    makeEvent(
                        runId,
                        7,
                        "node.completed",
                        { output: "x" },
                        { nodeId: "ok" },
                    ),
                ),
            ).toBe("running");
        });

        it("is what makes the wait fit: a start the old rule let in is followed by a refused wait", async () => {
            // The most a node that is not an approval may start at. Before
            // the correction this was also the limit for an approval node,
            // whose wait then could not be written.
            const event = nodeStart(crypto.randomUUID(), 2, "ai");
            const oldLimit =
                approvalStartLimit(await sizeOf(event), 0) +
                WAITING_MAX +
                APPROVAL_RESERVE;

            const plain = await approvingRun();
            await setTotal(plain, oldLimit);
            expect(await owner.append(plain, nodeStart(plain, 2, "ai"))).toBe(
                "running",
            );
            expect(
                await outcome(owner.append(plain, waitingEvent(plain, 3, "ai"))),
            ).toBe(LIMIT_EXCEEDED);

            // The approval node is refused at that total, before it starts.
            const approval = await approvingRun();
            await setTotal(approval, oldLimit);
            expect(
                await outcome(
                    owner.append(approval, nodeStart(approval, 2, "ok")),
                ),
            ).toBe(LIMIT_EXCEEDED);
        });
    });

    describe("recovering a failed run (L1)", () => {
        const failure = (runId: string, seq: number) =>
            makeEvent(
                runId,
                seq,
                "node.failed",
                { error: { code: "X", message: "m" } },
                { nodeId: "a" },
            );
        const skips = WORKFLOW_MAX_NODES - 1;
        const room = (size: number) =>
            size + skips * SKIPPED_MAX + RESUME_SLACK;

        it("records run.resumed after node.failed used the reservation, then ends the run", async () => {
            const runId = await startRun();
            await owner.append(runId, started(runId));
            const size = await sizeOf(failure(runId, 2));
            await setTotal(runId, MAX - size - room(size));
            expect(await owner.append(runId, failure(runId, 2))).toBe("running");
            // The total is now inside the terminal reservation, where no
            // ordinary event is let in.
            expect((await readRun(runId)).event_bytes).toBeGreaterThan(
                MAX - TERMINAL_RESERVE,
            );

            for (let recovery = 1; recovery <= 3; recovery += 1) {
                await expireLease(runId);
                expect((await owner.claim(runId)).mode).toBe("interrupted");
                expect(
                    await owner.append(
                        runId,
                        resumedEvent(runId, 2 + recovery, "interrupted"),
                    ),
                ).toBe("running");
            }
            // An event that is not part of the failure gets no such room.
            expect(
                await outcome(owner.append(runId, nodeStart(runId, 6, "b"))),
            ).toBe(LIMIT_EXCEEDED);

            for (let i = 0; i < skips; i += 1) {
                await owner.append(
                    runId,
                    makeEvent(
                        runId,
                        6 + i,
                        "node.skipped",
                        { reason: "run_failed" },
                        { nodeId: "\u0001".repeat(WORKFLOW_ID_MAX_LENGTH) },
                    ),
                );
            }
            const end = makeEvent(runId, 6 + skips, "run.failed", {
                nodeId: "a",
                error: { code: "X", message: "m" },
            });
            expect(await owner.append(runId, end)).toBe("failed");
            expect((await readRun(runId)).event_bytes).toBeLessThanOrEqual(MAX);
        });

        it("gives run.resumed no such room in a run that has not failed", async () => {
            const runId = await startRun();
            await owner.append(runId, started(runId));
            await setTotal(runId, MAX - TERMINAL_RESERVE - 1);
            await expireLease(runId);
            await owner.claim(runId);
            expect(
                await outcome(
                    owner.append(runId, resumedEvent(runId, 2, "interrupted")),
                ),
            ).toBe(LIMIT_EXCEEDED);
        });

        it("refuses a node.failed that would leave too little for the recoveries", async () => {
            const runId = await startRun();
            await owner.append(runId, started(runId));
            const size = await sizeOf(failure(runId, 2));
            await setTotal(runId, MAX - size - room(size) + 1);
            expect(await outcome(owner.append(runId, failure(runId, 2)))).toBe(
                LIMIT_EXCEEDED,
            );
        });
    });

    describe("requesting a manual pause (L2)", () => {
        const begin = async () => {
            const runId = await startRun();
            await owner.append(runId, started(runId));
            await owner.append(runId, nodeStarted(runId, 2));
            return runId;
        };
        // The most the run may hold for a request: the pause, the resume and
        // the reservations that every event leaves.
        const roomLimit =
            MAX - PAUSED_MAX - RESUMED_MAX - TERMINAL_RESERVE - RESUME_SLACK;

        it("refuses a request with no room for the pause, and sets no flag", async () => {
            const runId = await begin();
            await setTotal(runId, roomLimit + 1);
            expect(await outcome(owner.pause(runId))).toBe(LIMIT_EXCEEDED);
            expect(await readRun(runId)).toMatchObject({
                status: "running",
                pause_requested_at: null,
                pause_count: 0,
                event_bytes: roomLimit + 1,
            });
        });

        it("accepts a request with just enough room, and then the pause and resume fit", async () => {
            const runId = await begin();
            await setTotal(runId, roomLimit);
            expect(await owner.pause(runId)).toBe("running");
            expect((await readRun(runId)).pause_requested_at).toEqual(
                expect.any(Date),
            );
            expect(
                await owner.append(runId, pausedEvent(runId, 3, "manual")),
            ).toBe("paused");
            await owner.claim(runId);
            expect(
                await owner.append(runId, resumedEvent(runId, 4, "paused")),
            ).toBe("running");
        });

        it("keeps that room free while the request waits for the engine", async () => {
            const done = completedEvent(crypto.randomUUID(), 3);
            expect(await sizeOf(done)).toBeLessThan(PAUSED_MAX + RESUMED_MAX);

            // Without a request the same event fits at this total.
            const free = await begin();
            await setTotal(free, roomLimit);
            expect(await owner.append(free, completedEvent(free, 3))).toBe(
                "running",
            );

            // With one, it may not use what the pause and resume need.
            const runId = await begin();
            await setTotal(runId, roomLimit);
            await owner.pause(runId);
            expect(
                await outcome(owner.append(runId, completedEvent(runId, 3))),
            ).toBe(LIMIT_EXCEEDED);
        });

        it("still accepts an ordinary request", async () => {
            const runId = await begin();
            expect(await owner.pause(runId)).toBe("running");
            expect((await readRun(runId)).pause_requested_at).toEqual(
                expect.any(Date),
            );
        });
    });
});
