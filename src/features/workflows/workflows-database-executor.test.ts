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
import { inspect } from "node:util";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import type { WorkflowEvent } from "@/features/workflows/engine/events";
import { replayEvents } from "@/features/workflows/engine/replay";
import { createClientFactory } from "@/features/workflows/test-support/pglite-supabase-client";
import * as engine from "@/features/workflows/engine/test-helpers";
import { runSimulatedTool } from "@/features/workflows/engine/tools";
import {
    NodeExecutionError,
    type HandlerResult,
    type NodeHandlers,
} from "@/features/workflows/engine/types";
import type { WorkflowsSupabaseClient } from "@/features/workflows/workflows-repository";
import {
    resumeWorkflowExecution,
    startWorkflowExecution,
    type StartWorkflowExecutionResult,
} from "@/features/workflows/workflows-run-executor";
import type { WorkflowRunLease } from "@/features/workflows/workflows-runs-data";
import {
    WorkflowRunRepositoryError,
    appendWorkflowRunEvent as appendWithLease,
    claimWorkflowRunExecution,
    decideWorkflowRunApproval,
    getWorkflowRun,
    getWorkflowRunControlState,
    getWorkflowRunSnapshot,
    listWorkflowRunEvents,
    markWorkflowRunInterrupted,
    renewWorkflowRunLease,
    requestWorkflowRunCancel,
    requestWorkflowRunPause,
    getActiveWorkflowRun,
    startWorkflowRun,
} from "@/features/workflows/workflows-runs-repository";

const migrations = [
    "20261222000000_database_foundation.sql",
    "20261229000000_activity_events.sql",
    "20261230000000_workflows.sql",
    "20261231000000_workflow_node_config.sql",
    "20270101000000_workflow_runs.sql",
    "20270102000000_workflow_run_concurrency_limit.sql",
    "20270103000000_workflow_run_pause_resume.sql",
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

const clientFor = createClientFactory(db);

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

/** The leases the tests below hold, by run. Their tokens are never shown. */
const leases = new Map<string, WorkflowRunLease>();

/**
 * Appends with the run's lease, claiming the run first if this test does not
 * hold one yet, as an executor does before it writes.
 */
async function appendWorkflowRunEvent(
    client: WorkflowsSupabaseClient,
    runId: string,
    event: WorkflowEvent,
) {
    let lease = leases.get(runId);
    if (!lease) {
        const claim = await claimWorkflowRunExecution(client, runId, newKey());
        if (claim.outcome !== "claimed") throw new Error("not claimed");
        lease = claim.lease;
        leases.set(runId, lease);
    }
    return appendWithLease(client, runId, event, lease);
}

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
         set heartbeat_at = clock_timestamp() - $2::interval,
             lease_expires_at = case when lease_token is null then null
                 else clock_timestamp() - interval '1 second' end
         where id = $1`,
        [runId, interval],
    );

/** Ends a run by hand, as its executor would. */
const finish = (runId: string) =>
    db.query(
        `update public.workflow_runs
         set status = 'failed', error_code = 'X', error_message = 'x',
             completed_at = clock_timestamp(), lease_token = null,
             lease_expires_at = null, lease_claim_key = null,
             pause_requested_at = null, resume_reason = null
         where id = $1`,
        [runId],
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

beforeEach(async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    // Runs left by one test would count against the per-user limits of the
    // next.
    await db.exec("delete from public.workflow_runs");
    leases.clear();
});

describe("the per-user run limit through the repository", () => {
    it("reports too_many_runs from SQLSTATE 53400, then frees a slot", async () => {
        const runIds = [await begin(), await begin(), await begin()];
        const params = async () => ({
            workflowId: await newWorkflow(),
            expectedRevision: 1,
            input: "hi",
            idempotencyKey: newKey(),
        });

        await expect(startWorkflowRun(owner, await params())).rejects.toMatchObject({
            kind: "too_many_runs",
        });
        expect(
            (await db.query("select 1 from public.workflow_runs")).rows,
        ).toHaveLength(3);

        // Ending one run releases its slot.
        await db.query(
            `update public.workflow_runs
             set status = 'failed', error_code = 'X', error_message = 'x',
                 completed_at = clock_timestamp()
             where id = $1`,
            [runIds[0]],
        );
        await expect(startWorkflowRun(owner, await params())).resolves.toMatchObject({
            created: true,
        });
    });

    it("returns the original run for a repeated key at the limit", async () => {
        const params = {
            workflowId: await newWorkflow(),
            expectedRevision: 1,
            input: "hi",
            idempotencyKey: newKey(),
        };
        const original = await startWorkflowRun(owner, params);
        await begin();
        await begin();

        await expect(startWorkflowRun(owner, params)).resolves.toEqual({
            runId: original.runId,
            status: "running",
            created: false,
        });
    });
});

describe("the per-user rate limit through the repository", () => {
    const params = async () => ({
        workflowId: await newWorkflow(),
        expectedRevision: 1,
        input: "hi",
        idempotencyKey: newKey(),
    });
    const end = (runId: string) =>
        db.query(
            `update public.workflow_runs
             set status = 'failed', error_code = 'X', error_message = 'x',
                 completed_at = clock_timestamp()
             where id = $1`,
            [runId],
        );

    it("reports rate_limited from SQLSTATE 54429, apart from too_many_runs", async () => {
        const ids: string[] = [];
        for (let i = 0; i < 10; i += 1) {
            const id = await begin();
            await end(id);
            ids.push(id);
        }

        expect(await kindOf(startWorkflowRun(owner, await params()))).toBe("rate_limited");
        expect(
            (await db.query("select 1 from public.workflow_runs")).rows,
        ).toHaveLength(10);

        // Not a limit on running runs: those are all ended.
        await db.query(
            "update public.workflow_runs set created_at = now() - interval '11 minutes' where id = $1",
            [ids[0]],
        );
        await expect(startWorkflowRun(owner, await params())).resolves.toMatchObject({
            created: true,
        });
    });

    it("answers a repeated key at the limit with the original run", async () => {
        const first = await params();
        const original = await startWorkflowRun(owner, first);
        await end(original.runId);
        for (let i = 0; i < 9; i += 1) await end(await begin());
        expect(await kindOf(startWorkflowRun(owner, await params()))).toBe("rate_limited");

        await expect(startWorkflowRun(owner, first)).resolves.toEqual({
            runId: original.runId,
            status: "failed",
            created: false,
        });
    });
});

describe("finding the running run through the repository", () => {
    it("returns the run that is running, with only what reconnecting needs", async () => {
        const workflowId = await newWorkflow();
        const runId = await begin(workflowId);

        const active = await getActiveWorkflowRun(owner, OWNER, workflowId);

        expect(active).toEqual({
            id: runId,
            status: "running",
            workflowRevision: 1,
            startedAt: expect.stringMatching(/Z$/),
        });
        expect(Object.keys(active ?? {}).sort()).toEqual([
            "id",
            "startedAt",
            "status",
            "workflowRevision",
        ]);
    });

    it("returns null when nothing is running, and once the run has ended", async () => {
        const workflowId = await newWorkflow();
        expect(await getActiveWorkflowRun(owner, OWNER, workflowId)).toBeNull();

        const runId = await begin(workflowId);
        await db.query(
            `update public.workflow_runs
             set status = 'failed', error_code = 'X', error_message = 'x',
                 completed_at = clock_timestamp()
             where id = $1`,
            [runId],
        );

        expect(await getActiveWorkflowRun(owner, OWNER, workflowId)).toBeNull();
    });

    it("still returns a run that looks dead: only recovery ends it", async () => {
        const workflowId = await newWorkflow();
        const runId = await begin(workflowId);
        await silentFor(runId, "3 hours");

        expect(await getActiveWorkflowRun(owner, OWNER, workflowId)).toMatchObject({
            id: runId,
        });
        expect((await readRun(runId)).status).toBe("running");
    });

    it("writes nothing", async () => {
        const workflowId = await newWorkflow();
        await begin(workflowId);
        const snapshot = async () =>
            (
                await db.query<{ hash: string }>(
                    "select md5(string_agg(r::text, '|' order by id)) as hash from public.workflow_runs r",
                )
            ).rows[0].hash;
        const before = await snapshot();

        await getActiveWorkflowRun(owner, OWNER, workflowId);

        expect(await snapshot()).toBe(before);
    });

    it("never shows another user's run, or whether their workflow exists", async () => {
        const theirs = await newWorkflow(engine.linear, OTHER);
        await startWorkflowRun(other, {
            workflowId: theirs,
            expectedRevision: 1,
            input: "hi",
            idempotencyKey: newKey(),
        });

        expect(await kindOf(getActiveWorkflowRun(owner, OWNER, theirs))).toBe("not_found");
        expect(await kindOf(getActiveWorkflowRun(owner, OWNER, crypto.randomUUID()))).toBe("not_found");
        expect(await kindOf(getActiveWorkflowRun(owner, OWNER, "nope"))).toBe("not_found");
        // Even with the right workflow ID, the other user's client sees it.
        expect(await getActiveWorkflowRun(other, OTHER, theirs)).not.toBeNull();
        // And asking as the other user with the owner's ID reveals nothing.
        expect(await kindOf(getActiveWorkflowRun(other, OWNER, theirs))).toBe("not_found");
    });

    it("answers not_found for a workflow that has been deleted", async () => {
        const workflowId = await newWorkflow();
        await finish(await begin(workflowId));
        await db.query("delete from public.workflows where id = $1", [workflowId]);

        expect(await kindOf(getActiveWorkflowRun(owner, OWNER, workflowId))).toBe("not_found");
    });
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

        // A run that has not ended holds its workflow; an ended one only keeps
        // its snapshot.
        await expect(
            db.query("delete from public.workflows where id = $1", [workflowId]),
        ).rejects.toMatchObject({ code: "23503" });
        await finish(runId);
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
        // With a lease, so that an executor is there to see the request.
        const runId = await begin();
        await claimWorkflowRunExecution(owner, runId, newKey());
        expect(await getWorkflowRunControlState(owner, OWNER, runId)).toEqual({
            status: "running",
            cancelRequestedAt: null,
            pauseRequestedAt: null,
        });

        expect(await requestWorkflowRunCancel(owner, runId)).toBe("running");
        const first = await getWorkflowRunControlState(owner, OWNER, runId);
        expect(first).toEqual({
            status: "running",
            cancelRequestedAt: expect.stringMatching(/^\d{4}-.*\.\d{3}Z$/),
            pauseRequestedAt: null,
        });
        // A repeat keeps the time of the first.
        expect(await requestWorkflowRunCancel(owner, runId)).toBe("running");
        expect(await getWorkflowRunControlState(owner, OWNER, runId)).toEqual(first);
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
        expect(await getWorkflowRunControlState(owner, OWNER, runId)).toEqual({
            status: "failed",
            cancelRequestedAt: null,
            pauseRequestedAt: null,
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
        expect(await getWorkflowRunControlState(other, OWNER, runId)).toBeNull();
        expect(await listWorkflowRunEvents(other, OWNER, runId)).toEqual([]);
        // Someone else's ID on the owner's session: the filter alone.
        expect(await getWorkflowRun(owner, OTHER, runId)).toBeNull();
        expect(await getWorkflowRunSnapshot(owner, OTHER, runId)).toBeNull();
        expect(await getWorkflowRunControlState(owner, OTHER, runId)).toBeNull();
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

// ---------------------------------------------------------------------------
// Pause, approval, resume and recovery, against the Day 22 migration.
// ---------------------------------------------------------------------------

const eventTypes = (events: readonly WorkflowEvent[]) =>
    events.map((event) => event.type);

async function claimOf(runId: string, client = owner, key = newKey()) {
    const claim = await claimWorkflowRunExecution(client, runId, key);
    if (claim.outcome !== "claimed") throw new Error(`Got ${claim.outcome}.`);
    return claim;
}

/**
 * A run whose executor stopped in the middle of the agent node: the history
 * ends at node.started, and the lease has expired.
 */
async function strandedMidNode(workflowId: string) {
    const runId = await begin(workflowId);
    const { lease } = await claimOf(runId);
    await engine
        .run({
            runId,
            onEvent: async (event) => {
                await appendWithLease(owner, runId, event, lease);
                if (event.type === "node.started" && event.nodeId === "ai") {
                    throw new Error("The executor stopped.");
                }
            },
        })
        .catch(() => undefined);
    await silentFor(runId, "1 minute");
    return { runId, lease };
}

describe("claiming a run through the repository", () => {
    it("hands out a lease that the repository keeps out of sight", async () => {
        const runId = await begin();
        const claim = await claimOf(runId);

        expect(claim).toMatchObject({ outcome: "claimed", mode: "start", lastSeq: 0 });
        expect(JSON.stringify(claim)).not.toMatch(/token|[0-9a-f]{8}-[0-9a-f]{4}-/);
        expect(inspect(claim, { depth: 5 })).toContain("redacted");
        expect(String(claim.lease)).toBe("[WorkflowRunLease]");
        expect(await readRun(runId)).toMatchObject({ status: "running" });
    });

    it("answers a repeated claim with the same lease, and refuses another executor", async () => {
        const runId = await begin();
        const key = newKey();
        const first = await claimOf(runId, owner, key);
        const again = await claimOf(runId, owner, key);

        // Either token writes, because they are the same one.
        const event = (seq: number): WorkflowEvent => ({
            runId,
            seq,
            timestamp: "2026-01-01T00:00:00.000Z",
            type: "run.started",
            payload: { input: "hi", nodeIds: ["in", "up", "out"] },
        });
        expect(await appendWithLease(owner, runId, event(1), again.lease)).toBe("running");
        expect(again.lease.expiresAt).toBe(first.lease.expiresAt);

        expect(await kindOf(claimWorkflowRunExecution(owner, runId, newKey()))).toBe(
            "lease_held",
        );
        expect(await kindOf(claimWorkflowRunExecution(other, runId, newKey()))).toBe(
            "not_found",
        );
    });

    it("fences an executor whose lease was taken over, and lets the new one renew", async () => {
        const runId = await begin();
        const { lease: old } = await claimOf(runId);
        await silentFor(runId, "1 minute");
        const taken = await claimWorkflowRunExecution(owner, runId, newKey());

        expect(taken).toMatchObject({ outcome: "claimed", mode: "start" });
        if (taken.outcome !== "claimed") return;
        const started: WorkflowEvent = {
            runId,
            seq: 1,
            timestamp: "2026-01-01T00:00:00.000Z",
            type: "run.started",
            payload: { input: "hi", nodeIds: ["in", "up", "out"] },
        };
        expect(await kindOf(appendWithLease(owner, runId, started, old))).toBe(
            "stale_lease",
        );
        expect(await kindOf(renewWorkflowRunLease(owner, runId, old))).toBe("stale_lease");
        expect(await countEvents(runId)).toBe(0);

        const before = taken.lease.expiresAt;
        await new Promise((resolve) => setTimeout(resolve, 5));
        await renewWorkflowRunLease(owner, runId, taken.lease);
        expect(Date.parse(taken.lease.expiresAt)).toBeGreaterThan(Date.parse(before));
        expect(await appendWithLease(owner, runId, started, taken.lease)).toBe("running");
    });

    it("cancels instead of claiming a run the user stopped while nobody ran it", async () => {
        const runId = await begin();
        await claimOf(runId);
        await requestWorkflowRunCancel(owner, runId);
        await silentFor(runId, "1 minute");

        expect(await claimWorkflowRunExecution(owner, runId, newKey())).toEqual({
            outcome: "cancelled",
            lastSeq: 0,
        });
        expect(await readRun(runId)).toMatchObject({
            status: "cancelled",
            error_code: "RUN_CANCELLED",
        });
    });

    it("refuses a claim on a run that has ended", async () => {
        const runId = await begin();
        await finish(runId);
        expect(await kindOf(claimWorkflowRunExecution(owner, runId, newKey()))).toBe("run_ended");
    });
});

describe("pausing and deciding through the repository", () => {
    it("records a pause request only for a run that is running", async () => {
        const runId = await begin();
        await claimOf(runId);
        expect(await requestWorkflowRunPause(owner, runId)).toBe("running");
        expect(await getWorkflowRunControlState(owner, OWNER, runId)).toMatchObject({
            pauseRequestedAt: expect.stringMatching(/Z$/),
        });
        expect(await kindOf(requestWorkflowRunPause(other, runId))).toBe("not_found");

        await finish(runId);
        expect(await requestWorkflowRunPause(owner, runId)).toBe("failed");
    });

    it("refuses a decision where no approval waits, and keeps decisions final", async () => {
        const workflowId = await newWorkflow(engine.approving);
        const run = await started(workflowId);
        expect(await run.completion).toMatchObject({
            status: "paused",
            reason: "approval",
            nodeId: "ok",
        });

        expect(await kindOf(decideWorkflowRunApproval(owner, run.runId, "in", "approved"))).toBe(
            "approval_not_waiting",
        );
        expect(await kindOf(decideWorkflowRunApproval(other, run.runId, "ok", "approved"))).toBe(
            "not_found",
        );
        expect(await decideWorkflowRunApproval(owner, run.runId, "ok", "approved")).toBe(
            "approved",
        );
        // The same decision again is the same answer; another is refused.
        expect(await decideWorkflowRunApproval(owner, run.runId, "ok", "approved")).toBe(
            "approved",
        );
        expect(await kindOf(decideWorkflowRunApproval(owner, run.runId, "ok", "rejected"))).toBe(
            "approval_decided",
        );
        expect(
            (await listWorkflowRunEvents(owner, OWNER, run.runId)).filter(
                (event) => event.type === "approval.decided",
            ),
        ).toHaveLength(1);
    });
});

describe("the executor pauses and resumes against the real database", () => {
    it("pauses at the next node boundary when asked, and resumes from the history", async () => {
        const workflowId = await newWorkflow();
        const hold = gate();
        const run = await started(workflowId, { handlers: handlersWith(hold.agent) });
        await vi.waitFor(() => expect(hold.called()).toBe(true));

        expect(await requestWorkflowRunPause(owner, run.runId)).toBe("running");
        // Never in the middle of a node: the agent finishes first.
        hold.release("done");
        expect(await run.completion).toEqual({
            status: "paused",
            runId: run.runId,
            reason: "manual",
            nodeId: "up",
        });
        expect(await readRun(run.runId)).toMatchObject({
            status: "paused",
            pause_reason: "manual",
            lease_token: null,
            pause_requested_at: null,
        });
        expect(await getActiveWorkflowRun(owner, OWNER, workflowId)).toMatchObject({
            id: run.runId,
            status: "paused",
        });

        const agent = vi.fn(engine.fakeHandlers().agent);
        const resumed = await resumeWorkflowExecution(
            { runId: run.runId },
            { supabase: owner, ...fast, handlers: handlersWith(agent) },
        );
        expect(resumed).toMatchObject({ status: "resumed", mode: "paused" });
        if (resumed.status !== "resumed") return;
        expect(await resumed.completion).toEqual({ status: "succeeded", runId: run.runId });

        // A finished node never runs again.
        expect(agent).not.toHaveBeenCalled();
        const events = await listWorkflowRunEvents(owner, OWNER, run.runId);
        const pausedAt = eventTypes(events).indexOf("run.paused");
        expect(events[pausedAt + 1]).toMatchObject({
            type: "run.resumed",
            payload: { reason: "paused" },
        });
        expect(replayEvents(events)).toMatchObject({ status: "succeeded" });
        expect(await readRun(run.runId)).toMatchObject({ status: "succeeded", lease_token: null });
    });

    it("waits at an approval, runs nothing until it is decided, then continues", async () => {
        const workflowId = await newWorkflow(engine.approving);
        const run = await started(workflowId);
        expect(await run.completion).toMatchObject({ status: "paused", reason: "approval" });
        const stored = await countEvents(run.runId);

        const agent = vi.fn(engine.fakeHandlers().agent);
        const options = { supabase: owner, ...fast, handlers: handlersWith(agent) };
        expect(await resumeWorkflowExecution({ runId: run.runId }, options)).toEqual({
            status: "approval_pending",
            runId: run.runId,
        });
        expect(await countEvents(run.runId)).toBe(stored);

        await decideWorkflowRunApproval(owner, run.runId, "ok", "approved");
        const resumed = await resumeWorkflowExecution({ runId: run.runId }, options);
        expect(resumed).toMatchObject({ status: "resumed", mode: "paused" });
        if (resumed.status !== "resumed") return;
        expect(await resumed.completion).toEqual({ status: "succeeded", runId: run.runId });

        const events = await listWorkflowRunEvents(owner, OWNER, run.runId);
        const tail = eventTypes(events).slice(
            eventTypes(events).indexOf("node.waiting"),
        );
        expect(tail.slice(0, 5)).toEqual([
            "node.waiting",
            "run.paused",
            "approval.decided",
            "run.resumed",
            "node.completed",
        ]);
        expect(replayEvents(events)).toMatchObject({ status: "succeeded" });
        // The agent ran once, before the approval, and not again.
        expect(agent).not.toHaveBeenCalled();
    });

    it("fails the run as APPROVAL_REJECTED when the approval is rejected", async () => {
        const workflowId = await newWorkflow(engine.approving);
        const run = await started(workflowId);
        await run.completion;

        await decideWorkflowRunApproval(owner, run.runId, "ok", "rejected");
        const resumed = await resumeWorkflowExecution(
            { runId: run.runId },
            { supabase: owner, ...fast },
        );
        if (resumed.status !== "resumed") throw new Error(resumed.status);
        expect(await resumed.completion).toMatchObject({
            status: "failed",
            failure: { nodeId: "ok", error: { code: "APPROVAL_REJECTED" } },
        });
        expect(await readRun(run.runId)).toMatchObject({
            status: "failed",
            error_code: "APPROVAL_REJECTED",
            waiting_node_id: null,
        });
    });

    it("lets a paused run be cancelled at once, and then refuses to resume it", async () => {
        const workflowId = await newWorkflow(engine.approving);
        const run = await started(workflowId);
        await run.completion;

        expect(await requestWorkflowRunCancel(owner, run.runId)).toBe("cancelled");
        expect(await resumeWorkflowExecution({ runId: run.runId }, { supabase: owner })).toMatchObject({
            status: "run_ended",
        });
    });
});

describe("the executor recovers and is fenced against the real database", () => {
    it("recovers a run stopped in the middle of a node, and runs that node again", async () => {
        const workflowId = await newWorkflow();
        const { runId } = await strandedMidNode(workflowId);

        const resumed = await resumeWorkflowExecution(
            { runId },
            { supabase: owner, ...fast },
        );
        expect(resumed).toMatchObject({ status: "resumed", mode: "interrupted" });
        if (resumed.status !== "resumed") return;
        expect(await resumed.completion).toEqual({ status: "succeeded", runId });

        const events = await listWorkflowRunEvents(owner, OWNER, runId);
        expect(events[3]).toMatchObject({ type: "node.started", nodeId: "ai" });
        expect(events[4]).toMatchObject({
            type: "run.resumed",
            payload: { reason: "interrupted" },
        });
        // At least once: the node that was in flight starts a second time.
        expect(events[5]).toMatchObject({ type: "node.started", nodeId: "ai" });
        expect(await readRun(runId)).toMatchObject({ status: "succeeded", recovery_count: 1 });
    });

    it("stops recovering after three recoveries", async () => {
        const { runId } = await strandedMidNode(await newWorkflow());
        await db.query("update public.workflow_runs set recovery_count = 3 where id = $1", [runId]);

        expect(await resumeWorkflowExecution({ runId }, { supabase: owner })).toMatchObject({
            status: "budget_exhausted",
        });
    });

    it("does not take over a run that another executor holds", async () => {
        const hold = gate();
        const run = await started(await newWorkflow(), { handlers: handlersWith(hold.agent) });
        await vi.waitFor(() => expect(hold.called()).toBe(true));

        expect(await resumeWorkflowExecution({ runId: run.runId }, { supabase: owner })).toMatchObject({
            status: "being_executed",
        });
        hold.release();
        expect(await run.completion).toMatchObject({ status: "succeeded" });
    });

    it("stops writing once another executor has taken the run over", async () => {
        const hold = gate();
        const run = await started(await newWorkflow(), { handlers: handlersWith(hold.agent) });
        await vi.waitFor(() => expect(hold.called()).toBe(true));
        const stored = await countEvents(run.runId);

        await silentFor(run.runId, "1 minute");
        const taken = await claimWorkflowRunExecution(owner, run.runId, newKey());
        expect(taken).toMatchObject({ outcome: "claimed", mode: "interrupted" });

        hold.release();
        expect(await run.completion).toMatchObject({ status: "lease_lost", runId: run.runId });
        expect(await countEvents(run.runId)).toBe(stored);
        expect(await readRun(run.runId)).toMatchObject({ status: "running", last_seq: stored });
    });

    it("stops a live executor when the run is cancelled at once after its lease expired", async () => {
        const hold = gate();
        const run = await started(await newWorkflow(), {
            handlers: handlersWith(hold.agent),
            cancelPollIntervalMs: 20,
        });
        await vi.waitFor(() => expect(hold.called()).toBe(true));
        const stored = await countEvents(run.runId);

        // Nobody holds a live lease, so the database cancels without a request
        // the executor could see.
        await silentFor(run.runId, "1 minute");
        expect(await requestWorkflowRunCancel(owner, run.runId)).toBe("cancelled");

        // The agent is never released: the watcher is what stops the executor.
        expect(await run.completion).toMatchObject({
            status: "persistence_failed",
            cause: "run_ended",
        });
        expect(await countEvents(run.runId)).toBe(stored);
        expect(await readRun(run.runId)).toMatchObject({ status: "cancelled" });
    });

    it("notices a lost lease while a node is still working", async () => {
        const hold = gate();
        const run = await started(await newWorkflow(), {
            handlers: handlersWith(hold.agent),
            leaseRenewIntervalMs: 20,
        });
        await vi.waitFor(() => expect(hold.called()).toBe(true));
        const stored = await countEvents(run.runId);

        await silentFor(run.runId, "1 minute");
        await claimOf(run.runId);

        // The agent is never released: the renewal is what stops the run.
        expect(await run.completion).toMatchObject({ status: "lease_lost" });
        expect(await countEvents(run.runId)).toBe(stored);
    });

    it("leaves a run whose claim failed to be claimed again, from the start", async () => {
        const workflowId = await newWorkflow();
        const unreachable = new Proxy(owner, {
            get(target, property) {
                if (property !== "rpc") return Reflect.get(target, property);
                return async (name: string, args: Record<string, unknown>) =>
                    name === "claim_workflow_run_execution"
                        ? { data: null, error: { code: "08006", message: "down" } }
                        : target.rpc(name, args);
            },
        });
        const run = await started(workflowId, { supabase: unreachable });
        expect(await run.completion).toMatchObject({
            status: "persistence_failed",
            stage: "claim",
            cause: "query_failed",
        });
        expect(await countEvents(run.runId)).toBe(0);

        const resumed = await resumeWorkflowExecution(
            { runId: run.runId },
            { supabase: owner, ...fast },
        );
        expect(resumed).toMatchObject({ status: "resumed", mode: "start" });
        if (resumed.status !== "resumed") return;
        expect(await resumed.completion).toMatchObject({ status: "succeeded" });
    });

    it("repeats a claim whose answer was lost with the same key, and gets its lease back", async () => {
        const keys: unknown[] = [];
        let lostOnce = false;
        const flaky = new Proxy(owner, {
            get(target, property) {
                if (property !== "rpc") return Reflect.get(target, property);
                return async (name: string, args: Record<string, unknown>) => {
                    if (name !== "claim_workflow_run_execution") return target.rpc(name, args);
                    keys.push(args.p_claim_key);
                    const answer = await target.rpc(name, args);
                    if (lostOnce) return answer;
                    lostOnce = true;
                    return { data: null, error: { code: "08006", message: "lost" } };
                };
            },
        });
        const run = await started(await newWorkflow(), { supabase: flaky });

        expect(await run.completion).toMatchObject({ status: "succeeded" });
        expect(keys).toHaveLength(2);
        expect(keys[0]).toBe(keys[1]);
    });
});
