import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import type { WorkflowEvent } from "@/features/workflows/engine/events";
import type { WorkflowsSupabaseClient } from "@/features/workflows/workflows-repository";
import { inspect } from "node:util";
import {
    WorkflowRunRepositoryError,
    appendWorkflowRunEvent,
    claimWorkflowRunExecution,
    decideWorkflowRunApproval,
    getActiveWorkflowRun,
    getWorkflowRun,
    getWorkflowRunControlState,
    getWorkflowRunSnapshot,
    listWorkflowRunEvents,
    markWorkflowRunInterrupted,
    renewWorkflowRunLease,
    requestWorkflowRunCancel,
    requestWorkflowRunPause,
    startWorkflowRun,
} from "@/features/workflows/workflows-runs-repository";
import {
    WorkflowRunLease,
    type WorkflowRunErrorKind,
} from "@/features/workflows/workflows-runs-data";

const USER_ID = "11111111-1111-4111-8111-111111111111";
const RUN_ID = "a1111111-1111-4111-8111-111111111111";
const WORKFLOW_ID = "e1111111-1111-4111-8111-111111111111";
const KEY = "f1111111-1111-4111-8111-111111111111";
const TOKEN = "d1111111-1111-4111-8111-111111111111";
const lease = () => new WorkflowRunLease(TOKEN, "2026-01-01T00:06:00.000Z");

type Call = { method: string; args: unknown[] };
type Result = { data: unknown; error: unknown };

/**
 * Stand-in for the Supabase client. Each rpc() and each query takes the next
 * queued result, and every call is recorded. auth.getUser must never be used.
 */
function createClient(...results: (Result | Error)[]) {
    const rpcCalls: { name: string; args: unknown }[] = [];
    const queries: Call[][] = [];
    let used = 0;
    const next = () => {
        const result = results[used++];
        if (result instanceof Error) throw result;
        return Promise.resolve(result);
    };
    const getUser = vi.fn();
    const client = {
        auth: { getUser },
        rpc: (name: string, args: unknown) => {
            rpcCalls.push({ name, args });
            return next();
        },
        from: (table: string) => {
            const calls: Call[] = [{ method: "from", args: [table] }];
            queries.push(calls);
            const builder: Record<string, unknown> = {
                then: (
                    resolve: (value: unknown) => unknown,
                    reject: (reason: unknown) => unknown,
                ) => next().then(resolve, reject),
            };
            for (const method of [
                "select",
                "eq",
                "gt",
                "in",
                "order",
                "limit",
                "maybeSingle",
                "overrideTypes",
            ]) {
                builder[method] = (...args: unknown[]) => {
                    calls.push({ method, args });
                    return builder;
                };
            }
            return builder;
        },
    } as unknown as WorkflowsSupabaseClient;
    return { client, rpcCalls, queries, getUser };
}

const ok = (data: unknown): Result => ({ data, error: null });
const failure = (code: string, message = "secret detail"): Result => ({
    data: null,
    error: { code, message },
});
const argsOf = (calls: Call[], method: string) =>
    calls.filter((call) => call.method === method).map((call) => call.args);
const kindOf = (promise: Promise<unknown>) =>
    promise.then(
        () => "resolved",
        (error: unknown) =>
            error instanceof WorkflowRunRepositoryError
                ? error.kind
                : "other error",
    );

beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
    vi.restoreAllMocks();
});

const startParams = {
    workflowId: WORKFLOW_ID,
    expectedRevision: 3,
    input: "hello",
    idempotencyKey: KEY,
};

describe("startWorkflowRun", () => {
    it("calls start_workflow_run with the exact arguments", async () => {
        const { client, rpcCalls } = createClient(
            ok([{ run_id: RUN_ID, status: "running", created: true }]),
        );
        await startWorkflowRun(client, startParams);
        expect(rpcCalls).toEqual([
            {
                name: "start_workflow_run",
                args: {
                    p_workflow_id: WORKFLOW_ID,
                    p_expected_revision: 3,
                    p_input: "hello",
                    p_idempotency_key: KEY,
                },
            },
        ]);
    });

    it.each([true, false])("preserves created = %s", async (created) => {
        const { client } = createClient(
            ok([{ run_id: RUN_ID, status: "succeeded", created }]),
        );
        await expect(startWorkflowRun(client, startParams)).resolves.toEqual({
            runId: RUN_ID,
            status: "succeeded",
            created,
        });
    });

    it.each<[string, unknown]>([
        ["a bare object instead of a table", { run_id: RUN_ID, status: "running", created: true }],
        ["no rows", []],
        ["two rows", [{}, {}]],
        ["null", null],
        ["a missing created", [{ run_id: RUN_ID, status: "running" }]],
        ["a text created", [{ run_id: RUN_ID, status: "running", created: "true" }]],
        ["an unknown status", [{ run_id: RUN_ID, status: "archived", created: true }]],
        ["a malformed run ID", [{ run_id: "x", status: "running", created: true }]],
        ["an extra column", [{ run_id: RUN_ID, status: "running", created: true, x: 1 }]],
    ])("rejects %s", async (_name, data) => {
        const { client } = createClient(ok(data));
        expect(await kindOf(startWorkflowRun(client, startParams))).toBe(
            "query_failed",
        );
    });

    it("rejects a malformed workflow ID before any call", async () => {
        const { client, rpcCalls } = createClient();
        expect(
            await kindOf(
                startWorkflowRun(client, { ...startParams, workflowId: "x" }),
            ),
        ).toBe("not_found");
        expect(rpcCalls).toHaveLength(0);
    });

    it.each<[string, Partial<typeof startParams>]>([
        ["a malformed key", { idempotencyKey: "x" }],
        ["revision 0", { expectedRevision: 0 }],
        ["a fractional revision", { expectedRevision: 1.5 }],
        ["a non-text input", { input: 1 as unknown as string }],
    ])("rejects %s before any call", async (_name, override) => {
        const { client, rpcCalls } = createClient();
        await expect(
            startWorkflowRun(client, { ...startParams, ...override }),
        ).rejects.toBeInstanceOf(TypeError);
        expect(rpcCalls).toHaveLength(0);
    });
});

const event: WorkflowEvent = {
    runId: RUN_ID,
    seq: 1,
    timestamp: "2026-01-01T00:00:00.000Z",
    type: "run.started",
    payload: { input: "hi", nodeIds: ["a"] },
};

describe("appendWorkflowRunEvent", () => {
    it("passes the run and the event, and returns the status", async () => {
        const { client, rpcCalls } = createClient(ok("running"));
        await expect(
            appendWorkflowRunEvent(client, RUN_ID, event, lease()),
        ).resolves.toBe("running");
        expect(rpcCalls).toEqual([
            {
                name: "append_workflow_run_event",
                args: { p_run_id: RUN_ID, p_event: event, p_lease_token: TOKEN },
            },
        ]);
    });

    it.each(["running", "paused", "succeeded", "failed", "cancelled"])(
        "returns %s as persisted",
        async (status) => {
            const { client } = createClient(ok(status));
            await expect(
                appendWorkflowRunEvent(client, RUN_ID, event, lease()),
            ).resolves.toBe(status);
        },
    );

    it.each<[string, unknown]>([
        ["a boolean", true],
        ["null", null],
        ["an unknown status", "archived"],
        ["an array", ["running"]],
    ])("rejects %s as a result", async (_name, data) => {
        const { client } = createClient(ok(data));
        expect(
            await kindOf(appendWorkflowRunEvent(client, RUN_ID, event, lease())),
        ).toBe("query_failed");
    });
});

describe("SQLSTATE mapping", () => {
    const start = (client: WorkflowsSupabaseClient) =>
        startWorkflowRun(client, startParams);
    const append = (client: WorkflowsSupabaseClient) =>
        appendWorkflowRunEvent(client, RUN_ID, event, lease());
    const claim = (client: WorkflowsSupabaseClient) =>
        claimWorkflowRunExecution(client, RUN_ID, KEY);
    const renew = (client: WorkflowsSupabaseClient) =>
        renewWorkflowRunLease(client, RUN_ID, lease());
    const pause = (client: WorkflowsSupabaseClient) =>
        requestWorkflowRunPause(client, RUN_ID);
    const decide = (client: WorkflowsSupabaseClient) =>
        decideWorkflowRunApproval(client, RUN_ID, "ok", "approved");
    const cancel = (client: WorkflowsSupabaseClient) =>
        requestWorkflowRunCancel(client, RUN_ID);
    const interrupt = (client: WorkflowsSupabaseClient) =>
        markWorkflowRunInterrupted(client, RUN_ID);

    it.each<
        [
            string,
            (client: WorkflowsSupabaseClient) => Promise<unknown>,
            string,
            WorkflowRunErrorKind,
        ]
    >([
        ["start", start, "28000", "unauthenticated"],
        ["start", start, "P0002", "not_found"],
        ["start", start, "55000", "stale_revision"],
        ["start", start, "23505", "already_running"],
        ["start", start, "53400", "too_many_runs"],
        ["start", start, "54429", "rate_limited"],
        // Too many approval nodes for the event limit of a run.
        ["start", start, "54000", "limit_exceeded"],
        ["append", append, "54429", "query_failed"],
        ["start", start, "23514", "query_failed"],
        ["append", append, "28000", "unauthenticated"],
        ["append", append, "P0002", "not_found"],
        ["append", append, "55000", "run_ended"],
        ["append", append, "23514", "invalid_event"],
        ["append", append, "22023", "out_of_sequence"],
        ["append", append, "54000", "limit_exceeded"],
        ["append", append, "55L01", "stale_lease"],
        ["append", append, "54430", "budget_exhausted"],
        ["append", append, "55006", "query_failed"],
        ["append", append, "23505", "query_failed"],
        ["claim", claim, "28000", "unauthenticated"],
        ["claim", claim, "P0002", "not_found"],
        ["claim", claim, "55000", "run_ended"],
        ["claim", claim, "55006", "lease_held"],
        ["claim", claim, "54430", "budget_exhausted"],
        ["claim", claim, "54000", "limit_exceeded"],
        ["claim", claim, "55L01", "query_failed"],
        ["renew", renew, "55L01", "stale_lease"],
        ["renew", renew, "55000", "run_ended"],
        ["renew", renew, "P0002", "not_found"],
        ["renew", renew, "55006", "query_failed"],
        ["pause", pause, "54430", "budget_exhausted"],
        ["pause", pause, "54000", "limit_exceeded"],
        ["pause", pause, "P0002", "not_found"],
        ["pause", pause, "55L01", "query_failed"],
        ["decide", decide, "55L02", "approval_not_waiting"],
        ["decide", decide, "55L03", "approval_decided"],
        ["decide", decide, "23514", "invalid_event"],
        ["decide", decide, "P0002", "not_found"],
        ["decide", decide, "55000", "query_failed"],
        ["cancel", cancel, "28000", "unauthenticated"],
        ["cancel", cancel, "P0002", "not_found"],
        ["cancel", cancel, "55000", "query_failed"],
        ["interrupt", interrupt, "28000", "unauthenticated"],
        ["interrupt", interrupt, "P0002", "not_found"],
        ["interrupt", interrupt, "55000", "query_failed"],
        ["append", append, "42501", "query_failed"],
    ])("%s maps %s to %s", async (_operation, run, code, kind) => {
        expect(await kindOf(run(createClient(failure(code)).client))).toBe(
            kind,
        );
    });

    it("treats a thrown request as a failed query", async () => {
        const { client } = createClient(new Error("socket secret"));
        const error = await append(client).catch((reason) => reason);
        expect(error).toMatchObject({ kind: "query_failed" });
        expect(error.message).not.toContain("secret");
    });

    it("never logs messages, only an unexpected SQLSTATE", async () => {
        await append(createClient(failure("42P01", "relation x secret")).client)
            .catch(() => {});
        await append(createClient(failure("weird secret code")).client)
            .catch(() => {});
        await append(createClient(new Error("socket secret")).client)
            .catch(() => {});
        // Mapped errors are expected and are not logged.
        await append(createClient(failure("55000")).client).catch(() => {});

        expect(vi.mocked(console.error).mock.calls).toEqual([
            ["Workflow run append failed (code: 42P01)."],
            ["Workflow run append failed (code: unknown)."],
            ["Workflow run append failed (code: unknown)."],
        ]);
    });
});

describe("cancel and interrupt", () => {
    it("call their functions with the run ID only", async () => {
        const { client, rpcCalls } = createClient(ok("running"), ok("failed"));
        await expect(requestWorkflowRunCancel(client, RUN_ID)).resolves.toBe(
            "running",
        );
        await expect(markWorkflowRunInterrupted(client, RUN_ID)).resolves.toBe(
            "failed",
        );
        expect(rpcCalls).toEqual([
            { name: "request_workflow_run_cancel", args: { p_run_id: RUN_ID } },
            {
                name: "mark_workflow_run_interrupted",
                args: { p_run_id: RUN_ID },
            },
        ]);
    });

    it.each([
        ["cancel", requestWorkflowRunCancel],
        ["interrupt", markWorkflowRunInterrupted],
    ])("%s rejects a malformed ID before any call", async (_name, run) => {
        const { client, rpcCalls } = createClient();
        expect(await kindOf(run(client, "x"))).toBe("not_found");
        expect(rpcCalls).toHaveLength(0);
    });

    it.each([
        ["cancel", requestWorkflowRunCancel],
        ["interrupt", markWorkflowRunInterrupted],
    ])("%s rejects a status it does not know", async (_name, run) => {
        const { client } = createClient(ok(true));
        expect(await kindOf(run(client, RUN_ID))).toBe("query_failed");
    });

    it("append rejects a malformed run ID before any call", async () => {
        const { client, rpcCalls } = createClient();
        expect(await kindOf(appendWorkflowRunEvent(client, "x", event, lease()))).toBe(
            "not_found",
        );
        expect(rpcCalls).toHaveLength(0);
    });
});

const runRow = {
    id: RUN_ID,
    workflow_id: WORKFLOW_ID,
    workflow_name: "Triage",
    workflow_revision: 2,
    status: "succeeded",
    outputs: [{ nodeId: "out", output: "done" }],
    error_code: null,
    error_message: null,
    cancel_requested_at: "2026-01-01T00:00:05.250+00:00",
    pause_reason: null,
    waiting_node_id: null,
    approval_decision: null,
    pause_requested_at: null,
    heartbeat_at: "2026-01-01T00:00:09.5+00:00",
    last_seq: 6,
    created_at: "2026-01-01T00:00:00+00:00",
    started_at: "2026-01-01T00:00:00.123456+00:00",
    completed_at: "2026-01-01T00:00:10Z",
};

describe("reads", () => {
    it("map a run and normalize timestamps with toISOString", async () => {
        const { client } = createClient(ok(runRow));
        await expect(getWorkflowRun(client, USER_ID, RUN_ID)).resolves.toEqual({
            id: RUN_ID,
            workflowId: WORKFLOW_ID,
            workflowName: "Triage",
            workflowRevision: 2,
            status: "succeeded",
            outputs: [{ nodeId: "out", output: "done" }],
            errorCode: null,
            errorMessage: null,
            cancelRequestedAt: "2026-01-01T00:00:05.250Z",
            pauseReason: null,
            waitingNodeId: null,
            approvalDecision: null,
            pauseRequestedAt: null,
            heartbeatAt: "2026-01-01T00:00:09.500Z",
            lastSeq: 6,
            createdAt: "2026-01-01T00:00:00.000Z",
            startedAt: "2026-01-01T00:00:00.123Z",
            completedAt: "2026-01-01T00:00:10.000Z",
        });
    });

    it("map a snapshot with the definition untouched", async () => {
        const definition = { schemaVersion: 1, nodes: [], extra: [1, null] };
        const { client } = createClient(
            ok({
                id: RUN_ID,
                workflow_id: null,
                workflow_revision: 2,
                definition,
                input: "hi",
                status: "running",
                last_seq: 0,
            }),
        );
        const snapshot = await getWorkflowRunSnapshot(client, USER_ID, RUN_ID);
        expect(snapshot).toEqual({
            id: RUN_ID,
            workflowId: null,
            workflowRevision: 2,
            definition,
            input: "hi",
            status: "running",
            lastSeq: 0,
        });
        expect(snapshot?.definition).toBe(definition);
    });

    it("map the control state", async () => {
        const { client } = createClient(
            ok({
                status: "running",
                cancel_requested_at: null,
                pause_requested_at: null,
            }),
            ok({
                status: "running",
                cancel_requested_at: "2026-01-01T00:00:00+00:00",
                pause_requested_at: "2026-01-01T00:00:01+00:00",
            }),
        );
        await expect(
            getWorkflowRunControlState(client, USER_ID, RUN_ID),
        ).resolves.toEqual({
            status: "running",
            cancelRequestedAt: null,
            pauseRequestedAt: null,
        });
        await expect(
            getWorkflowRunControlState(client, USER_ID, RUN_ID),
        ).resolves.toEqual({
            status: "running",
            cancelRequestedAt: "2026-01-01T00:00:00.000Z",
            pauseRequestedAt: "2026-01-01T00:00:01.000Z",
        });
    });

    it.each([
        ["getWorkflowRun", getWorkflowRun, "workflow_runs"],
        ["getWorkflowRunSnapshot", getWorkflowRunSnapshot, "workflow_runs"],
        ["getWorkflowRunControlState", getWorkflowRunControlState, "workflow_runs"],
    ] as const)(
        "%s filters by the run and the user, with narrow columns",
        async (_name, read, table) => {
            const { client, queries, getUser } = createClient(ok(null));
            await expect(read(client, USER_ID, RUN_ID)).resolves.toBeNull();
            expect(argsOf(queries[0], "from")).toEqual([[table]]);
            expect(argsOf(queries[0], "eq")).toEqual([
                ["id", RUN_ID],
                ["user_id", USER_ID],
            ]);
            const [[columns]] = argsOf(queries[0], "select");
            expect(columns).not.toBe("*");
            expect(getUser).not.toHaveBeenCalled();
        },
    );

    it("selects only what each read needs", async () => {
        const { client, queries } = createClient(ok(null), ok(null), ok(null));
        await getWorkflowRun(client, USER_ID, RUN_ID);
        await getWorkflowRunSnapshot(client, USER_ID, RUN_ID);
        await getWorkflowRunControlState(client, USER_ID, RUN_ID);
        const columns = queries.map(
            (calls) => String(argsOf(calls, "select")[0][0]).split(","),
        );
        expect(columns[0]).not.toContain("definition");
        expect(columns[0]).not.toContain("input");
        expect(columns[1]).toEqual(expect.arrayContaining(["definition", "input"]));
        expect(columns[2]).toEqual([
            "status",
            "cancel_requested_at",
            "pause_requested_at",
        ]);
        // Never the lease, which only the database functions may touch.
        for (const list of columns) {
            expect(list).not.toContain("lease_token");
            expect(list).not.toContain("lease_claim_key");
        }
    });

    it.each([
        ["getWorkflowRun", getWorkflowRun],
        ["getWorkflowRunSnapshot", getWorkflowRunSnapshot],
        ["getWorkflowRunControlState", getWorkflowRunControlState],
    ] as const)("%s treats a malformed run ID as missing", async (_n, read) => {
        const { client, queries } = createClient();
        await expect(read(client, USER_ID, "x")).resolves.toBeNull();
        expect(queries).toHaveLength(0);
    });

    it.each<[string, Record<string, unknown>]>([
        ["an unknown status", { status: "archived" }],
        ["an unknown pause reason", { pause_reason: "nap" }],
        ["a missing status", { status: undefined }],
        ["a bad timestamp", { heartbeat_at: "yesterday" }],
        ["a null heartbeat", { heartbeat_at: null }],
        ["a text sequence", { last_seq: "6" }],
        ["a negative sequence", { last_seq: -1 }],
        ["outputs that are not a list", { outputs: "done" }],
        ["an output without text", { outputs: [{ nodeId: "a" }] }],
        ["a malformed ID", { id: "x" }],
        ["an unexpected column", { user_id: USER_ID }],
    ])("getWorkflowRun rejects %s", async (_name, override) => {
        const { client } = createClient(ok({ ...runRow, ...override }));
        expect(await kindOf(getWorkflowRun(client, USER_ID, RUN_ID))).toBe(
            "query_failed",
        );
    });

    it("rejects a snapshot without its input or definition", async () => {
        const snapshot = {
            id: RUN_ID,
            workflow_id: null,
            workflow_revision: 1,
            definition: {},
            input: "x",
            status: "running",
            last_seq: 0,
        };
        const { client } = createClient(
            ok({ ...snapshot, input: null }),
            ok({ ...snapshot, definition: undefined }),
        );
        for (let attempt = 0; attempt < 2; attempt++) {
            expect(
                await kindOf(getWorkflowRunSnapshot(client, USER_ID, RUN_ID)),
            ).toBe("query_failed");
        }
    });

    it("rejects a malformed cancel state", async () => {
        const { client } = createClient(ok({ status: "running" }));
        expect(
            await kindOf(getWorkflowRunControlState(client, USER_ID, RUN_ID)),
        ).toBe("query_failed");
    });

    it("hides database errors", async () => {
        const { client } = createClient(failure("42501", "secret"));
        const error = await getWorkflowRun(client, USER_ID, RUN_ID).catch(
            (reason) => reason,
        );
        expect(error).toMatchObject({ kind: "query_failed" });
        expect(error.message).not.toContain("secret");
        expect(console.error).toHaveBeenCalledWith(
            "Workflow run load failed (code: 42501).",
        );
    });
});

const eventRow = (
    seq: number,
    type: string,
    payload: unknown,
    nodeId: string | null = null,
    createdAt = "2026-01-01T00:00:00.123+00:00",
) => ({
    run_id: RUN_ID,
    seq,
    type,
    node_id: nodeId,
    payload,
    created_at: createdAt,
});

const history = [
    eventRow(1, "run.started", { input: "hi", nodeIds: ["a"] }),
    eventRow(2, "node.started", { input: "hi" }, "a"),
    eventRow(3, "node.completed", { output: "ok" }, "a"),
];

describe("listWorkflowRunEvents", () => {
    it("restores events as the engine emitted them", async () => {
        const { client } = createClient(ok(history));
        await expect(
            listWorkflowRunEvents(client, USER_ID, RUN_ID),
        ).resolves.toEqual([
            {
                runId: RUN_ID,
                seq: 1,
                timestamp: "2026-01-01T00:00:00.123Z",
                type: "run.started",
                payload: { input: "hi", nodeIds: ["a"] },
            },
            {
                runId: RUN_ID,
                seq: 2,
                timestamp: "2026-01-01T00:00:00.123Z",
                type: "node.started",
                nodeId: "a",
                payload: { input: "hi" },
            },
            {
                runId: RUN_ID,
                seq: 3,
                timestamp: "2026-01-01T00:00:00.123Z",
                type: "node.completed",
                nodeId: "a",
                payload: { output: "ok" },
            },
        ]);
    });

    it("omits nodeId for events without a node", async () => {
        const { client } = createClient(ok([history[0]]));
        const [first] = await listWorkflowRunEvents(client, USER_ID, RUN_ID);
        expect(Object.hasOwn(first, "nodeId")).toBe(false);
    });

    it("normalizes timestamps of every database format", async () => {
        const { client } = createClient(
            ok([
                eventRow(1, "run.started", { input: "", nodeIds: ["a"] }, null, "2026-02-28T23:59:59.007+00:00"),
                eventRow(2, "node.started", { input: "" }, "a", "2026-02-28T23:59:59Z"),
                eventRow(3, "node.completed", { output: "" }, "a", "2026-03-01T01:00:00.5+01:00"),
            ]),
        );
        const events = await listWorkflowRunEvents(client, USER_ID, RUN_ID);
        expect(events.map((item) => item.timestamp)).toEqual([
            "2026-02-28T23:59:59.007Z",
            "2026-02-28T23:59:59.000Z",
            "2026-03-01T00:00:00.500Z",
        ]);
    });

    it("filters by run, user and afterSeq, in sequence order", async () => {
        const { client, queries, getUser } = createClient(ok([history[2]]));
        const events = await listWorkflowRunEvents(client, USER_ID, RUN_ID, {
            afterSeq: 2,
        });
        expect(events.map((item) => item.seq)).toEqual([3]);

        const calls = queries[0];
        expect(argsOf(calls, "from")).toEqual([["workflow_run_events"]]);
        expect(argsOf(calls, "eq")).toEqual([
            ["run_id", RUN_ID],
            ["user_id", USER_ID],
        ]);
        expect(argsOf(calls, "gt")).toEqual([["seq", 2]]);
        expect(argsOf(calls, "order")).toEqual([["seq", { ascending: true }]]);
        expect(argsOf(calls, "limit")).toEqual([[448]]);
        expect(String(argsOf(calls, "select")[0][0])).not.toBe("*");
        expect(getUser).not.toHaveBeenCalled();
    });

    it("starts from the beginning by default", async () => {
        const { client, queries } = createClient(ok([]));
        await expect(
            listWorkflowRunEvents(client, USER_ID, RUN_ID),
        ).resolves.toEqual([]);
        expect(argsOf(queries[0], "gt")).toEqual([["seq", 0]]);
    });

    it.each([-1, 1.5, Number.NaN])("rejects afterSeq %s", async (afterSeq) => {
        const { client, queries } = createClient();
        await expect(
            listWorkflowRunEvents(client, USER_ID, RUN_ID, { afterSeq }),
        ).rejects.toBeInstanceOf(RangeError);
        expect(queries).toHaveLength(0);
    });

    it("returns nothing for a malformed run ID without a query", async () => {
        const { client, queries } = createClient();
        await expect(
            listWorkflowRunEvents(client, USER_ID, "x"),
        ).resolves.toEqual([]);
        expect(queries).toHaveLength(0);
    });

    it.each<[string, unknown]>([
        ["rows that are not a list", { seq: 1 }],
        ["a row out of order", [history[1], history[0]]],
        ["a repeated sequence", [history[0], history[0]]],
        ["a row at or before afterSeq", [eventRow(0, "run.started", {})]],
        ["a row of another run", [{ ...history[0], run_id: WORKFLOW_ID }]],
        ["an unknown event type", [eventRow(1, "run.paused", {})]],
        ["a payload that is not an object", [eventRow(1, "run.started", "x")]],
        ["a payload missing a field", [eventRow(1, "run.started", { input: "x" })]],
        ["an extra payload field", [eventRow(1, "run.started", { input: "x", nodeIds: ["a"], y: 1 })]],
        ["a node event without a node", [eventRow(1, "node.started", { input: "x" })]],
        ["a run event with a node", [eventRow(1, "run.started", { input: "x", nodeIds: ["a"] }, "a")]],
        ["an invalid timestamp", [eventRow(1, "run.started", { input: "x", nodeIds: ["a"] }, null, "never")]],
        ["a null timestamp", [{ ...history[0], created_at: null }]],
    ])("rejects %s", async (_name, rows) => {
        const { client } = createClient(ok(rows));
        expect(
            await kindOf(listWorkflowRunEvents(client, USER_ID, RUN_ID)),
        ).toBe("query_failed");
    });

    it("does not log the payload of a rejected event", async () => {
        const { client } = createClient(
            ok([eventRow(1, "run.started", { input: "private text" })]),
        );
        await listWorkflowRunEvents(client, USER_ID, RUN_ID).catch(() => {});
        expect(vi.mocked(console.error).mock.calls).toEqual([
            ["Workflow run events failed (code: malformed)."],
        ]);
    });
});

describe("claimWorkflowRunExecution", () => {
    const claimed = {
        outcome: "claimed",
        mode: "paused",
        token: TOKEN,
        last_event_seq: 7,
        expires_at: "2026-01-01T00:06:00+00:00",
        run_status: "running",
    };

    it("calls the function with the run and the caller's key", async () => {
        const { client, rpcCalls } = createClient(ok([claimed]));
        await claimWorkflowRunExecution(client, RUN_ID, KEY);
        expect(rpcCalls).toEqual([
            {
                name: "claim_workflow_run_execution",
                args: { p_run_id: RUN_ID, p_claim_key: KEY },
            },
        ]);
    });

    it.each(["start", "paused", "interrupted"] as const)(
        "returns a lease for mode %s, and keeps its token out of every copy",
        async (mode) => {
            const { client } = createClient(ok([{ ...claimed, mode }]));
            const claim = await claimWorkflowRunExecution(client, RUN_ID, KEY);

            expect(claim).toMatchObject({ outcome: "claimed", mode, lastSeq: 7 });
            if (claim.outcome !== "claimed") return;
            expect(claim.lease.expiresAt).toBe("2026-01-01T00:06:00.000Z");
            expect(WorkflowRunLease.tokenOf(claim.lease)).toBe(TOKEN);
            for (const copy of [
                JSON.stringify(claim),
                inspect(claim, { depth: 6 }),
                String(claim.lease),
                `${claim.lease}`,
            ]) {
                expect(copy).not.toContain(TOKEN);
            }
        },
    );

    it.each(["approval_pending", "cancelled"] as const)(
        "returns %s without a lease",
        async (outcome) => {
            const { client } = createClient(
                ok([
                    {
                        outcome,
                        mode: null,
                        token: null,
                        last_event_seq: 4,
                        expires_at: null,
                        run_status: outcome === "cancelled" ? "cancelled" : "paused",
                    },
                ]),
            );
            expect(await claimWorkflowRunExecution(client, RUN_ID, KEY)).toEqual({
                outcome,
                lastSeq: 4,
            });
        },
    );

    it.each<[string, unknown]>([
        ["no row", []],
        ["two rows", [claimed, claimed]],
        ["a claim without a token", [{ ...claimed, token: null }]],
        ["a claim without a mode", [{ ...claimed, mode: null }]],
        ["a claim without an expiry", [{ ...claimed, expires_at: null }]],
        ["an unknown mode", [{ ...claimed, mode: "later" }]],
        ["an unknown outcome", [{ ...claimed, outcome: "maybe" }]],
        ["a token that is not a UUID", [{ ...claimed, token: "abc" }]],
        ["a lease on a pending approval", [{ ...claimed, outcome: "approval_pending" }]],
        ["an extra column", [{ ...claimed, lease_claim_key: KEY }]],
        ["a non-list", claimed],
    ])("rejects %s", async (_name, data) => {
        const { client } = createClient(ok(data));
        expect(await kindOf(claimWorkflowRunExecution(client, RUN_ID, KEY))).toBe(
            "query_failed",
        );
    });

    it("rejects a bad run or key before any call", async () => {
        const { client, rpcCalls } = createClient();
        expect(await kindOf(claimWorkflowRunExecution(client, "x", KEY))).toBe("not_found");
        expect(await kindOf(claimWorkflowRunExecution(client, RUN_ID, "x"))).toBe("other error");
        expect(rpcCalls).toHaveLength(0);
    });
});

describe("renewing, pausing and deciding", () => {
    it("renew sends the token and records the new expiry on the lease", async () => {
        const { client, rpcCalls } = createClient(ok("2026-01-01T00:12:00+00:00"));
        const held = lease();
        await renewWorkflowRunLease(client, RUN_ID, held);
        expect(rpcCalls).toEqual([
            {
                name: "renew_workflow_run_lease",
                args: { p_run_id: RUN_ID, p_lease_token: TOKEN },
            },
        ]);
        expect(held.expiresAt).toBe("2026-01-01T00:12:00.000Z");
    });

    it("renew rejects an expiry it cannot read, and leaves the lease as it was", async () => {
        const { client } = createClient(ok("soon"));
        const held = lease();
        expect(await kindOf(renewWorkflowRunLease(client, RUN_ID, held))).toBe("query_failed");
        expect(held.expiresAt).toBe("2026-01-01T00:06:00.000Z");
    });

    it("pause asks by run ID only and returns the status", async () => {
        const { client, rpcCalls } = createClient(ok("running"), ok("paused"));
        expect(await requestWorkflowRunPause(client, RUN_ID)).toBe("running");
        expect(await requestWorkflowRunPause(client, RUN_ID)).toBe("paused");
        expect(rpcCalls[0]).toEqual({
            name: "request_workflow_run_pause",
            args: { p_run_id: RUN_ID },
        });
        expect(await kindOf(requestWorkflowRunPause(client, "x"))).toBe("not_found");
    });

    it("decide sends the node and the decision, and returns the recorded one", async () => {
        const { client, rpcCalls } = createClient(ok("approved"), ok("rejected"));
        expect(await decideWorkflowRunApproval(client, RUN_ID, "ok", "approved")).toBe("approved");
        expect(await decideWorkflowRunApproval(client, RUN_ID, "ok", "rejected")).toBe("rejected");
        expect(rpcCalls[0]).toEqual({
            name: "decide_workflow_run_approval",
            args: { p_run_id: RUN_ID, p_node_id: "ok", p_decision: "approved" },
        });
    });

    it("decide rejects an answer that is not a decision", async () => {
        const { client } = createClient(ok("maybe"));
        expect(
            await kindOf(decideWorkflowRunApproval(client, RUN_ID, "ok", "approved")),
        ).toBe("query_failed");
    });
});

describe("getActiveWorkflowRun", () => {
    it("looks for a running or a paused run, and returns it", async () => {
        const { client, queries } = createClient(
            ok({ id: "w" }),
            ok({
                id: RUN_ID,
                status: "paused",
                workflow_revision: 2,
                started_at: "2026-01-01T00:00:00+00:00",
            }),
        );
        const workflowId = WORKFLOW_ID;
        await expect(getActiveWorkflowRun(client, USER_ID, workflowId)).resolves.toEqual({
            id: RUN_ID,
            status: "paused",
            workflowRevision: 2,
            startedAt: "2026-01-01T00:00:00.000Z",
        });
        expect(argsOf(queries[1], "in")).toEqual([["status", ["running", "paused"]]]);
    });
});
