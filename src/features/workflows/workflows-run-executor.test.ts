import { readFile } from "node:fs/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import type { WorkflowEvent } from "@/features/workflows/engine/events";
import { replayEvents } from "@/features/workflows/engine/replay";
import { checkReadiness } from "@/features/workflows/engine/readiness";
import {
    branching,
    definition,
    edge,
    fakeHandlers,
    linear,
    node,
} from "@/features/workflows/engine/test-helpers";
import {
    NodeExecutionError,
    type HandlerResult,
} from "@/features/workflows/engine/types";
import type { WorkflowsSupabaseClient } from "@/features/workflows/workflows-repository";
import { WorkflowRepositoryError } from "@/features/workflows/workflows-repository";
import { STUB_AGENT_PREFIX } from "@/features/workflows/workflows-run-handlers";
import type { PreflightResult } from "@/features/workflows/workflows-run-preflight";
import {
    WORKFLOW_RUN_MAX_POLL_INTERVAL_MS,
    WORKFLOW_RUN_FUNCTION_LIMIT_MS,
    WORKFLOW_RUN_MAX_TIMEOUT_MS,
    WORKFLOW_RUN_TIMEOUT_MS,
    startWorkflowExecution,
    type StartWorkflowExecutionParams,
    type StartWorkflowExecutionResult,
    type WorkflowRunCompletion,
} from "@/features/workflows/workflows-run-executor";
import {
    WorkflowRunLease,
    type WorkflowRunErrorKind,
    type WorkflowRunSnapshot,
    type WorkflowRunStatus,
} from "@/features/workflows/workflows-runs-data";

const USER_ID = "11111111-1111-4111-8111-111111111111";
const WORKFLOW_ID = "e1111111-1111-4111-8111-111111111111";
const KEY = "f1111111-1111-4111-8111-111111111111";

/**
 * An in-memory stand-in for the database functions, following the rules of
 * the Stage 1 migration that matter to an execution: the idempotency lookup
 * comes first, one run may be running per workflow, events must arrive in
 * sequence, and the terminal event decides the status. The SQL itself is
 * covered by workflows-database.test.ts.
 */
const db = vi.hoisted(() => {
    type Run = {
        id: string;
        key: string;
        workflowId: string;
        revision: number;
        definition: unknown;
        input: string;
        status: string;
        lastSeq: number;
        cancelRequestedAt: string | null;
        pauseRequestedAt: string | null;
        /** Who may write: the token of the last claim. */
        token: string | null;
        events: unknown[];
    };
    const state = {
        workflow: null as null | {
            id: string;
            revision: number;
            definition: unknown;
        },
        runs: [] as Run[],
        calls: { append: 0, cancelState: 0, snapshot: 0, start: 0, claim: 0 },
        claimFault: null as null | WorkflowRunErrorKind,
        /** Leases presented with appends, in order. */
        presented: [] as WorkflowRunLease[],
        claimKeys: [] as string[],
        /** Faults, keyed by what to break. */
        failAppendAt: null as null | { seq: number; afterCommit: boolean },
        appendError: null as unknown,
        failSnapshot: null as unknown,
        snapshotOverride: null as null | ((run: Run) => Run),
        afterStart: null as null | (() => void),
        startFault: null as null | WorkflowRunErrorKind,
    };
    return state;
});

type DbRun = (typeof db.runs)[number];

const repository = vi.hoisted(() => ({
    requestWorkflowRunCancel: vi.fn(),
    markWorkflowRunInterrupted: vi.fn(),
}));

vi.mock("@/features/workflows/workflows-runs-repository", async (original) => {
    const actual =
        await original<
            typeof import("@/features/workflows/workflows-runs-repository")
        >();
    const fail = (kind: WorkflowRunErrorKind) =>
        new actual.WorkflowRunRepositoryError(kind, kind);
    const find = (id: string) => db.runs.find((run) => run.id === id);

    return {
        ...actual,
        requestWorkflowRunCancel: repository.requestWorkflowRunCancel,
        markWorkflowRunInterrupted: repository.markWorkflowRunInterrupted,
        startWorkflowRun: async (
            _supabase: unknown,
            params: {
                workflowId: string;
                expectedRevision: number;
                input: string;
                idempotencyKey: string;
            },
        ) => {
            db.calls.start += 1;
            const existing = db.runs.find(
                (run) => run.key === params.idempotencyKey,
            );
            if (existing) {
                return {
                    runId: existing.id,
                    status: existing.status as WorkflowRunStatus,
                    created: false,
                };
            }
            if (db.startFault) throw fail(db.startFault);
            const workflow = db.workflow;
            if (!workflow || workflow.id !== params.workflowId) {
                throw fail("not_found");
            }
            if (workflow.revision !== params.expectedRevision) {
                throw fail("stale_revision");
            }
            if (
                db.runs.some(
                    (run) =>
                        run.workflowId === workflow.id &&
                        run.status === "running",
                )
            ) {
                throw fail("already_running");
            }
            const run: DbRun = {
                id: `a${String(db.runs.length + 1).padStart(7, "0")}-1111-4111-8111-111111111111`,
                key: params.idempotencyKey,
                workflowId: workflow.id,
                revision: workflow.revision,
                definition: structuredClone(workflow.definition),
                input: params.input,
                status: "running",
                lastSeq: 0,
                cancelRequestedAt: null,
                pauseRequestedAt: null,
                token: null,
                events: [],
            };
            db.runs.push(run);
            db.afterStart?.();
            return { runId: run.id, status: "running", created: true };
        },
        claimWorkflowRunExecution: async (
            _supabase: unknown,
            runId: string,
            claimKey: string,
        ) => {
            db.calls.claim += 1;
            db.claimKeys.push(claimKey);
            if (db.claimFault) throw fail(db.claimFault);
            const run = find(runId);
            if (!run) throw fail("not_found");
            if (run.status !== "running") throw fail("run_ended");
            run.token = crypto.randomUUID();
            return {
                outcome: "claimed" as const,
                mode: run.lastSeq === 0 ? ("start" as const) : ("interrupted" as const),
                lease: new WorkflowRunLease(run.token, "2026-01-01T00:06:00.000Z"),
                lastSeq: run.lastSeq,
            };
        },
        renewWorkflowRunLease: async () => undefined,
        listWorkflowRunEvents: async (
            _supabase: unknown,
            _userId: string,
            runId: string,
        ) => (find(runId)?.events ?? []) as WorkflowEvent[],
        appendWorkflowRunEvent: async (
            _supabase: unknown,
            runId: string,
            event: WorkflowEvent,
            lease: WorkflowRunLease,
        ) => {
            db.calls.append += 1;
            db.presented.push(lease);
            const fault = db.failAppendAt;
            if (fault && fault.seq === event.seq && !fault.afterCommit) {
                throw db.appendError ?? fail("query_failed");
            }
            const run = find(runId);
            if (!run) throw fail("not_found");
            if (run.status !== "running") throw fail("run_ended");
            if (WorkflowRunLease.tokenOf(lease) !== run.token) {
                throw fail("stale_lease");
            }
            if (event.seq !== run.lastSeq + 1) throw fail("out_of_sequence");
            run.events.push(structuredClone(event));
            run.lastSeq = event.seq;
            if (event.type === "run.succeeded") run.status = "succeeded";
            if (event.type === "run.failed") {
                run.status =
                    event.payload.error.code === "RUN_CANCELLED" &&
                    run.cancelRequestedAt
                        ? "cancelled"
                        : "failed";
            }
            if (fault && fault.seq === event.seq && fault.afterCommit) {
                throw db.appendError ?? fail("query_failed");
            }
            return run.status as WorkflowRunStatus;
        },
        getWorkflowRunSnapshot: async (
            _supabase: unknown,
            userId: string,
            runId: string,
        ): Promise<WorkflowRunSnapshot | null> => {
            db.calls.snapshot += 1;
            expect(userId).toBe(USER_ID);
            if (db.failSnapshot) throw db.failSnapshot;
            const stored = find(runId);
            const run =
                stored && (db.snapshotOverride ? db.snapshotOverride(stored) : stored);
            return run
                ? {
                      id: run.id,
                      workflowId: run.workflowId,
                      workflowRevision: run.revision,
                      definition: run.definition,
                      input: run.input,
                      status: run.status as WorkflowRunStatus,
                      lastSeq: run.lastSeq,
                  }
                : null;
        },
        getWorkflowRunControlState: async (
            _supabase: unknown,
            userId: string,
            runId: string,
        ) => {
            db.calls.cancelState += 1;
            expect(userId).toBe(USER_ID);
            const run = find(runId);
            return run
                ? {
                      status: run.status as WorkflowRunStatus,
                      cancelRequestedAt: run.cancelRequestedAt,
                      pauseRequestedAt: run.pauseRequestedAt,
                  }
                : null;
        },
    };
});

const watchFault = vi.hoisted(() => ({ error: null as unknown }));
vi.mock("@/features/workflows/workflows-run-cancel-watch", async (original) => {
    const actual =
        await original<
            typeof import("@/features/workflows/workflows-run-cancel-watch")
        >();
    return {
        ...actual,
        watchRunCancellation: (
            ...args: Parameters<typeof actual.watchRunCancellation>
        ) => {
            if (watchFault.error) throw watchFault.error;
            return actual.watchRunCancellation(...args);
        },
    };
});

const preflight = vi.hoisted(() => ({ run: vi.fn() }));
vi.mock("@/features/workflows/workflows-run-preflight", () => ({
    preflightWorkflowRun: preflight.run,
}));

const auth = vi.hoisted(() => ({ getAuthenticatedUserId: vi.fn() }));
vi.mock("@/features/workflows/workflows-repository", async (original) => ({
    ...(await original<
        typeof import("@/features/workflows/workflows-repository")
    >()),
    getAuthenticatedUserId: auth.getAuthenticatedUserId,
}));

const getUser = vi.fn();
const supabase = { auth: { getUser } } as unknown as WorkflowsSupabaseClient;

/** Reads the workflow as the real preflight does, without the agent lookup. */
function readyPreflight(): PreflightResult {
    const workflow = db.workflow;
    return !workflow
        ? { status: "not_found", message: "gone" }
        : { status: "ready", definition: workflow.definition as never, revision: workflow.revision };
}
function defaultPreflight(
    _supabase: unknown,
    workflowId: string,
    expectedRevision: number,
): PreflightResult {
    const workflow = db.workflow;
    if (!workflow || workflow.id !== workflowId) {
        return { status: "not_found", message: "gone" };
    }
    if (workflow.revision !== expectedRevision) {
        return { status: "conflict", message: "changed" };
    }
    return readyPreflight();
}

const unhandled: unknown[] = [];
const onUnhandled = (reason: unknown) => unhandled.push(reason);

beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, "error").mockImplementation(() => {});
    db.workflow = { id: WORKFLOW_ID, revision: 1, definition: linear };
    db.runs = [];
    db.calls = { append: 0, cancelState: 0, snapshot: 0, start: 0, claim: 0 };
    db.claimFault = null;
    db.presented = [];
    db.claimKeys = [];
    db.failAppendAt = null;
    db.appendError = null;
    db.failSnapshot = null;
    db.snapshotOverride = null;
    db.afterStart = null;
    db.startFault = null;
    watchFault.error = null;
    getUser.mockReset();
    repository.requestWorkflowRunCancel.mockReset();
    repository.markWorkflowRunInterrupted.mockReset();
    auth.getAuthenticatedUserId.mockReset().mockResolvedValue(USER_ID);
    preflight.run.mockReset().mockImplementation(async (...args) =>
        defaultPreflight(...(args as [unknown, string, number])),
    );
    unhandled.length = 0;
    process.on("unhandledRejection", onUnhandled);
});

afterEach(async () => {
    await vi.advanceTimersByTimeAsync(0);
    process.off("unhandledRejection", onUnhandled);
    expect(unhandled).toEqual([]);
    // Neither the watcher nor the timeout may outlive its execution.
    expect(vi.getTimerCount()).toBe(0);
    // Recovery and cancellation requests are never made by an execution.
    expect(repository.requestWorkflowRunCancel).not.toHaveBeenCalled();
    expect(repository.markWorkflowRunInterrupted).not.toHaveBeenCalled();
    expect(getUser).not.toHaveBeenCalled();
    vi.useRealTimers();
    vi.restoreAllMocks();
});

const params = (
    override: Partial<StartWorkflowExecutionParams> = {},
): StartWorkflowExecutionParams => ({
    workflowId: WORKFLOW_ID,
    expectedRevision: 1,
    input: "hi",
    idempotencyKey: KEY,
    ...override,
});

const settle = () => vi.advanceTimersByTimeAsync(0);

async function launch(
    override: Partial<StartWorkflowExecutionParams> = {},
    options: Partial<Parameters<typeof startWorkflowExecution>[1]> = {},
) {
    return startWorkflowExecution(params(override), { supabase, ...options });
}

/** Starts a run and waits for it to finish. */
async function execute(
    options: Partial<Parameters<typeof startWorkflowExecution>[1]> = {},
    override: Partial<StartWorkflowExecutionParams> = {},
) {
    const started = await launch(override, options);
    if (started.status !== "started") {
        throw new Error(`Expected a started run, got ${started.status}.`);
    }
    return { started, completion: await started.completion };
}

type Started = Extract<StartWorkflowExecutionResult, { status: "started" }>;

/** A handler that waits until the test lets it go. */
function gate() {
    let release: (result: HandlerResult) => void = () => {};
    let called = false;
    const handler = vi.fn(
        () =>
            new Promise<HandlerResult>((resolve) => {
                called = true;
                release = resolve;
            }),
    );
    return {
        handler,
        release: (output = "late") => release({ output }),
        called: () => called,
    };
}

const handlersWith = (agent: ReturnType<typeof fakeHandlers>["agent"]) => ({
    ...fakeHandlers(),
    agent,
});

const stored = (index = 0) => db.runs[index];
const types = (run: DbRun) =>
    (run.events as WorkflowEvent[]).map((event) =>
        "nodeId" in event ? `${event.type}:${event.nodeId}` : event.type,
    );

describe("a successful run", () => {
    it("executes the saved workflow with the stub handlers and stores every event in order", async () => {
        const { started, completion } = await execute();

        expect(completion).toEqual({ status: "succeeded", runId: started.runId });
        const run = stored();
        expect(run.status).toBe("succeeded");
        expect(types(run)).toEqual([
            "run.started",
            "node.started:in",
            "node.completed:in",
            "node.started:ai",
            "node.completed:ai",
            "node.started:up",
            "node.completed:up",
            "node.started:out",
            "node.completed:out",
            "run.succeeded",
        ]);
        expect(
            (run.events as WorkflowEvent[]).map((event) => event.seq),
        ).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
        // The stub agent and the simulated tool did the work.
        expect(replayEvents(run.events)).toMatchObject({
            status: "succeeded",
            outputs: [
                {
                    nodeId: "out",
                    output: `${STUB_AGENT_PREFIX}hi`.toUpperCase(),
                },
            ],
        });
    });

    it("returns the run ID before the run has finished", async () => {
        const hold = gate();
        const started = (await launch(
            {},
            { handlers: handlersWith(hold.handler) },
        )) as Started;
        expect(started.status).toBe("started");
        await settle();
        expect(stored().status).toBe("running");

        hold.release();
        await expect(started.completion).resolves.toMatchObject({
            status: "succeeded",
        });
    });

    it("resolves the same way for a branching workflow", async () => {
        db.workflow = { id: WORKFLOW_ID, revision: 1, definition: branching };
        const { completion } = await execute({}, { input: "urgent" });
        expect(completion.status).toBe("succeeded");
        expect(replayEvents(stored().events).status).toBe("succeeded");
        expect(types(stored())).toContain("node.skipped:e-no");
    });

    it("authenticates once, however many events and polls follow", async () => {
        const hold = gate();
        const started = (await launch(
            {},
            { handlers: handlersWith(hold.handler) },
        )) as Started;
        await vi.advanceTimersByTimeAsync(20_000);
        // Ten polls of the watcher, one every two seconds, and one check for a
        // requested pause before each of the two nodes that started.
        expect(db.calls.cancelState).toBe(10 + 2);
        hold.release();
        await started.completion;

        expect(db.calls.append).toBe(10);
        expect(auth.getAuthenticatedUserId).toHaveBeenCalledTimes(1);
        expect(auth.getAuthenticatedUserId).toHaveBeenCalledWith(supabase);
    });

    it("keeps no timer once finished, and does not poll afterwards", async () => {
        await execute();
        expect(vi.getTimerCount()).toBe(0);
        const polls = db.calls.cancelState;
        await vi.advanceTimersByTimeAsync(WORKFLOW_RUN_TIMEOUT_MS * 2);
        expect(db.calls.cancelState).toBe(polls);
    });

    it("polls no more than needed: not at all for a quick run", async () => {
        await execute();
        // Only the pause check before each of the four nodes: the watcher
        // never had time to poll.
        expect(db.calls.cancelState).toBe(4);
    });
});

describe("the lease", () => {
    it("claims the run before anything is written, and writes every event with that lease", async () => {
        const { started, completion } = await execute();

        expect(completion).toEqual({ status: "succeeded", runId: started.runId });
        expect(db.calls.claim).toBe(1);
        expect(db.claimKeys[0]).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4/);
        expect(db.presented).toHaveLength(db.calls.append);
        expect(new Set(db.presented).size).toBe(1);
        // Nothing the executor reports or logs carries the token.
        const token = WorkflowRunLease.tokenOf(db.presented[0]);
        expect(JSON.stringify(completion)).not.toContain(token);
        expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain(token);
    });

    it("runs nothing when the claim is refused, and says why", async () => {
        db.claimFault = "lease_held";
        const agent = vi.fn(fakeHandlers().agent);
        const { completion } = await execute({ handlers: handlersWith(agent) });

        expect(completion).toMatchObject({
            status: "persistence_failed",
            stage: "claim",
            cause: "lease_held",
            lastConfirmedSeq: 0,
        });
        expect(agent).not.toHaveBeenCalled();
        expect(db.calls.append).toBe(0);
    });

    it("asks again once with the same key when a claim got no answer, and then gives up", async () => {
        db.claimFault = "query_failed";
        const { completion } = await execute();

        expect(completion).toMatchObject({ status: "persistence_failed", stage: "claim" });
        expect(db.calls.claim).toBe(2);
        expect(db.claimKeys[0]).toBe(db.claimKeys[1]);
    });

    it("stops writing as soon as the database says the lease is not its own", async () => {
        const hold = gate();
        const started = (await launch(
            {},
            { handlers: handlersWith(hold.handler) },
        )) as Started;
        await vi.advanceTimersByTimeAsync(0);
        // Another executor claims the run.
        stored().token = crypto.randomUUID();
        const written = db.calls.append;
        hold.release();

        expect(await started.completion).toMatchObject({
            status: "lease_lost",
            runId: started.runId,
        });
        // One refused attempt, and nothing after it.
        expect(db.calls.append).toBe(written + 1);
        expect(stored().events).toHaveLength(written);
    });
});

describe("the persisted snapshot", () => {
    it("is what runs, not what the check returned or what was edited since", async () => {
        const other = definition(
            [node("x-in", "input"), node("x-out", "output")],
            [edge("x-in", "x-out")],
        );
        preflight.run.mockResolvedValue({
            status: "ready",
            definition: other,
            revision: 1,
        });
        // The workflow is edited after the run was created.
        db.afterStart = () => {
            db.workflow = { id: WORKFLOW_ID, revision: 2, definition: other };
        };
        const { completion } = await execute({}, { input: "keep" });

        expect(completion.status).toBe("succeeded");
        const [first] = stored().events as WorkflowEvent[];
        expect(first).toMatchObject({
            type: "run.started",
            payload: { input: "keep", nodeIds: ["in", "ai", "up", "out"] },
        });
    });

    it("takes its input from the run, too", async () => {
        db.snapshotOverride = (run) => ({ ...run, input: "from the database" });
        await execute({}, { input: "from the caller" });
        expect(stored().events[0]).toMatchObject({
            payload: { input: "from the database" },
        });
    });
});

describe("requests that do not start a run", () => {
    it.each<[string, unknown, string]>([
        ["a non-text input", 42, "invalid_input"],
        ["an input that is too long", "a".repeat(16_001), "invalid_input"],
        ["an input with a NUL", "a\0b", "invalid_input"],
    ])("rejects %s before touching the database", async (_name, input, status) => {
        const result = await launch({ input });
        expect(result.status).toBe(status);
        expect(result).toMatchObject({ issues: [{ code: expect.any(String) }] });
        expect(auth.getAuthenticatedUserId).not.toHaveBeenCalled();
        expect(preflight.run).not.toHaveBeenCalled();
        expect(db.runs).toHaveLength(0);
    });

    it("names the issue of an oversized input", async () => {
        expect(await launch({ input: "a".repeat(16_001) })).toMatchObject({
            status: "invalid_input",
            issues: [{ code: "input_too_long" }],
        });
    });

    it("answers not_found for a malformed workflow ID, without a lookup", async () => {
        expect(await launch({ workflowId: "x" })).toMatchObject({
            status: "not_found",
        });
        expect(auth.getAuthenticatedUserId).not.toHaveBeenCalled();
    });

    it.each<[string, Partial<StartWorkflowExecutionParams>]>([
        ["a malformed key", { idempotencyKey: "x" }],
        ["revision 0", { expectedRevision: 0 }],
        ["a fractional revision", { expectedRevision: 1.5 }],
    ])("answers error for %s, without a lookup", async (_name, override) => {
        expect(await launch(override)).toMatchObject({ status: "error" });
        expect(auth.getAuthenticatedUserId).not.toHaveBeenCalled();
    });

    it("does not start for a caller that has already given up", async () => {
        const controller = new AbortController();
        controller.abort();
        expect(await launch({}, { signal: controller.signal })).toMatchObject({
            status: "error",
        });
        expect(db.runs).toHaveLength(0);
    });

    it("reports a session that is gone, and goes no further", async () => {
        auth.getAuthenticatedUserId.mockRejectedValue(
            new WorkflowRepositoryError("unauthenticated", "no session"),
        );
        expect(await launch()).toMatchObject({ status: "unauthenticated" });
        expect(preflight.run).not.toHaveBeenCalled();
        expect(db.runs).toHaveLength(0);
    });

    it("reports a failing session lookup as an error", async () => {
        auth.getAuthenticatedUserId.mockRejectedValue(
            new WorkflowRepositoryError("query_failed", "down"),
        );
        expect(await launch()).toMatchObject({ status: "error" });
    });

    it.each([
        ["unauthenticated"],
        ["error"],
    ] as const)("passes on a %s check without starting", async (status) => {
        preflight.run.mockResolvedValue({ status, message: "m" });
        expect(await launch()).toMatchObject({ status });
        expect(db.calls.start).toBe(0);
    });

    it("never creates a run for an agent that is missing or inactive", async () => {
        const issues = [
            {
                code: "agent_inactive" as const,
                nodeId: "ai",
                message: "inactive",
            },
        ];
        preflight.run.mockResolvedValue({ status: "not_ready", issues });
        expect(await launch()).toEqual({ status: "not_ready", issues });
        expect(db.calls.start).toBe(0);
        expect(db.runs).toHaveLength(0);
    });

    it("never creates a run for a workflow that is not ready", async () => {
        const unfinished = definition([node("in", "input")], []);
        db.workflow = { id: WORKFLOW_ID, revision: 1, definition: unfinished };
        const readiness = checkReadiness(unfinished);
        preflight.run.mockResolvedValue({
            status: "not_ready",
            issues: readiness.ready ? [] : readiness.issues,
        });
        const result = await launch();
        expect(result.status).toBe("not_ready");
        expect(db.runs).toHaveLength(0);
    });

    it("reports a stale revision as a conflict without creating a run", async () => {
        db.workflow = { id: WORKFLOW_ID, revision: 2, definition: linear };
        expect(await launch()).toMatchObject({ status: "conflict" });
        expect(db.runs).toHaveLength(0);
    });

    it("reports a revision that moved after the check as a conflict", async () => {
        preflight.run.mockImplementation(async () => {
            const result = readyPreflight();
            db.workflow = { id: WORKFLOW_ID, revision: 2, definition: linear };
            return result;
        });
        expect(await launch()).toMatchObject({ status: "conflict" });
        expect(db.runs).toHaveLength(0);
    });

    it("reports a deleted workflow", async () => {
        db.workflow = null;
        expect(await launch()).toMatchObject({ status: "not_found" });
    });

    it("reports a start that fails as an error, and executes nothing", async () => {
        const handlers = fakeHandlers();
        db.afterStart = () => {
            throw new TypeError("secret detail");
        };
        const result = await launch({}, { handlers });
        expect(result).toMatchObject({ status: "error" });
        expect(JSON.stringify(result)).not.toContain("secret");
        expect(handlers.agent).not.toHaveBeenCalled();
    });
});

describe("already running", () => {
    it("refuses a second run of a workflow, and executes nothing for it", async () => {
        const hold = gate();
        const first = (await launch(
            {},
            { handlers: handlersWith(hold.handler) },
        )) as Started;
        await settle();

        const handlers = fakeHandlers();
        const second = await launch(
            { idempotencyKey: "f2222222-2222-4222-8222-222222222222" },
            { handlers },
        );
        expect(second).toMatchObject({ status: "already_running" });
        expect(handlers.agent).not.toHaveBeenCalled();
        expect(db.runs).toHaveLength(1);

        hold.release();
        await first.completion;
    });

    it("allows a new run once the first has ended", async () => {
        await execute();
        const second = await execute(
            {},
            { idempotencyKey: "f2222222-2222-4222-8222-222222222222" },
        );
        expect(second.completion.status).toBe("succeeded");
        expect(db.runs).toHaveLength(2);
    });
});

describe("idempotency", () => {
    it("returns the original run for a repeated key, and runs nothing again", async () => {
        const first = await execute();
        const events = structuredClone(stored().events);
        const handlers = fakeHandlers();

        const again = await launch({}, { handlers });
        expect(again).toEqual({
            status: "existing",
            runId: first.started.runId,
            runStatus: "succeeded",
        });
        expect(handlers.agent).not.toHaveBeenCalled();
        expect(db.runs).toHaveLength(1);
        expect(stored().events).toEqual(events);
    });

    it("still finds the run after the workflow was edited", async () => {
        const first = await execute();
        db.workflow = { id: WORKFLOW_ID, revision: 2, definition: linear };
        expect(await launch()).toMatchObject({
            status: "existing",
            runId: first.started.runId,
        });
    });

    it("still finds the run after the workflow was deleted", async () => {
        const first = await execute();
        db.workflow = null;
        expect(await launch()).toMatchObject({
            status: "existing",
            runId: first.started.runId,
        });
    });

    it("answers a retry while the run is still going without running it twice", async () => {
        const hold = gate();
        const first = (await launch(
            {},
            { handlers: handlersWith(hold.handler) },
        )) as Started;
        await settle();

        const handlers = fakeHandlers();
        expect(await launch({}, { handlers })).toEqual({
            status: "existing",
            runId: first.runId,
            runStatus: "running",
        });
        expect(handlers.agent).not.toHaveBeenCalled();
        hold.release();
        await first.completion;
    });

    it("lets only one of two simultaneous requests execute", async () => {
        const handlers = fakeHandlers();
        const results = await Promise.all([
            launch({}, { handlers }),
            launch({}, { handlers }),
        ]);
        expect(results.map((result) => result.status).sort()).toEqual([
            "existing",
            "started",
        ]);
        const started = results.find(
            (result): result is Started => result.status === "started",
        );
        await started?.completion;
        expect(handlers.agent).toHaveBeenCalledTimes(1);
        expect(db.runs).toHaveLength(1);
    });

    it("does not rerun an interrupted run", async () => {
        const first = await execute();
        // As if recovery had failed the run in the meantime.
        stored().status = "failed";
        const handlers = fakeHandlers();
        expect(await launch({}, { handlers })).toEqual({
            status: "existing",
            runId: first.started.runId,
            runStatus: "failed",
        });
        expect(handlers.agent).not.toHaveBeenCalled();
    });
});

describe("a failing node", () => {
    it("stores the failure and the end of the run", async () => {
        const { started, completion } = await execute({
            handlers: handlersWith(
                vi.fn(async () => {
                    throw new NodeExecutionError("PROVIDER_DOWN", "Try later.");
                }),
            ),
        });
        expect(completion).toEqual({
            status: "failed",
            runId: started.runId,
            failure: {
                nodeId: "ai",
                error: { code: "PROVIDER_DOWN", message: "Try later." },
            },
        });
        expect(stored().status).toBe("failed");
        expect(types(stored())).toEqual([
            "run.started",
            "node.started:in",
            "node.completed:in",
            "node.started:ai",
            "node.failed:ai",
            "node.skipped:up",
            "node.skipped:out",
            "run.failed",
        ]);
        expect(replayEvents(stored().events).status).toBe("failed");
    });

    it("keeps the details of an unexpected error out of the history", async () => {
        const { completion } = await execute({
            handlers: handlersWith(
                vi.fn(async () => {
                    throw new Error("api key sk-secret");
                }),
            ),
        });
        expect(completion).toMatchObject({
            status: "failed",
            failure: { error: { code: "NODE_FAILED" } },
        });
        expect(JSON.stringify(stored().events)).not.toContain("secret");
    });
});

describe("cancellation requested in the database", () => {
    it("is noticed by the watcher and ends the run as cancelled", async () => {
        const hold = gate();
        const started = (await launch(
            {},
            { handlers: handlersWith(hold.handler) },
        )) as Started;
        await settle();
        expect(hold.called()).toBe(true);

        stored().cancelRequestedAt = "2026-01-01T00:00:00.000Z";
        await vi.advanceTimersByTimeAsync(1_999);
        expect(stored().status).toBe("running");
        await vi.advanceTimersByTimeAsync(1);

        await expect(started.completion).resolves.toMatchObject({
            status: "cancelled",
            runId: started.runId,
            failure: { nodeId: "ai", error: { code: "RUN_CANCELLED" } },
        });
        expect(stored().status).toBe("cancelled");
        expect(types(stored()).slice(-4)).toEqual([
            "node.failed:ai",
            "node.skipped:up",
            "node.skipped:out",
            "run.failed",
        ]);
        // The late result of the handler changes nothing.
        hold.release("too late");
        await settle();
        expect(stored().events.at(-1)).toMatchObject({ type: "run.failed" });
    });

    it("stops polling once the run is over", async () => {
        const hold = gate();
        const started = (await launch(
            {},
            { handlers: handlersWith(hold.handler) },
        )) as Started;
        await settle();
        stored().cancelRequestedAt = "2026-01-01T00:00:00.000Z";
        await vi.advanceTimersByTimeAsync(2_000);
        await started.completion;

        const polls = db.calls.cancelState;
        await vi.advanceTimersByTimeAsync(60_000);
        expect(db.calls.cancelState).toBe(polls);
    });

    it("honours another poll interval", async () => {
        const hold = gate();
        const started = (await launch(
            {},
            { handlers: handlersWith(hold.handler), cancelPollIntervalMs: 250 },
        )) as Started;
        await settle();
        stored().cancelRequestedAt = "2026-01-01T00:00:00.000Z";
        await vi.advanceTimersByTimeAsync(250);
        await expect(started.completion).resolves.toMatchObject({
            status: "cancelled",
        });
    });

    it("leaves a run that finished before the request as succeeded", async () => {
        const { completion } = await execute();
        stored().cancelRequestedAt = "2026-01-01T00:00:00.000Z";
        expect(completion.status).toBe("succeeded");
        expect(stored().status).toBe("succeeded");
    });
});

describe("the caller giving up", () => {
    it("stops the run, which the database records as failed, not cancelled", async () => {
        const controller = new AbortController();
        const hold = gate();
        const started = (await launch(
            {},
            { handlers: handlersWith(hold.handler), signal: controller.signal },
        )) as Started;
        await settle();

        controller.abort();
        await expect(started.completion).resolves.toMatchObject({
            status: "failed",
            failure: { nodeId: "ai", error: { code: "RUN_CANCELLED" } },
        });
        expect(stored().status).toBe("failed");
        expect(stored().cancelRequestedAt).toBeNull();
        expect(replayEvents(stored().events).status).toBe("failed");
    });

    it.each<[string, unknown]>([
        ["a TimeoutError", new DOMException("late", "TimeoutError")],
        ["an object named TimeoutError", { name: "TimeoutError" }],
        ["an ordinary reason", new Error("navigated away")],
        ["no reason", undefined],
    ])("records an abort with %s as RUN_CANCELLED", async (_name, reason) => {
        const controller = new AbortController();
        const hold = gate();
        const started = (await launch(
            {},
            { handlers: handlersWith(hold.handler), signal: controller.signal },
        )) as Started;
        await settle();

        controller.abort(reason);
        const completion = await started.completion;
        expect(completion).toMatchObject({
            status: "failed",
            failure: { error: { code: "RUN_CANCELLED" } },
        });
        expect(stored().status).toBe("failed");
        expect(stored().cancelRequestedAt).toBeNull();
    });

    it("removes its listener from the caller's signal when done", async () => {
        const controller = new AbortController();
        const remove = vi.spyOn(controller.signal, "removeEventListener");
        await execute({ signal: controller.signal });
        expect(remove).toHaveBeenCalledWith("abort", expect.any(Function));
    });

    it("stops a run that is already over its first node", async () => {
        const controller = new AbortController();
        const handlers = fakeHandlers();
        handlers.agent.mockImplementation(async ({ input }) => {
            controller.abort();
            return { output: input };
        });
        const { completion } = await execute({
            handlers,
            signal: controller.signal,
        });
        expect(completion).toMatchObject({ status: "failed" });
        expect(handlers.tool).not.toHaveBeenCalled();
    });
});

describe("the time limit", () => {
    it("is 240 seconds by default", async () => {
        expect(WORKFLOW_RUN_TIMEOUT_MS).toBe(240_000);
        const hold = gate();
        const started = (await launch(
            {},
            { handlers: handlersWith(hold.handler) },
        )) as Started;
        let done: WorkflowRunCompletion | undefined;
        void started.completion.then((value) => (done = value));

        await vi.advanceTimersByTimeAsync(239_999);
        expect(done).toBeUndefined();
        await vi.advanceTimersByTimeAsync(1);
        expect(done).toMatchObject({
            status: "timed_out",
            failure: { nodeId: "ai", error: { code: "RUN_TIMEOUT" } },
        });
    });

    it("ends the run as failed with RUN_TIMEOUT", async () => {
        const hold = gate();
        const started = (await launch(
            {},
            { handlers: handlersWith(hold.handler), timeoutMs: 1_000 },
        )) as Started;
        await vi.advanceTimersByTimeAsync(1_000);
        await expect(started.completion).resolves.toMatchObject({
            status: "timed_out",
        });
        expect(stored().status).toBe("failed");
        expect(stored().events.at(-1)).toMatchObject({
            type: "run.failed",
            payload: { error: { code: "RUN_TIMEOUT" } },
        });
    });

    it("is what produces RUN_TIMEOUT, when the caller's signal is quiet", async () => {
        const controller = new AbortController();
        const hold = gate();
        const started = (await launch(
            {},
            {
                handlers: handlersWith(hold.handler),
                signal: controller.signal,
                timeoutMs: 1_000,
            },
        )) as Started;
        await vi.advanceTimersByTimeAsync(1_000);
        await expect(started.completion).resolves.toMatchObject({
            status: "timed_out",
        });
    });

    it("loses to a caller abort that came first, whatever its reason", async () => {
        const controller = new AbortController();
        const hold = gate();
        const started = (await launch(
            {},
            {
                handlers: handlersWith(hold.handler),
                signal: controller.signal,
                timeoutMs: 1_000,
            },
        )) as Started;
        await settle();

        controller.abort(new DOMException("late", "TimeoutError"));
        // The timer fires before the engine has reacted to the abort.
        vi.advanceTimersByTime(1_000);
        await expect(started.completion).resolves.toMatchObject({
            status: "failed",
            failure: { error: { code: "RUN_CANCELLED" } },
        });
    });

    it("beats a caller abort that came after it", async () => {
        const controller = new AbortController();
        const hold = gate();
        const started = (await launch(
            {},
            {
                handlers: handlersWith(hold.handler),
                signal: controller.signal,
                timeoutMs: 1_000,
            },
        )) as Started;
        await settle();

        vi.advanceTimersByTime(1_000);
        controller.abort(new Error("too late"));
        await expect(started.completion).resolves.toMatchObject({
            status: "timed_out",
            failure: { error: { code: "RUN_TIMEOUT" } },
        });
        expect(stored().status).toBe("failed");
    });

    it("beats a cancellation request that arrives later", async () => {
        const hold = gate();
        const started = (await launch(
            {},
            {
                handlers: handlersWith(hold.handler),
                timeoutMs: 1_000,
                cancelPollIntervalMs: 5_000,
            },
        )) as Started;
        await vi.advanceTimersByTimeAsync(1_000);
        stored().cancelRequestedAt = "2026-01-01T00:00:00.000Z";
        await expect(started.completion).resolves.toMatchObject({
            status: "timed_out",
        });
        expect(stored().status).toBe("failed");
    });

    it("is cancelled by an earlier request, and the timer is cleared", async () => {
        const hold = gate();
        const started = (await launch(
            {},
            { handlers: handlersWith(hold.handler), timeoutMs: 60_000 },
        )) as Started;
        await settle();
        stored().cancelRequestedAt = "2026-01-01T00:00:00.000Z";
        await vi.advanceTimersByTimeAsync(2_000);
        await expect(started.completion).resolves.toMatchObject({
            status: "cancelled",
        });
        expect(vi.getTimerCount()).toBe(0);
    });

    it("does not fire after a run that finished in time", async () => {
        await execute({ timeoutMs: 1_000 });
        expect(vi.getTimerCount()).toBe(0);
        await vi.advanceTimersByTimeAsync(10_000);
        expect(stored().events.at(-1)).toMatchObject({ type: "run.succeeded" });
    });
});

describe("events that cannot be stored", () => {
    it("stops the run without retrying, and leaves it unfinished", async () => {
        db.failAppendAt = { seq: 4, afterCommit: false };
        const handlers = fakeHandlers();
        const { started, completion } = await execute({ handlers });

        expect(completion).toEqual({
            status: "persistence_failed",
            runId: started.runId,
            stage: "append",
            cause: "query_failed",
            lastConfirmedSeq: 3,
            message: expect.any(String),
        });
        // Event 4 was tried once. No handler ran for the node it announced.
        expect(db.calls.append).toBe(4);
        expect(handlers.agent).not.toHaveBeenCalled();
        expect(handlers.tool).not.toHaveBeenCalled();
        expect(stored().status).toBe("running");
        expect(stored().lastSeq).toBe(3);
        expect(replayEvents(stored().events).status).toBe("running");
    });

    it("stores no end for the run, and invents none", async () => {
        db.failAppendAt = { seq: 10, afterCommit: false };
        const { completion } = await execute();
        expect(completion).toMatchObject({
            status: "persistence_failed",
            lastConfirmedSeq: 9,
        });
        expect(types(stored())).not.toContain("run.succeeded");
        expect(types(stored())).not.toContain("run.failed");
        expect(stored().status).toBe("running");
    });

    it("keeps the last confirmed event when a failure is ambiguous", async () => {
        // The database stored event 4, but the answer never arrived.
        db.failAppendAt = { seq: 4, afterCommit: true };
        const handlers = fakeHandlers();
        const { completion } = await execute({ handlers });

        expect(completion).toMatchObject({
            status: "persistence_failed",
            stage: "append",
            lastConfirmedSeq: 3,
        });
        expect(stored().lastSeq).toBe(4);
        expect(db.calls.append).toBe(4);
        expect(handlers.agent).not.toHaveBeenCalled();
        expect(stored().status).toBe("running");
    });

    it.each<WorkflowRunErrorKind>([
        "run_ended",
        "out_of_sequence",
        "limit_exceeded",
        "invalid_event",
    ])("reports the cause %s", async (kind) => {
        const { WorkflowRunRepositoryError } = await import(
            "@/features/workflows/workflows-runs-repository"
        );
        db.failAppendAt = { seq: 2, afterCommit: false };
        db.appendError = new WorkflowRunRepositoryError(kind, kind);
        const { completion } = await execute();
        expect(completion).toMatchObject({
            status: "persistence_failed",
            cause: kind,
            lastConfirmedSeq: 1,
        });
        expect(db.calls.append).toBe(2);
    });

    it("stops when the run was ended elsewhere while it worked", async () => {
        const hold = gate();
        const started = (await launch(
            {},
            { handlers: handlersWith(hold.handler) },
        )) as Started;
        await settle();
        // As if recovery had failed the run while it waited.
        stored().status = "failed";
        hold.release();

        await expect(started.completion).resolves.toMatchObject({
            status: "persistence_failed",
            cause: "run_ended",
        });
        expect(db.calls.append).toBe(5);
    });

    it("treats an error that is not the repository's as unexpected", async () => {
        db.failAppendAt = { seq: 2, afterCommit: false };
        db.appendError = new TypeError("secret detail");
        const { completion } = await execute();
        expect(completion).toMatchObject({
            status: "persistence_failed",
            cause: "unexpected",
        });
        expect(JSON.stringify(completion)).not.toContain("secret");
    });

    it("logs the stage and cause only", async () => {
        db.failAppendAt = { seq: 2, afterCommit: false };
        db.appendError = new TypeError("secret detail");
        await execute();
        expect(vi.mocked(console.error).mock.calls).toEqual([
            ["Workflow run execution failed (stage: append, cause: unexpected)."],
        ]);
    });

    it("cleans up the watcher and the timer", async () => {
        db.failAppendAt = { seq: 3, afterCommit: false };
        await execute();
        expect(vi.getTimerCount()).toBe(0);
        const polls = db.calls.cancelState;
        await vi.advanceTimersByTimeAsync(WORKFLOW_RUN_TIMEOUT_MS * 2);
        expect(db.calls.cancelState).toBe(polls);
    });
});

describe("a snapshot that cannot be used", () => {
    it.each<[string, () => void]>([
        ["a failing read", () => {
            db.failSnapshot = new TypeError("secret detail");
        }],
        ["a missing run", () => {
            db.snapshotOverride = () => null as never;
        }],
    ])("does not execute anything after %s", async (_name, arrange) => {
        arrange();
        const handlers = fakeHandlers();
        const { started, completion } = await execute({ handlers });
        expect(completion).toMatchObject({
            status: "persistence_failed",
            runId: started.runId,
            stage: "snapshot",
            lastConfirmedSeq: 0,
        });
        expect(handlers.agent).not.toHaveBeenCalled();
        expect(db.calls.append).toBe(0);
        expect(stored().events).toEqual([]);
        expect(JSON.stringify(completion)).not.toContain("secret");
    });

    it.each<[string, (run: DbRun) => DbRun, string]>([
        ["already ended", (run) => ({ ...run, status: "failed" }), "run_ended"],
        ["already holding events", (run) => ({ ...run, lastSeq: 2 }), "out_of_sequence"],
    ])("refuses a run that is %s", async (_name, change, cause) => {
        db.snapshotOverride = change;
        const handlers = fakeHandlers();
        const { completion } = await execute({ handlers });
        expect(completion).toMatchObject({ status: "persistence_failed", cause });
        expect(handlers.agent).not.toHaveBeenCalled();
        expect(db.calls.append).toBe(0);
    });

    it("leaves a run the engine refuses, and invents no event", async () => {
        db.snapshotOverride = (run) => ({
            ...run,
            definition: definition([node("only", "input")], []),
        });
        const { completion } = await execute();
        expect(completion).toMatchObject({
            status: "persistence_failed",
            stage: "engine",
            cause: "engine_rejected",
            lastConfirmedSeq: 0,
        });
        expect(db.calls.append).toBe(0);
        expect(stored().status).toBe("running");
    });
});

describe("the completion promise", () => {
    it("resolves, and never rejects, whatever fails", async () => {
        const faults: (() => void)[] = [
            () => (db.failSnapshot = new Error("snapshot")),
            () => {
                db.failAppendAt = { seq: 1, afterCommit: false };
                db.appendError = new RangeError("append");
            },
        ];
        for (const [index, arrange] of faults.entries()) {
            db.runs = [];
            db.failSnapshot = null;
            db.failAppendAt = null;
            arrange();
            const started = (await launch({
                idempotencyKey: `f${index}000000-1111-4111-8111-111111111111`,
            })) as Started;
            await expect(started.completion).resolves.toMatchObject({
                status: "persistence_failed",
            });
        }
    });

    it("resolves for a handler that throws synchronously", async () => {
        const { completion } = await execute({
            handlers: handlersWith(
                vi.fn(() => {
                    throw new Error("boom");
                }),
            ),
        });
        expect(completion.status).toBe("failed");
    });

    it("resolves for a handler that returns nonsense", async () => {
        const { completion } = await execute({
            handlers: handlersWith(
                vi.fn(async () => ({ output: 1 }) as unknown as HandlerResult),
            ),
        });
        expect(completion).toMatchObject({
            status: "failed",
            failure: { error: { code: "INVALID_OUTPUT" } },
        });
    });
});

describe("executor option validation", () => {
    it("keeps the default and maximum inside the function limit", () => {
        expect(WORKFLOW_RUN_TIMEOUT_MS).toBe(240 * 1000);
        expect(WORKFLOW_RUN_MAX_TIMEOUT_MS).toBe(270 * 1000);
        expect(WORKFLOW_RUN_TIMEOUT_MS).toBeLessThanOrEqual(
            WORKFLOW_RUN_MAX_TIMEOUT_MS,
        );
        // At least 30 seconds remain for terminal persistence and cleanup.
        expect(
            WORKFLOW_RUN_FUNCTION_LIMIT_MS - WORKFLOW_RUN_MAX_TIMEOUT_MS,
        ).toBeGreaterThanOrEqual(30_000);
    });

    it("declares a route maxDuration equal to the function limit", async () => {
        const source = await readFile(
            "src/app/api/workflows/[id]/runs/route.ts",
            "utf8",
        );
        expect(source).toMatch(
            new RegExp(
                `^export const maxDuration = ${WORKFLOW_RUN_FUNCTION_LIMIT_MS / 1000};$`,
                "m",
            ),
        );
    });

    it.each([
        ["NaN", Number.NaN],
        ["Infinity", Number.POSITIVE_INFINITY],
        ["-Infinity", Number.NEGATIVE_INFINITY],
        ["zero", 0],
        ["negative zero", -0],
        ["negative", -1],
        ["fractional", 1.5],
        ["above the maximum", WORKFLOW_RUN_MAX_TIMEOUT_MS + 1],
        ["the function limit", WORKFLOW_RUN_FUNCTION_LIMIT_MS],
        ["the former ten-minute maximum", 10 * 60 * 1000],
        ["the 15-minute threshold", 15 * 60 * 1000],
        ["beyond setTimeout", 2 ** 31],
        ["unsafe", Number.MAX_SAFE_INTEGER + 2],
        ["a string", "1000" as unknown as number],
        ["null", null as unknown as number],
    ])("refuses a timeout of %s before creating a run", async (_name, timeoutMs) => {
        const handlers = fakeHandlers();

        const result = await launch({}, { timeoutMs, handlers });

        expect(result).toMatchObject({ status: "error" });
        expect(db.runs).toHaveLength(0);
        expect(db.calls.start).toBe(0);
        expect(handlers.agent).not.toHaveBeenCalled();
    });

    it.each([
        ["NaN", Number.NaN],
        ["zero", 0],
        ["negative", -5],
        ["Infinity", Number.POSITIVE_INFINITY],
        ["fractional", 0.5],
        ["too slow", WORKFLOW_RUN_MAX_POLL_INTERVAL_MS + 1],
    ])("refuses a cancellation poll interval of %s", async (_name, interval) => {
        const result = await launch({}, { cancelPollIntervalMs: interval });

        expect(result).toMatchObject({ status: "error" });
        expect(db.runs).toHaveLength(0);
    });

    it("accepts the smallest and the largest timeout", async () => {
        expect((await execute({ timeoutMs: 1 })).completion.status).toMatch(
            /succeeded|timed_out/,
        );
        db.runs = [];
        const { completion } = await execute(
            { timeoutMs: WORKFLOW_RUN_MAX_TIMEOUT_MS },
            { idempotencyKey: "f3333333-3333-4333-8333-333333333333" },
        );
        expect(completion.status).toBe("succeeded");
    });
});

describe("the per-user rate limit", () => {
    it("reports the database's refusal and executes nothing", async () => {
        db.startFault = "rate_limited";
        const handlers = fakeHandlers();

        const result = await launch({}, { handlers });

        expect(result).toMatchObject({ status: "rate_limited" });
        expect(handlers.agent).not.toHaveBeenCalled();
        expect(db.runs).toHaveLength(0);
    });
});

describe("the per-user run limit", () => {
    it("reports the database's refusal and executes nothing", async () => {
        db.startFault = "too_many_runs";
        const handlers = fakeHandlers();

        const result = await launch({}, { handlers });

        expect(result).toMatchObject({ status: "too_many_runs" });
        expect(handlers.agent).not.toHaveBeenCalled();
        expect(db.runs).toHaveLength(0);
    });
});

describe("cleanup when setup fails", () => {
    /** A signal that counts the listeners that are added and not removed. */
    function trackedSignal() {
        const controller = new AbortController();
        const live = new Set<EventListenerOrEventListenerObject>();
        const add = controller.signal.addEventListener.bind(controller.signal);
        const remove = controller.signal.removeEventListener.bind(
            controller.signal,
        );
        vi.spyOn(controller.signal, "addEventListener").mockImplementation(
            (
                type: string,
                listener: EventListenerOrEventListenerObject,
                options?: boolean | AddEventListenerOptions,
            ) => {
                live.add(listener);
                add(type, listener, options);
            },
        );
        vi.spyOn(controller.signal, "removeEventListener").mockImplementation(
            (
                type: string,
                listener: EventListenerOrEventListenerObject,
                options?: boolean | EventListenerOptions,
            ) => {
                live.delete(listener);
                remove(type, listener, options);
            },
        );
        return { controller, live };
    }

    it("removes the caller's listener when the watcher cannot start", async () => {
        const { controller, live } = trackedSignal();
        watchFault.error = new Error("no watcher");

        const { completion } = await execute({ signal: controller.signal });

        expect(completion).toMatchObject({
            status: "persistence_failed",
            stage: "engine",
        });
        expect(live.size).toBe(0);
        // The afterEach checks that no timer survived either.
    });

    it("never leaks the watcher when the timeout timer cannot be set", async () => {
        const { controller, live } = trackedSignal();
        const original = globalThis.setTimeout;
        vi.spyOn(globalThis, "setTimeout").mockImplementation(((
            handler: never,
            delay?: number,
            ...rest: never[]
        ) => {
            if (delay === 12_345) throw new Error("no timer");
            return original(handler, delay, ...rest);
        }) as typeof setTimeout);

        const { completion } = await execute({
            signal: controller.signal,
            timeoutMs: 12_345,
        });

        expect(completion).toMatchObject({
            status: "persistence_failed",
            stage: "engine",
        });
        expect(live.size).toBe(0);
        // The watcher had scheduled its first check before the failure.
        expect(vi.getTimerCount()).toBe(0);
    });

    it("cleans up when the handler factory throws", async () => {
        const { controller, live } = trackedSignal();

        const { completion } = await execute({
            signal: controller.signal,
            handlers: () => {
                throw new Error("no handlers");
            },
        });

        expect(completion).toMatchObject({
            status: "persistence_failed",
            stage: "engine",
        });
        expect(live.size).toBe(0);
    });

    it("gives a handler factory the authenticated user and the client", async () => {
        const factory = vi.fn(() => fakeHandlers());

        await execute({ handlers: factory });

        expect(factory).toHaveBeenCalledWith({ supabase, userId: USER_ID });
    });

    it("never rejects, whatever the setup throws", async () => {
        watchFault.error = "not even an Error";

        const { completion } = await execute();

        expect(completion.status).toBe("persistence_failed");
    });

    it("removes the caller's listener after a normal run", async () => {
        const { controller, live } = trackedSignal();

        const { completion } = await execute({ signal: controller.signal });

        expect(completion.status).toBe("succeeded");
        expect(live.size).toBe(0);
    });

    it("lets the first abort win: the caller's, then a later request", async () => {
        const controller = new AbortController();
        const hold = gate();
        const started = (await launch(
            {},
            { signal: controller.signal, handlers: handlersWith(hold.handler) },
        )) as Started;
        await settle();

        controller.abort(new DOMException("timeout-like", "TimeoutError"));
        db.runs[0].cancelRequestedAt = null;
        await settle();
        const completion = await started.completion;

        // A caller's reason is never read as the run's own timeout.
        expect(completion).toMatchObject({
            status: "failed",
            failure: { error: { code: "RUN_CANCELLED" } },
        });
    });
});
