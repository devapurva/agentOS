/**
 * Executes the workflows migration in PGlite, an in-memory PostgreSQL, and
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

const migrations = [
    // Provides public.set_updated_at(), which the workflows table relies on.
    "20261222000000_database_foundation.sql",
    "20261230000000_workflows.sql",
];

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
function repositoryClient(userId: string) {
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
                const { rows } = await as(userId, () => db.query(sql, params));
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
        const createdAt = await updatedAt(id);

        const draft = workflowDefinitionSchema.parse(def(ab));
        const save = (revision: number) =>
            updateWorkflow(client, { id, revision, definition: draft });

        expect(await save(1)).toEqual({ status: "updated", revision: 2 });
        expect(await updatedAt(id)).not.toBe(createdAt);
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
        const [foundation, workflows] = migrations.map(readMigration);
        await permissive.exec(SUPABASE_STAND_INS);
        await permissive.exec(foundation);
        await permissive.exec(PERMISSIVE_MIGRATOR);
        await permissive.exec("set role migrator");
        // Controls show what the defaults do without a REVOKE.
        await permissive.exec("create table public.control ()");
        await permissive.exec(
            "create function public.control() returns int language sql return 1",
        );
        await permissive.exec(workflows);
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
        const insertFor = (owner: string) =>
            query<{ id: string }>(
                "insert into public.workflows (user_id, name) values ($1, 'W') returning id",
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
            const updated = await query<{ revision: number; touched: boolean }>(
                `update public.workflows
                 set definition = $2::text::jsonb, revision = revision + 1
                 where id = $1
                 returning revision, updated_at > created_at as touched`,
                [id, JSON.stringify(def(ab, [edge("1", "a", "b")]))],
            );
            expect(updated.rows).toEqual([{ revision: 2, touched: true }]);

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
