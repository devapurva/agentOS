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
    await db.exec("delete from public.workflow_runs where status = 'running'");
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
    return {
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
        append: (runId: string, event: unknown) =>
            status(
                "public.append_workflow_run_event($1, $2::text::jsonb)",
                [runId, JSON.stringify(event)],
            ),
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

const startRun = async (workflowId?: string) =>
    (await owner.start(workflowId ?? (await newWorkflow()))).run_id;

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

    it("keeps a run and its events when the workflow is deleted", async () => {
        const workflowId = await newWorkflow();
        const runId = await startRun(workflowId);
        await owner.append(runId, started(runId));
        const before = await readRun(runId);

        const deleted = await as(OWNER, () =>
            db.query("delete from public.workflows where id = $1", [workflowId]),
        );
        expect(deleted.affectedRows).toBe(1);

        expect(await readRun(runId)).toEqual({ ...before, workflow_id: null });
        // The run can still finish.
        expect(await owner.append(runId, succeeded(runId, 2))).toBe("succeeded");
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
        ["too many events", "last_seq = 403"],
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

    it("are limited to 402 per run, which a 200-node workflow needs", async () => {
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
            "update public.workflow_runs set last_seq = 402 where id = $1",
            [extra],
        );
        expect(await outcome(owner.append(extra, nodeStarted(extra, 403)))).toBe(
            LIMIT_EXCEEDED,
        );
        expect(
            await outcome(
                db.query(
                    `insert into public.workflow_run_events
                     values ($1, $2, 403, 'run.started', null, '{}', now())`,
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
            const large = nodeStarted(
                "00000000-0000-4000-8000-000000000000",
                2,
                "é".repeat(1024 * 1024),
            );
            const bytes = await eventBytes(large);
            // Bytes, not characters.
            expect(bytes).toBeGreaterThan(2 * 1024 * 1024);

            const refused = await runWith(unusable - bytes + 1);
            expect(
                await outcome(
                    owner.append(refused, { ...large, runId: refused }),
                ),
            ).toBe(LIMIT_EXCEEDED);
            expect(await readEvents(refused)).toHaveLength(1);

            const fits = await runWith(unusable - bytes);
            expect(
                await owner.append(fits, { ...large, runId: fits }),
            ).toBe("running");
            expect((await readRun(fits)).event_bytes).toBe(unusable);
            // The largest success still fits after it.
            const last = maximumSucceeded(fits, 3);
            expect(await owner.append(fits, last)).toBe("succeeded");
            expect((await readRun(fits)).event_bytes).toBe(
                unusable + (await eventBytes(last)),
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
            // What node.failed leaves room for: itself again, and the skips.
            const room = size + skips * SKIPPED_MAX;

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
        const sqlNull = as(OWNER, () =>
            db.query("select public.append_workflow_run_event($1, null)", [
                runId,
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
             set heartbeat_at = clock_timestamp() - $2::interval where id = $1`,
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
        ]) {
            expect(await outcome(call())).toBe(DENIED);
        }
        // The authenticated role without a user, as from a malformed token.
        await db.query("select set_config('request.jwt.claim.sub', '', false)");
        await db.exec("set role authenticated");
        try {
            for (const sql of [
                `public.start_workflow_run('${runId}', 1, '', '${runId}')`,
                `public.append_workflow_run_event('${runId}', '{}')`,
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
                authenticated: ["SELECT"],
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
        "mark_workflow_run_interrupted",
        "request_workflow_run_cancel",
        "start_workflow_run",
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
            {
                name: "workflow_run_event_is_valid",
                definer: false,
                config: ['search_path=""'],
            },
        ]);
        for (const { name, signature } of rows) {
            expect(await executors(database, signature)).toEqual(
                RUN_FUNCTIONS.includes(name) ? ["authenticated"] : [],
            );
        }
    });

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
        await as(
            OWNER,
            () => permissive.query("delete from public.workflows"),
            permissive,
        );
        expect(await api.append(runId, failed(runId, 2, "RUN_CANCELLED"))).toBe(
            "cancelled",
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
        const count = source.indexOf("pg_catalog.count(*)");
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
        const concurrency = source.indexOf("running.status = 'running'");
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
