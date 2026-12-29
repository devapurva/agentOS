/**
 * Executes the workflow migrations in PGlite, an in-memory PostgreSQL, and
 * checks what the database itself accepts. Supabase's auth schema, roles and
 * default privileges are minimal stand-ins, and requests made through the
 * Data API are imitated with SET ROLE.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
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
