/**
 * Runs the workflow run repository and the executor against the real
 * migrations in PGlite, an in-memory PostgreSQL. workflows-database.test.ts
 * checks the SQL itself; this file checks that what the TypeScript layers send
 * and expect is what the SQL accepts and returns.
 *
 * The Supabase client is imitated by a small adapter that runs each call in
 * its own transaction as a given role, and returns rows the way PostgREST
 * does: as JSON, so that timestamps are text and a table function is a list.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import type { WorkflowEvent } from "@/features/workflows/engine/events";
import { replayEvents } from "@/features/workflows/engine/replay";
import * as engine from "@/features/workflows/engine/test-helpers";
import { runSimulatedTool } from "@/features/workflows/engine/tools";
import {
    NodeExecutionError,
    type HandlerResult,
    type NodeHandlers,
} from "@/features/workflows/engine/types";
import type { WorkflowsSupabaseClient } from "@/features/workflows/workflows-repository";
import {
    startWorkflowExecution,
    type StartWorkflowExecutionResult,
} from "@/features/workflows/workflows-run-executor";
import {
    WorkflowRunRepositoryError,
    appendWorkflowRunEvent,
    getWorkflowRun,
    getWorkflowRunCancelState,
    getWorkflowRunSnapshot,
    listWorkflowRunEvents,
    markWorkflowRunInterrupted,
    requestWorkflowRunCancel,
    startWorkflowRun,
} from "@/features/workflows/workflows-runs-repository";

const migrations = [
    "20261222000000_database_foundation.sql",
    "20261229000000_activity_events.sql",
    "20261230000000_workflows.sql",
    "20261231000000_workflow_node_config.sql",
    "20270101000000_workflow_runs.sql",
];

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
const INACTIVE_AGENT = "c2222222-2222-4222-8222-222222222222";

const db = new PGlite();

beforeAll(async () => {
    await db.exec(SUPABASE_STAND_INS);
    for (const file of migrations) {
        await db.exec(
            readFileSync(
                path.resolve(
                    import.meta.dirname,
                    "../../../supabase/migrations",
                    file,
                ),
                "utf8",
            ),
        );
    }
    await db.query("insert into auth.users (id) values ($1), ($2)", [
        OWNER,
        OTHER,
    ]);
    for (const [id, status] of [
        [engine.AGENT_ID, "Active"],
        [INACTIVE_AGENT, "Inactive"],
    ]) {
        await db.query(
            `insert into public.agents
                 (id, user_id, name, icon_id, status, provider, model)
             values ($1, $2, 'Agent', 'bot', $3, 'Google', 'Gemini')`,
            [id, OWNER, status],
        );
    }
}, 60_000);

afterAll(() => db.close());

type Transaction = Parameters<Parameters<PGlite["transaction"]>[0]>[0];

/** What PostgREST answers with: data or an error carrying the SQLSTATE. */
async function respond(
    user: string | null,
    role: "authenticated" | "anon",
    run: (tx: Transaction) => Promise<unknown>,
) {
    try {
        const data = await db.transaction(async (tx) => {
            // Local to this transaction, so that overlapping calls by
            // different users cannot see each other's identity.
            await tx.query(
                "select set_config('request.jwt.claim.sub', $1, true)",
                [user ?? ""],
            );
            await tx.exec(`set local role ${role}`);
            return run(tx);
        });
        return { data, error: null };
    } catch (error) {
        const { code, message } = error as { code?: string; message: string };
        return { data: null, error: { code, message } };
    }
}

/**
 * A Supabase client for one caller. A null user is a caller whose token is
 * valid for the database role but names nobody, as auth.uid() sees it.
 */
function clientFor(
    user: string | null,
    role: "authenticated" | "anon" = "authenticated",
) {
    const from = (table: string) => {
        let columns = "*";
        const where: string[] = [];
        const params: unknown[] = [];
        let order = "";
        let limit = "";
        let single = false;
        const bind = (value: unknown) => `$${params.push(value)}`;

        const run = () =>
            respond(user, role, async (tx) => {
                const sql = `select to_jsonb(t) as row from (
                    select ${columns} from public.${table}
                    ${where.length ? `where ${where.join(" and ")}` : ""}
                    ${order} ${limit}) t`;
                const { rows } = await tx.query<{ row: unknown }>(sql, params);
                return single ? (rows[0]?.row ?? null) : rows.map((r) => r.row);
            });

        const query = {
            select: (list: string) => ((columns = list), query),
            eq: (column: string, value: unknown) => (
                where.push(`${column} = ${bind(value)}`), query
            ),
            gt: (column: string, value: unknown) => (
                where.push(`${column} > ${bind(value)}`), query
            ),
            in: (column: string, values: unknown[]) => (
                where.push(`${column}::text = any(${bind(values)}::text[])`),
                query
            ),
            order: (column: string, { ascending }: { ascending: boolean }) => (
                (order = `order by ${column} ${ascending ? "asc" : "desc"}`),
                query
            ),
            limit: (count: number) => ((limit = `limit ${count}`), query),
            maybeSingle: () => ((single = true), query),
            overrideTypes: run,
        };
        return query;
    };

    const rpc = (name: string, args: Record<string, unknown>) =>
        respond(user, role, async (tx) => {
            const entries = Object.entries(args);
            const call = entries
                .map(([key, value], index) => {
                    const json = typeof value === "object" && value !== null;
                    return `${key} => $${index + 1}${json ? "::text::jsonb" : ""}`;
                })
                .join(", ");
            const params = entries.map(([, value]) =>
                typeof value === "object" && value !== null
                    ? JSON.stringify(value)
                    : value,
            );
            // A function that returns a table comes back as a list of rows.
            const sql =
                name === "start_workflow_run"
                    ? `select coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) as data
                       from public.${name}(${call}) t`
                    : `select to_jsonb(public.${name}(${call})) as data`;
            return (await tx.query<{ data: unknown }>(sql, params)).rows[0].data;
        });

    return {
        auth: {
            getUser: async () => ({
                data: { user: user ? { id: user } : null },
                error: null,
            }),
        },
        from,
        rpc,
    } as unknown as WorkflowsSupabaseClient;
}

/** A client whose append of one event fails, before or after it is stored. */
function failingAppend(
    inner: WorkflowsSupabaseClient,
    seq: number,
    afterCommit: boolean,
) {
    const lost = {
        data: null,
        error: { code: "08006", message: "connection lost: secret detail" },
    };
    return new Proxy(inner, {
        get(target, property) {
            if (property !== "rpc") return Reflect.get(target, property);
            return async (name: string, args: Record<string, unknown>) => {
                const event = args.p_event as WorkflowEvent | undefined;
                if (name !== "append_workflow_run_event" || event?.seq !== seq) {
                    return target.rpc(name, args);
                }
                if (afterCommit) await target.rpc(name, args);
                return lost;
            };
        },
    });
}

const owner = clientFor(OWNER);
const other = clientFor(OTHER);

const kindOf = (promise: Promise<unknown>) =>
    promise.then(
        () => "resolved",
        (error: unknown) =>
            error instanceof WorkflowRunRepositoryError ? error.kind : "other",
    );

const newKey = () => crypto.randomUUID();

async function newWorkflow(definition: unknown = engine.linear, user = OWNER) {
    const { rows } = await db.query<{ id: string }>(
        `insert into public.workflows (user_id, name, definition)
         values ($1, 'Triage', $2::text::jsonb) returning id`,
        [user, JSON.stringify(definition)],
    );
    return rows[0].id;
}

const edit = (workflowId: string, definition: unknown) =>
    db.query(
        `update public.workflows
         set definition = $2::text::jsonb, revision = revision + 1
         where id = $1`,
        [workflowId, JSON.stringify(definition)],
    );

const readRun = async (runId: string) =>
    (
        await db.query<Record<string, unknown>>(
            "select * from public.workflow_runs where id = $1",
            [runId],
        )
    ).rows[0];

const countEvents = async (runId: string) =>
    (
        await db.query<{ n: number }>(
            "select count(*)::int as n from public.workflow_run_events where run_id = $1",
            [runId],
        )
    ).rows[0].n;

const silentFor = (runId: string, interval: string) =>
    db.query(
        `update public.workflow_runs
         set heartbeat_at = clock_timestamp() - $2::interval where id = $1`,
        [runId, interval],
    );

const begin = async (workflowId?: string) =>
    (
        await startWorkflowRun(owner, {
            workflowId: workflowId ?? (await newWorkflow()),
            expectedRevision: 1,
            input: "hi",
            idempotencyKey: newKey(),
        })
    ).runId;

beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("the repository starts runs through the real function", () => {
    it("returns a created run, then the original for a repeated key", async () => {
        const workflowId = await newWorkflow();
        const params = {
            workflowId,
            expectedRevision: 1,
            input: "hello",
            idempotencyKey: newKey(),
        };
        const first = await startWorkflowRun(owner, params);
        expect(first).toEqual({
            runId: expect.stringMatching(/^[0-9a-f-]{36}$/),
            status: "running",
            created: true,
        });

        // Whatever the other arguments are.
        const again = await startWorkflowRun(owner, {
            ...params,
            input: "different",
            expectedRevision: 9,
        });
        expect(again).toEqual({ ...first, created: false });
        expect(await readRun(first.runId)).toMatchObject({ input: "hello" });
    });

    it("keeps the snapshot when the workflow is edited, and when it is deleted", async () => {
        const workflowId = await newWorkflow();
        const key = newKey();
        const params = { workflowId, expectedRevision: 1, input: "x", idempotencyKey: key };
        const { runId } = await startWorkflowRun(owner, params);

        const changed = engine.definition(
            [engine.node("only", "input"), engine.node("end", "output")],
            [engine.edge("only", "end")],
        );
        await edit(workflowId, changed);
        const snapshot = await getWorkflowRunSnapshot(owner, OWNER, runId);
        expect(snapshot).toMatchObject({
            id: runId,
            workflowId,
            workflowRevision: 1,
            input: "x",
            status: "running",
            lastSeq: 0,
        });
        expect(snapshot?.definition).toEqual(JSON.parse(JSON.stringify(engine.linear)));
        // The repeat still finds it, and a new key sees the new revision.
        expect(await startWorkflowRun(owner, params)).toMatchObject({
            runId,
            created: false,
        });
        expect(
            await kindOf(startWorkflowRun(owner, { ...params, idempotencyKey: newKey() })),
        ).toBe("stale_revision");

        await db.query("delete from public.workflows where id = $1", [workflowId]);
        expect(await getWorkflowRunSnapshot(owner, OWNER, runId)).toMatchObject({
            workflowId: null,
            definition: JSON.parse(JSON.stringify(engine.linear)),
        });
        expect(await getWorkflowRun(owner, OWNER, runId)).toMatchObject({
            workflowId: null,
            workflowName: "Triage",
        });
        expect(await startWorkflowRun(owner, params)).toMatchObject({
            runId,
            created: false,
        });
        expect(
            await kindOf(startWorkflowRun(owner, { ...params, idempotencyKey: newKey() })),
        ).toBe("not_found");
    });

    it("lets only one of two simultaneous starts for a workflow create a run", async () => {
        const workflowId = await newWorkflow();
        const start = () =>
            startWorkflowRun(owner, {
                workflowId,
                expectedRevision: 1,
                input: "x",
                idempotencyKey: newKey(),
            });
        const results = await Promise.allSettled([start(), start()]);
        const [done, refused] = [
            results.filter((r) => r.status === "fulfilled"),
            results.filter((r) => r.status === "rejected"),
        ];
        expect(done).toHaveLength(1);
        expect(refused).toHaveLength(1);
        expect((refused[0] as PromiseRejectedResult).reason).toMatchObject({
            kind: "already_running",
        });
        const { rows } = await db.query(
            "select 1 from public.workflow_runs where workflow_id = $1",
            [workflowId],
        );
        expect(rows).toHaveLength(1);
    });

    it("gives simultaneous starts with one key a single created run", async () => {
        const workflowId = await newWorkflow();
        const params = {
            workflowId,
            expectedRevision: 1,
            input: "x",
            idempotencyKey: newKey(),
        };
        const results = await Promise.all([
            startWorkflowRun(owner, params),
            startWorkflowRun(owner, params),
            startWorkflowRun(owner, params),
        ]);
        expect(results.filter((r) => r.created)).toHaveLength(1);
        expect(new Set(results.map((r) => r.runId)).size).toBe(1);
    });

    it("refuses another user's workflow, a missing session and a missing role", async () => {
        const workflowId = await newWorkflow();
        const params = { workflowId, expectedRevision: 1, input: "x" };
        expect(
            await kindOf(startWorkflowRun(other, { ...params, idempotencyKey: newKey() })),
        ).toBe("not_found");
        expect(
            await kindOf(
                startWorkflowRun(clientFor(null), { ...params, idempotencyKey: newKey() }),
            ),
        ).toBe("unauthenticated");
        // Signed out entirely: the role may not call the function at all.
        expect(
            await kindOf(
                startWorkflowRun(clientFor(null, "anon"), { ...params, idempotencyKey: newKey() }),
            ),
        ).toBe("query_failed");
        const { rows } = await db.query(
            "select 1 from public.workflow_runs where workflow_id = $1",
            [workflowId],
        );
        expect(rows).toHaveLength(0);
    });

    it("does not let one user's key return another user's run", async () => {
        const key = newKey();
        const { runId } = await startWorkflowRun(owner, {
            workflowId: await newWorkflow(),
            expectedRevision: 1,
            input: "x",
            idempotencyKey: key,
        });
        const theirs = await startWorkflowRun(other, {
            workflowId: await newWorkflow(engine.linear, OTHER),
            expectedRevision: 1,
            input: "y",
            idempotencyKey: key,
        });
        expect(theirs.created).toBe(true);
        expect(theirs.runId).not.toBe(runId);
    });
});

describe("the repository stores engine events through the real function", () => {
    /** Runs the engine with every event stored, as the executor does. */
    async function execute(options: Parameters<typeof engine.run>[0] = {}) {
        const runId = await begin();
        const statuses: string[] = [];
        const events: WorkflowEvent[] = [];
        const { result } = await engine.run({
            ...options,
            runId,
            onEvent: async (event) => {
                events.push(event);
                statuses.push(await appendWorkflowRunEvent(owner, runId, event));
            },
        });
        return { runId, result, events, statuses };
    }

    it("returns the status after each event, and ends the run with the last", async () => {
        const { runId, events, statuses } = await execute();
        expect(statuses).toEqual([
            ...Array<string>(events.length - 1).fill("running"),
            "succeeded",
        ]);
        expect(await getWorkflowRun(owner, OWNER, runId)).toMatchObject({
            status: "succeeded",
            outputs: [{ nodeId: "out", output: "AI(HI)" }],
            errorCode: null,
            lastSeq: events.length,
            completedAt: expect.stringMatching(/Z$/),
        });
    });

    it("reads back exactly the events the engine emitted, in order", async () => {
        const { runId, events } = await execute({ definition: engine.branching, input: "urgent" });
        const stored = await listWorkflowRunEvents(owner, OWNER, runId);
        expect(stored).toEqual(events);
        expect(replayEvents(stored).status).toBe("succeeded");
    });

    it("reads only the events after a sequence number", async () => {
        const { runId, events } = await execute();
        const tail = await listWorkflowRunEvents(owner, OWNER, runId, { afterSeq: 6 });
        expect(tail).toEqual(events.slice(6));
        expect(
            await listWorkflowRunEvents(owner, OWNER, runId, { afterSeq: events.length }),
        ).toEqual([]);
    });

    it("keeps unusual text and token usage intact", async () => {
        const { runId, events } = await execute({
            input: '😀 "quoted" \\ \n\u2028\u0001',
            now: () => new Date("2026-02-28T23:59:59.007Z"),
            handlers: {
                ...engine.fakeHandlers(),
                agent: async ({ input }) => ({
                    output: input,
                    usage: { inputTokens: 1, outputTokens: null, totalTokens: 0 },
                }),
            },
        });
        expect(await listWorkflowRunEvents(owner, OWNER, runId)).toEqual(events);
    });

    it("ends a failed run as failed, with the error stored", async () => {
        const { runId, statuses } = await execute({
            handlers: {
                ...engine.fakeHandlers(),
                agent: async () => {
                    throw new NodeExecutionError("PROVIDER_DOWN", "Try later.");
                },
            },
        });
        expect(statuses.at(-1)).toBe("failed");
        expect(await getWorkflowRun(owner, OWNER, runId)).toMatchObject({
            status: "failed",
            outputs: null,
            errorCode: "PROVIDER_DOWN",
            errorMessage: "Try later.",
        });
    });

    it("maps the refusals of the function to their kinds", async () => {
        const runId = await begin();
        const started: WorkflowEvent = {
            runId,
            seq: 1,
            timestamp: "2026-01-01T00:00:00.000Z",
            type: "run.started",
            payload: { input: "hi", nodeIds: ["a"] },
        };
        const next = (seq: number): WorkflowEvent => ({
            runId,
            seq,
            timestamp: "2026-01-01T00:00:00.000Z",
            type: "node.started",
            nodeId: "a",
            payload: { input: "hi" },
        });

        // Out of sequence, before anything is stored.
        expect(await kindOf(appendWorkflowRunEvent(owner, runId, next(2)))).toBe(
            "out_of_sequence",
        );
        expect(await kindOf(appendWorkflowRunEvent(owner, runId, started))).toBe("resolved");
        expect(await kindOf(appendWorkflowRunEvent(owner, runId, started))).toBe(
            "out_of_sequence",
        );
        // Malformed, as the schema would also say.
        expect(
            await kindOf(
                appendWorkflowRunEvent(owner, runId, {
                    ...next(2),
                    payload: { input: 1 },
                } as unknown as WorkflowEvent),
            ),
        ).toBe("invalid_event");
        expect(
            await kindOf(
                appendWorkflowRunEvent(owner, runId, { ...next(2), runId: newKey() }),
            ),
        ).toBe("invalid_event");
        // Somebody else's run looks like no run.
        expect(await kindOf(appendWorkflowRunEvent(other, runId, next(2)))).toBe(
            "not_found",
        );
        expect(await countEvents(runId)).toBe(1);

        await appendWorkflowRunEvent(owner, runId, {
            runId,
            seq: 2,
            timestamp: "2026-01-01T00:00:00.000Z",
            type: "run.failed",
            payload: { nodeId: "a", error: { code: "X", message: "m" } },
        });
        expect(await kindOf(appendWorkflowRunEvent(owner, runId, next(3)))).toBe(
            "run_ended",
        );
    });

    it("refuses an event that leaves too little room, and keeps the run's progress", async () => {
        const runId = await begin();
        await appendWorkflowRunEvent(owner, runId, {
            runId,
            seq: 1,
            timestamp: "2026-01-01T00:00:00.000Z",
            type: "run.started",
            payload: { input: "hi", nodeIds: ["a"] },
        });
        expect(
            await kindOf(
                appendWorkflowRunEvent(owner, runId, {
                    runId,
                    seq: 2,
                    timestamp: "2026-01-01T00:00:00.000Z",
                    type: "node.started",
                    nodeId: "a",
                    payload: { input: "x".repeat(6_000_000) },
                }),
            ),
        ).toBe("limit_exceeded");
        expect(await getWorkflowRun(owner, OWNER, runId)).toMatchObject({
            status: "running",
            lastSeq: 1,
        });
        expect(await countEvents(runId)).toBe(1);
    });
});

describe("the repository requests cancellation and recovery through the real functions", () => {
    it("records the first request and exposes it to the watcher's read", async () => {
        const runId = await begin();
        expect(await getWorkflowRunCancelState(owner, OWNER, runId)).toEqual({
            status: "running",
            cancelRequestedAt: null,
        });

        expect(await requestWorkflowRunCancel(owner, runId)).toBe("running");
        const first = await getWorkflowRunCancelState(owner, OWNER, runId);
        expect(first).toEqual({
            status: "running",
            cancelRequestedAt: expect.stringMatching(/^\d{4}-.*\.\d{3}Z$/),
        });
        // A repeat keeps the time of the first.
        expect(await requestWorkflowRunCancel(owner, runId)).toBe("running");
        expect(await getWorkflowRunCancelState(owner, OWNER, runId)).toEqual(first);
    });

    it("maps a requested cancellation to cancelled, and an unrequested one to failed", async () => {
        const append = (runId: string, code: string) =>
            appendWorkflowRunEvent(owner, runId, {
                runId,
                seq: 2,
                timestamp: "2026-01-01T00:00:00.000Z",
                type: "run.failed",
                payload: { nodeId: "a", error: { code, message: "m" } },
            });
        const startedRun = async () => {
            const runId = await begin();
            await appendWorkflowRunEvent(owner, runId, {
                runId,
                seq: 1,
                timestamp: "2026-01-01T00:00:00.000Z",
                type: "run.started",
                payload: { input: "hi", nodeIds: ["a"] },
            });
            return runId;
        };

        const requested = await startedRun();
        await requestWorkflowRunCancel(owner, requested);
        expect(await append(requested, "RUN_CANCELLED")).toBe("cancelled");

        const unrequested = await startedRun();
        expect(await append(unrequested, "RUN_CANCELLED")).toBe("failed");

        const timedOut = await startedRun();
        await requestWorkflowRunCancel(owner, timedOut);
        expect(await append(timedOut, "RUN_TIMEOUT")).toBe("failed");
    });

    it("leaves an ended run alone, and hides it from others", async () => {
        const runId = await begin();
        await db.query(
            `update public.workflow_runs set status = 'failed', completed_at = now(),
             error_code = 'X', error_message = 'm' where id = $1`,
            [runId],
        );
        expect(await requestWorkflowRunCancel(owner, runId)).toBe("failed");
        expect(await getWorkflowRunCancelState(owner, OWNER, runId)).toEqual({
            status: "failed",
            cancelRequestedAt: null,
        });
        expect(await kindOf(requestWorkflowRunCancel(other, runId))).toBe("not_found");
        expect(await kindOf(markWorkflowRunInterrupted(other, runId))).toBe("not_found");
    });

    it("marks a run interrupted only after 15 silent minutes", async () => {
        const runId = await begin();
        expect(await markWorkflowRunInterrupted(owner, runId)).toBe("running");
        await silentFor(runId, "14 minutes 50 seconds");
        expect(await markWorkflowRunInterrupted(owner, runId)).toBe("running");

        await silentFor(runId, "15 minutes 1 second");
        expect(await markWorkflowRunInterrupted(owner, runId)).toBe("failed");
        expect(await getWorkflowRun(owner, OWNER, runId)).toMatchObject({
            status: "failed",
            errorCode: "RUN_INTERRUPTED",
        });
        // A late event from the process that was only slow is refused.
        expect(
            await kindOf(
                appendWorkflowRunEvent(owner, runId, {
                    runId,
                    seq: 1,
                    timestamp: "2026-01-01T00:00:00.000Z",
                    type: "run.started",
                    payload: { input: "hi", nodeIds: ["a"] },
                }),
            ),
        ).toBe("run_ended");
    });
});

describe("reads are limited to the owner by both the filter and RLS", () => {
    it("returns nothing for another user, whichever side is wrong", async () => {
        const runId = await begin();
        await appendWorkflowRunEvent(owner, runId, {
            runId,
            seq: 1,
            timestamp: "2026-01-01T00:00:00.000Z",
            type: "run.started",
            payload: { input: "hi", nodeIds: ["a"] },
        });
        // The right user ID on someone else's session: RLS alone.
        expect(await getWorkflowRun(other, OWNER, runId)).toBeNull();
        expect(await getWorkflowRunSnapshot(other, OWNER, runId)).toBeNull();
        expect(await getWorkflowRunCancelState(other, OWNER, runId)).toBeNull();
        expect(await listWorkflowRunEvents(other, OWNER, runId)).toEqual([]);
        // Someone else's ID on the owner's session: the filter alone.
        expect(await getWorkflowRun(owner, OTHER, runId)).toBeNull();
        expect(await getWorkflowRunSnapshot(owner, OTHER, runId)).toBeNull();
        expect(await getWorkflowRunCancelState(owner, OTHER, runId)).toBeNull();
        expect(await listWorkflowRunEvents(owner, OTHER, runId)).toEqual([]);
        // And the owner sees it.
        expect(await getWorkflowRun(owner, OWNER, runId)).not.toBeNull();
    });

    it("shows nothing to a caller who is not signed in", async () => {
        const runId = await begin();
        const anon = clientFor(null, "anon");
        expect(await kindOf(getWorkflowRun(anon, OWNER, runId))).toBe("query_failed");
    });
});

// ---------------------------------------------------------------------------
// The executor, with the real repository, preflight, engine and database.
// ---------------------------------------------------------------------------

const fast = { cancelPollIntervalMs: 20 };
type Started = Extract<StartWorkflowExecutionResult, { status: "started" }>;

const handlersWith = (agent: NodeHandlers["agent"]): NodeHandlers => ({
    agent,
    tool: runSimulatedTool,
});

/** An agent that waits until the test lets it go. */
function gate() {
    let release: (result: HandlerResult) => void = () => {};
    let called = false;
    const agent: NodeHandlers["agent"] = () =>
        new Promise<HandlerResult>((resolve) => {
            called = true;
            release = resolve;
        });
    return {
        agent,
        release: (output = "late") => release({ output }),
        called: () => called,
    };
}

async function launch(
    workflowId: string,
    options: Partial<Parameters<typeof startWorkflowExecution>[1]> = {},
    params: { key?: string; input?: unknown; revision?: number } = {},
) {
    return startWorkflowExecution(
        {
            workflowId,
            expectedRevision: params.revision ?? 1,
            input: params.input ?? "hi",
            idempotencyKey: params.key ?? newKey(),
        },
        { supabase: owner, ...fast, ...options },
    );
}

async function started(
    workflowId: string,
    options: Parameters<typeof launch>[1] = {},
    params: Parameters<typeof launch>[2] = {},
) {
    const result = await launch(workflowId, options, params);
    if (result.status !== "started") {
        throw new Error(`Expected a started run, got ${result.status}.`);
    }
    return result;
}

describe("the executor against the real database", () => {
    it("runs a workflow to success and stores a replayable history", async () => {
        const workflowId = await newWorkflow();
        const { runId, completion } = await started(workflowId);
        expect(await completion).toEqual({ status: "succeeded", runId });

        const events = await listWorkflowRunEvents(owner, OWNER, runId);
        expect(events.map((event) => event.seq)).toEqual(
            Array.from({ length: events.length }, (_, i) => i + 1),
        );
        expect(replayEvents(events)).toMatchObject({
            status: "succeeded",
            outputs: [
                { nodeId: "out", output: "SIMULATED AGENT REPLY: HI" },
            ],
        });
        expect(await getWorkflowRun(owner, OWNER, runId)).toMatchObject({
            status: "succeeded",
            outputs: [{ nodeId: "out", output: "SIMULATED AGENT REPLY: HI" }],
            lastSeq: events.length,
        });
    });

    it("executes only the call that created the run, and never again for its key", async () => {
        const workflowId = await newWorkflow();
        const key = newKey();
        const first = await started(workflowId, {}, { key });
        await first.completion;
        const stored = await countEvents(first.runId);

        const agent = vi.fn(engine.fakeHandlers().agent);
        const again = await launch(workflowId, { handlers: handlersWith(agent) }, { key });
        expect(again).toEqual({
            status: "existing",
            runId: first.runId,
            runStatus: "succeeded",
        });
        expect(agent).not.toHaveBeenCalled();
        expect(await countEvents(first.runId)).toBe(stored);
    });

    it("answers a repeated key with the original run after an edit or a deletion", async () => {
        const workflowId = await newWorkflow();
        const key = newKey();
        const first = await started(workflowId, {}, { key });
        await first.completion;

        await edit(workflowId, engine.linear);
        expect(await launch(workflowId, {}, { key })).toMatchObject({
            status: "existing",
            runId: first.runId,
        });
        await db.query("delete from public.workflows where id = $1", [workflowId]);
        expect(await launch(workflowId, {}, { key })).toMatchObject({
            status: "existing",
            runId: first.runId,
        });
        // A new key, though, finds nothing to run.
        expect(await launch(workflowId)).toMatchObject({ status: "not_found" });
    });

    it("lets only one of two simultaneous requests with a key execute", async () => {
        const workflowId = await newWorkflow();
        const key = newKey();
        const agent = vi.fn(engine.fakeHandlers().agent);
        const results = await Promise.all([
            launch(workflowId, { handlers: handlersWith(agent) }, { key }),
            launch(workflowId, { handlers: handlersWith(agent) }, { key }),
        ]);
        expect(results.map((r) => r.status).sort()).toEqual(["existing", "started"]);
        await (results.find((r) => r.status === "started") as Started).completion;
        expect(agent).toHaveBeenCalledTimes(1);
        const { rows } = await db.query(
            "select 1 from public.workflow_runs where workflow_id = $1",
            [workflowId],
        );
        expect(rows).toHaveLength(1);
    });

    it("refuses a second run while one is running, and allows one after", async () => {
        const workflowId = await newWorkflow();
        const hold = gate();
        const first = await started(workflowId, { handlers: handlersWith(hold.agent) });
        await vi.waitFor(() => expect(hold.called()).toBe(true));

        const agent = vi.fn(engine.fakeHandlers().agent);
        expect(
            await launch(workflowId, { handlers: handlersWith(agent) }),
        ).toMatchObject({ status: "already_running" });
        expect(agent).not.toHaveBeenCalled();

        hold.release();
        await first.completion;
        const next = await started(workflowId);
        expect(await next.completion).toMatchObject({ status: "succeeded" });
    });

    it("runs the saved snapshot even when the workflow is edited meanwhile", async () => {
        const workflowId = await newWorkflow();
        const hold = gate();
        const run = await started(workflowId, { handlers: handlersWith(hold.agent) });
        await vi.waitFor(() => expect(hold.called()).toBe(true));

        await edit(
            workflowId,
            engine.definition(
                [engine.node("x-in", "input"), engine.node("x-out", "output")],
                [engine.edge("x-in", "x-out")],
            ),
        );
        hold.release("done");
        expect(await run.completion).toMatchObject({ status: "succeeded" });

        const [first] = await listWorkflowRunEvents(owner, OWNER, run.runId);
        expect(first).toMatchObject({
            type: "run.started",
            payload: { nodeIds: ["in", "ai", "up", "out"] },
        });
    });

    it("stores a failing node's error and ends the run as failed", async () => {
        const workflowId = await newWorkflow();
        const run = await started(workflowId, {
            handlers: handlersWith(async () => {
                throw new Error("api key sk-secret");
            }),
        });
        expect(await run.completion).toMatchObject({
            status: "failed",
            failure: { nodeId: "ai", error: { code: "NODE_FAILED" } },
        });
        expect(await readRun(run.runId)).toMatchObject({
            status: "failed",
            error_code: "NODE_FAILED",
        });
        const stored = await listWorkflowRunEvents(owner, OWNER, run.runId);
        expect(JSON.stringify(stored)).not.toContain("secret");
        expect(replayEvents(stored).status).toBe("failed");
    });

    it("ends a run the user cancelled as cancelled", async () => {
        const workflowId = await newWorkflow();
        const hold = gate();
        const run = await started(workflowId, { handlers: handlersWith(hold.agent) });
        await vi.waitFor(() => expect(hold.called()).toBe(true));

        expect(await requestWorkflowRunCancel(owner, run.runId)).toBe("running");
        expect(await run.completion).toMatchObject({
            status: "cancelled",
            failure: { error: { code: "RUN_CANCELLED" } },
        });
        expect(await readRun(run.runId)).toMatchObject({
            status: "cancelled",
            error_code: "RUN_CANCELLED",
            outputs: null,
        });
        expect(replayEvents(await listWorkflowRunEvents(owner, OWNER, run.runId)).status).toBe(
            "failed",
        );
    });

    it("records a caller's abort as failed, not cancelled, whatever its reason", async () => {
        const workflowId = await newWorkflow();
        const controller = new AbortController();
        const hold = gate();
        const run = await started(workflowId, {
            handlers: handlersWith(hold.agent),
            signal: controller.signal,
        });
        await vi.waitFor(() => expect(hold.called()).toBe(true));

        controller.abort(new DOMException("late", "TimeoutError"));
        expect(await run.completion).toMatchObject({
            status: "failed",
            failure: { error: { code: "RUN_CANCELLED" } },
        });
        expect(await readRun(run.runId)).toMatchObject({
            status: "failed",
            error_code: "RUN_CANCELLED",
            cancel_requested_at: null,
        });
    });

    it("ends a run that took too long as failed with RUN_TIMEOUT", async () => {
        const workflowId = await newWorkflow();
        const run = await started(workflowId, {
            handlers: handlersWith(gate().agent),
            timeoutMs: 150,
        });
        expect(await run.completion).toMatchObject({
            status: "timed_out",
            failure: { error: { code: "RUN_TIMEOUT" } },
        });
        expect(await readRun(run.runId)).toMatchObject({
            status: "failed",
            error_code: "RUN_TIMEOUT",
        });
    });

    it("creates no run for an inactive or missing agent", async () => {
        for (const agentId of [INACTIVE_AGENT, "d3333333-3333-4333-8333-333333333333"]) {
            const workflowId = await newWorkflow(
                engine.configured(engine.linear, { ai: { agentId } }),
            );
            expect(await launch(workflowId)).toMatchObject({
                status: "not_ready",
                issues: [{ nodeId: "ai" }],
            });
            const { rows } = await db.query(
                "select 1 from public.workflow_runs where workflow_id = $1",
                [workflowId],
            );
            expect(rows).toHaveLength(0);
        }
    });

    it("creates no run for a stale revision or another user's workflow", async () => {
        const workflowId = await newWorkflow();
        expect(await launch(workflowId, {}, { revision: 7 })).toMatchObject({
            status: "conflict",
        });
        const theirs = await newWorkflow(engine.linear, OTHER);
        expect(await launch(theirs)).toMatchObject({ status: "not_found" });
        const { rows } = await db.query(
            "select 1 from public.workflow_runs where workflow_id = any($1::uuid[])",
            [[workflowId, theirs]],
        );
        expect(rows).toHaveLength(0);
    });

    it("reports a caller who is not signed in", async () => {
        const workflowId = await newWorkflow();
        expect(
            await launch(workflowId, { supabase: clientFor(null) }),
        ).toMatchObject({ status: "unauthenticated" });
    });
});

describe("the executor when an event cannot be stored", () => {
    it("stops without retrying, leaves the run running and does not rerun it later", async () => {
        const workflowId = await newWorkflow();
        const key = newKey();
        const agent = vi.fn(engine.fakeHandlers().agent);
        const run = await started(
            workflowId,
            { supabase: failingAppend(owner, 4, false), handlers: handlersWith(agent) },
            { key },
        );

        expect(await run.completion).toMatchObject({
            status: "persistence_failed",
            stage: "append",
            cause: "query_failed",
            lastConfirmedSeq: 3,
        });
        // The node whose start could not be stored never ran.
        expect(agent).not.toHaveBeenCalled();
        expect(await readRun(run.runId)).toMatchObject({
            status: "running",
            last_seq: 3,
        });
        expect(await countEvents(run.runId)).toBe(3);
        expect(
            replayEvents(await listWorkflowRunEvents(owner, OWNER, run.runId)).status,
        ).toBe("running");

        // The workflow stays blocked until recovery, which waits for silence.
        expect(await launch(workflowId)).toMatchObject({ status: "already_running" });
        expect(await markWorkflowRunInterrupted(owner, run.runId)).toBe("running");
        await silentFor(run.runId, "15 minutes 1 second");
        expect(await markWorkflowRunInterrupted(owner, run.runId)).toBe("failed");

        // Neither the key nor recovery starts anything again.
        expect(
            await launch(workflowId, { handlers: handlersWith(agent) }, { key }),
        ).toEqual({ status: "existing", runId: run.runId, runStatus: "failed" });
        expect(agent).not.toHaveBeenCalled();
        expect(await countEvents(run.runId)).toBe(3);
        expect(await readRun(run.runId)).toMatchObject({
            status: "failed",
            error_code: "RUN_INTERRUPTED",
        });
        const next = await started(workflowId);
        expect(await next.completion).toMatchObject({ status: "succeeded" });
    });

    it("reports the last acknowledged event when a stored one was not acknowledged", async () => {
        const workflowId = await newWorkflow();
        const run = await started(workflowId, {
            supabase: failingAppend(owner, 4, true),
        });
        expect(await run.completion).toMatchObject({
            status: "persistence_failed",
            lastConfirmedSeq: 3,
        });
        // The database has the event the executor never saw acknowledged.
        expect(await readRun(run.runId)).toMatchObject({
            status: "running",
            last_seq: 4,
        });
        expect(await countEvents(run.runId)).toBe(4);
    });

    it("does not claim success when the run was ended while it worked", async () => {
        const workflowId = await newWorkflow();
        const hold = gate();
        const run = await started(workflowId, { handlers: handlersWith(hold.agent) });
        await vi.waitFor(() => expect(hold.called()).toBe(true));

        await silentFor(run.runId, "15 minutes 1 second");
        expect(await markWorkflowRunInterrupted(owner, run.runId)).toBe("failed");
        hold.release();

        expect(await run.completion).toMatchObject({
            status: "persistence_failed",
            cause: "run_ended",
        });
        expect(await readRun(run.runId)).toMatchObject({
            status: "failed",
            error_code: "RUN_INTERRUPTED",
        });
    });
});
