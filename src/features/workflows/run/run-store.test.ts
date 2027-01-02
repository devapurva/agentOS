import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createBuilderStore } from "@/features/workflows/builder/builder-store";
import { linear } from "@/features/workflows/engine/test-helpers";
import {
    RUN_ID,
    WORKFLOW_ID,
    events,
    nodeCompleted,
    approvalDecided,
    nodeStarted,
    nodeWaiting,
    runPaused,
    runStarted,
    runSucceeded,
    runSummary,
} from "@/features/workflows/run/fixtures";
import type {
    ApiResult,
    RunApi,
    RunSnapshot,
} from "@/features/workflows/run/run-api";
import type { RunSummary } from "@/features/workflows/run/run-data";
import {
    POLL_INTERVAL_MS,
    POLL_MAX_BACKOFF_MS,
    createRunStore,
    type RunStorage,
} from "@/features/workflows/run/run-store";

const history = events(
    runStarted("in", "ai", "out"),
    nodeStarted("in"),
    nodeCompleted("in", "hi"),
    nodeStarted("ai", "hi"),
    nodeCompleted("ai", "reply"),
    nodeStarted("out", "reply"),
    nodeCompleted("out", "reply"),
    runSucceeded(),
);

const ok = <T,>(value: T, httpStatus = 200): ApiResult<T> => ({
    kind: "ok",
    httpStatus,
    value,
});
const snapshot = (
    run: Partial<RunSummary>,
    held: typeof history,
): ApiResult<RunSnapshot> =>
    ok({ run: runSummary({ lastSeq: held.length, ...run }), events: held });
const network = { kind: "network", message: "x" } as const;
const problem = (httpStatus: number, code = "X") => ({
    kind: "problem" as const,
    problem: { httpStatus, code, issues: [] as string[] },
});

function fakeApi() {
    return {
        active: vi.fn<RunApi["active"]>().mockResolvedValue(ok({ run: null })),
        start: vi.fn<RunApi["start"]>(),
        get: vi.fn<RunApi["get"]>(),
        cancel: vi.fn<RunApi["cancel"]>(),
        recover: vi.fn<RunApi["recover"]>(),
        pause: vi.fn<RunApi["pause"]>(),
        decide: vi.fn<RunApi["decide"]>(),
        resume: vi.fn<RunApi["resume"]>(),
    };
}

function memoryStorage(initial: string | null = null) {
    let value = initial;
    return {
        get: vi.fn(() => value),
        set: vi.fn((id: string) => void (value = id)),
        clear: vi.fn(() => void (value = null)),
    } satisfies RunStorage;
}

let revision = 4;
let keys: string[];
function setup(options: { storage?: RunStorage } = {}) {
    const api = fakeApi();
    let counter = 0;
    const store = createRunStore({
        workflowId: WORKFLOW_ID,
        api,
        getRevision: () => revision,
        storage: options.storage,
        newKey: () => {
            const key = `key-${++counter}`;
            keys.push(key);
            return key;
        },
    });
    return { api, store, state: () => store.getState() };
}

/** Lets promises settle without moving the clock. */
const settle = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
    vi.useFakeTimers();
    revision = 4;
    keys = [];
});
afterEach(() => {
    vi.useRealTimers();
});

describe("starting a run", () => {
    it("sends the saved revision, a fresh key and the input", async () => {
        const { api, state } = setup();
        api.start.mockResolvedValue(ok({ runId: RUN_ID, status: "running" as const }, 202));
        api.get.mockResolvedValue(snapshot({}, history.slice(0, 1)));

        await state().start("hello");

        expect(api.start).toHaveBeenCalledWith(WORKFLOW_ID, {
            expectedRevision: 4,
            idempotencyKey: "key-1",
            input: "hello",
        });
    });

    it("refuses an invalid input without calling the server", async () => {
        const { api, state } = setup();

        await state().start("x".repeat(16_001));
        expect(state().startFailure).toMatchObject({ kind: "invalid" });
        await state().start("bad \ud800");
        expect(state().startFailure).toMatchObject({ kind: "invalid" });

        expect(api.start).not.toHaveBeenCalled();
        expect(state().phase).toBe("idle");
    });

    it("ignores a second submission while the first is in flight", async () => {
        const { api, state } = setup();
        let answer!: (value: ApiResult<{ runId: string; status: "running" }>) => void;
        api.start.mockReturnValue(new Promise((resolve) => (answer = resolve)));
        api.get.mockResolvedValue(snapshot({}, history.slice(0, 1)));

        const first = state().start("a");
        const second = state().start("a");
        const third = state().start("b");
        expect(state().phase).toBe("submitting");
        answer(ok({ runId: RUN_ID, status: "running" }, 202));
        await Promise.all([first, second, third]);

        expect(api.start).toHaveBeenCalledTimes(1);
    });

    it("watches a new run (202), and remembers it", async () => {
        const storage = memoryStorage();
        const { api, state } = setup({ storage });
        api.start.mockResolvedValue(ok({ runId: RUN_ID, status: "running" as const }, 202));
        api.get.mockResolvedValue(snapshot({}, history.slice(0, 2)));

        await state().start("hi");
        await settle();

        expect(state()).toMatchObject({
            phase: "watching",
            runId: RUN_ID,
            existing: false,
            lastSeq: 2,
        });
        expect(storage.set).toHaveBeenCalledWith(RUN_ID);
        state().dispose();
    });

    it("watches an existing run (200) the same way, and says so", async () => {
        const { api, state } = setup();
        api.start.mockResolvedValue(ok({ runId: RUN_ID, status: "succeeded" as const }, 200));
        api.get.mockResolvedValue(snapshot({ status: "succeeded" }, history));

        await state().start("hi");
        await settle();

        expect(state()).toMatchObject({ existing: true, lastSeq: 8 });
        expect(state().run?.status).toBe("succeeded");
    });

    it("shows what the server refused, and starts no polling", async () => {
        const { api, state } = setup();
        api.start.mockResolvedValue({
            kind: "problem",
            problem: { httpStatus: 503, code: "EXECUTION_DISABLED", issues: [] },
        });

        await state().start("hi");

        expect(state().startFailure).toEqual({
            kind: "refused",
            code: "EXECUTION_DISABLED",
            issues: [],
        });
        expect(state()).toMatchObject({ phase: "idle", runId: null });
        expect(api.get).not.toHaveBeenCalled();
        expect(vi.getTimerCount()).toBe(0);
    });

    it("keeps the explaining issues of a workflow that isn't ready", async () => {
        const { api, state } = setup();
        api.start.mockResolvedValue({
            kind: "problem",
            problem: { httpStatus: 422, code: "WORKFLOW_NOT_READY", issues: ["Add an output."] },
        });

        await state().start("hi");

        expect(state().startFailure?.issues).toEqual(["Add an output."]);
    });

    it("reuses the key when an attempt got no answer, so no second run is created", async () => {
        const { api, state } = setup();
        api.start.mockResolvedValueOnce(network);
        api.start.mockResolvedValueOnce(ok({ runId: RUN_ID, status: "running" as const }, 200));
        api.get.mockResolvedValue(snapshot({}, history.slice(0, 1)));

        await state().start("hi");
        expect(state().startFailure).toMatchObject({ kind: "network" });
        await state().start("hi");

        expect(api.start.mock.calls.map(([, request]) => request.idempotencyKey)).toEqual([
            "key-1",
            "key-1",
        ]);
        state().dispose();
    });

    it("uses a new key for a new input, a new revision, or after an answer", async () => {
        const { api, state } = setup();
        api.start.mockResolvedValue(network);
        await state().start("one");
        await state().start("two");
        revision = 5;
        await state().start("two");
        api.start.mockResolvedValue(problem(409, "ALREADY_RUNNING"));
        await state().start("two");
        await state().start("two");

        expect(api.start.mock.calls.map(([, request]) => request.idempotencyKey)).toEqual([
            "key-1",
            "key-2",
            "key-3",
            "key-3",
            "key-4",
        ]);
    });

    it("will not start while a run is still going", async () => {
        const { api, state } = setup();
        api.start.mockResolvedValue(ok({ runId: RUN_ID, status: "running" as const }, 202));
        api.get.mockResolvedValue(snapshot({}, history.slice(0, 2)));
        await state().start("hi");
        await settle();

        await state().start("again");

        expect(api.start).toHaveBeenCalledTimes(1);
        state().dispose();
    });
});

describe("polling", () => {
    async function watching(first = history.slice(0, 3)) {
        const harness = setup({ storage: memoryStorage() });
        harness.api.start.mockResolvedValue(
            ok({ runId: RUN_ID, status: "running" as const }, 202),
        );
        harness.api.get.mockResolvedValueOnce(snapshot({}, first));
        await harness.state().start("hi");
        await settle();
        return harness;
    }

    it("asks only for events after the last one it holds", async () => {
        const { api, state } = await watching();
        api.get.mockResolvedValueOnce(snapshot({}, history.slice(3, 5)));

        await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);

        expect(api.get.mock.calls.map(([, , afterSeq]) => afterSeq)).toEqual([0, 3]);
        expect(state().lastSeq).toBe(5);
        state().dispose();
    });

    it("keeps events in order and without duplicates when answers overlap or repeat", async () => {
        const { api, state } = await watching(history.slice(0, 4));
        api.get.mockResolvedValueOnce(snapshot({}, [history[5], history[3], history[4], history[0]]));

        await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);

        expect(state().events.map(({ seq }) => seq)).toEqual([1, 2, 3, 4, 5, 6]);
        state().dispose();
    });

    it("asks again from before a gap, never past it", async () => {
        const { api, state } = await watching(history.slice(0, 2));
        api.get.mockResolvedValueOnce(snapshot({}, [history[3], history[4]]));
        await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);
        expect(state().lastSeq).toBe(2);

        api.get.mockResolvedValueOnce(snapshot({}, history.slice(2, 5)));
        await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);

        expect(api.get.mock.calls.map(([, , afterSeq]) => afterSeq)).toEqual([0, 2, 2]);
        expect(state().lastSeq).toBe(5);
        state().dispose();
    });

    it("derives node states from the events and the stored status", async () => {
        const { state } = await watching(history.slice(0, 4));

        expect(state().nodes.in.status).toBe("succeeded");
        expect(state().nodes.ai.status).toBe("running");
        expect(state().nodes.out.status).toBe("pending");
        state().dispose();
    });

    it("stops for good once the run has ended and every event is held", async () => {
        const { api, state } = await watching();
        api.get.mockResolvedValueOnce(snapshot({ status: "succeeded", completedAt: "2026-01-01T00:01:00.000Z" }, history.slice(3)));

        await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);
        const calls = api.get.mock.calls.length;
        await vi.advanceTimersByTimeAsync(10 * POLL_INTERVAL_MS);

        expect(state().run?.status).toBe("succeeded");
        expect(state().lastSeq).toBe(8);
        expect(api.get.mock.calls.length).toBe(calls);
        expect(vi.getTimerCount()).toBe(0);
    });

    it("fetches events still missing when the run is already over, a few times at most", async () => {
        const { api, state } = await watching();
        // The run says it has 8 events; the answers never bring them all.
        api.get.mockResolvedValue(snapshot({ status: "failed", lastSeq: 8 }, history.slice(3, 5)));

        await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);
        await vi.advanceTimersByTimeAsync(60_000);

        // One poll to start, one on schedule, five catch-ups, then it gives up.
        expect(api.get.mock.calls.length).toBe(7);
        expect(vi.getTimerCount()).toBe(0);
        expect(state().run?.status).toBe("failed");
    });

    it("never has two requests under way", async () => {
        const harness = setup();
        harness.api.get.mockReturnValue(new Promise(() => {}));
        harness.api.start.mockResolvedValue(ok({ runId: RUN_ID, status: "running" as const }, 202));
        await harness.state().start("hi");

        harness.state().refresh();
        harness.state().refresh();
        await vi.advanceTimersByTimeAsync(30_000);

        expect(harness.api.get).toHaveBeenCalledTimes(1);
        harness.state().dispose();
    });

    it("keeps the last events and slows down while requests fail, then recovers", async () => {
        const { api, state } = await watching();
        api.get.mockResolvedValue(network);

        await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);
        expect(state().pollFailure).toEqual({ kind: "network", failures: 1 });
        expect(state().events).toHaveLength(3);
        expect(state().run?.status).toBe("running");

        // 1s, then 2s, 4s, 8s, and never more than the cap.
        const times = [api.get.mock.calls.length];
        await vi.advanceTimersByTimeAsync(2_000);
        times.push(api.get.mock.calls.length);
        await vi.advanceTimersByTimeAsync(4_000);
        times.push(api.get.mock.calls.length);
        await vi.advanceTimersByTimeAsync(8_000);
        times.push(api.get.mock.calls.length);
        expect(times).toEqual([2, 3, 4, 5]);
        expect(state().pollFailure?.failures).toBe(4);

        await vi.advanceTimersByTimeAsync(POLL_MAX_BACKOFF_MS);
        const before = api.get.mock.calls.length;
        await vi.advanceTimersByTimeAsync(POLL_MAX_BACKOFF_MS);
        expect(api.get.mock.calls.length).toBe(before + 1);

        api.get.mockResolvedValue(snapshot({}, history.slice(3, 5)));
        await vi.advanceTimersByTimeAsync(POLL_MAX_BACKOFF_MS);

        expect(state().pollFailure).toBeNull();
        expect(state().lastSeq).toBe(5);
        state().dispose();
    });

    it("treats a server error as transient too", async () => {
        const { api, state } = await watching();
        api.get.mockResolvedValueOnce(problem(500, "INTERNAL_ERROR"));

        await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);

        expect(state().pollFailure).toEqual({ kind: "server", failures: 1 });
        expect(vi.getTimerCount()).toBe(1);
        state().dispose();
    });

    it("stops when the run is gone, forgets it, and keeps what it received", async () => {
        const storage = memoryStorage();
        const { api, state } = setup({ storage });
        api.start.mockResolvedValue(ok({ runId: RUN_ID, status: "running" as const }, 202));
        api.get.mockResolvedValueOnce(snapshot({}, history.slice(0, 3)));
        await state().start("hi");
        await settle();
        api.get.mockResolvedValueOnce(problem(404, "RUN_NOT_FOUND"));

        await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);

        expect(state().pollFailure).toEqual({ kind: "gone", failures: 1 });
        expect(storage.clear).toHaveBeenCalled();
        expect(state().events).toHaveLength(3);
        expect(vi.getTimerCount()).toBe(0);

        state().clear();
        expect(state()).toMatchObject({ runId: null, events: [] });
    });

    it("stops on an expired session without forgetting the run", async () => {
        const storage = memoryStorage();
        const { api, state } = setup({ storage });
        api.start.mockResolvedValue(ok({ runId: RUN_ID, status: "running" as const }, 202));
        api.get.mockResolvedValueOnce(snapshot({}, history.slice(0, 2)));
        await state().start("hi");
        await settle();
        api.get.mockResolvedValueOnce(problem(401, "UNAUTHENTICATED"));

        await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);

        expect(state().pollFailure?.kind).toBe("gone");
        expect(storage.clear).not.toHaveBeenCalled();
        expect(vi.getTimerCount()).toBe(0);
    });

    it("drops late answers and timers after dispose, and leaves the run alone", async () => {
        const harness = setup();
        let answer!: (value: ApiResult<RunSnapshot>) => void;
        harness.api.start.mockResolvedValue(ok({ runId: RUN_ID, status: "running" as const }, 202));
        harness.api.get.mockReturnValue(new Promise((resolve) => (answer = resolve)));
        await harness.state().start("hi");

        harness.state().dispose();
        answer(snapshot({}, history.slice(0, 5)));
        await vi.advanceTimersByTimeAsync(60_000);

        expect(harness.state().events).toHaveLength(0);
        expect(harness.api.get).toHaveBeenCalledTimes(1);
        expect(harness.api.cancel).not.toHaveBeenCalled();
        expect(harness.api.recover).not.toHaveBeenCalled();
        expect(vi.getTimerCount()).toBe(0);
    });

    it("aborts the request under way on dispose", async () => {
        const harness = setup();
        harness.api.start.mockResolvedValue(ok({ runId: RUN_ID, status: "running" as const }, 202));
        harness.api.get.mockReturnValue(new Promise(() => {}));
        await harness.state().start("hi");
        const signal = harness.api.get.mock.calls[0][3] as AbortSignal;

        harness.state().dispose();

        expect(signal.aborted).toBe(true);
    });

    it("switches runs cleanly: answers for the old one are ignored", async () => {
        const { api, state } = await watching();
        const other = "b2222222-2222-4222-8222-222222222222";
        api.get.mockResolvedValueOnce(snapshot({ status: "failed" }, history.slice(0, 3)));
        await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);
        let stale!: (value: ApiResult<RunSnapshot>) => void;
        api.get.mockReturnValueOnce(new Promise((resolve) => (stale = resolve)));
        state().refresh();

        api.start.mockResolvedValue(ok({ runId: other, status: "running" as const }, 202));
        api.get.mockResolvedValue(snapshot({ id: other }, history.slice(0, 1)));
        await state().clear();
        await state().start("again");
        stale(snapshot({ status: "failed" }, history.slice(0, 8)));
        await settle();

        expect(state().runId).toBe(other);
        expect(state().events).toHaveLength(1);
        state().dispose();
    });
});

describe("resuming", () => {
    it("picks up the remembered run, and does nothing without one", async () => {
        const none = setup({ storage: memoryStorage() });
        none.state().resume();
        expect(none.api.get).not.toHaveBeenCalled();

        const storage = memoryStorage(RUN_ID);
        const { api, state } = setup({ storage });
        api.get.mockResolvedValue(snapshot({ status: "failed" }, history.slice(0, 4)));
        state().resume();
        expect(state().loading).toBe(true);
        await settle();

        expect(api.get).toHaveBeenCalledWith(WORKFLOW_ID, RUN_ID, 0, expect.any(AbortSignal));
        expect(state()).toMatchObject({ loading: false, runId: RUN_ID, lastSeq: 4 });
        expect(vi.getTimerCount()).toBe(0);
        // Reading a run never recovers it or starts anything.
        expect(api.recover).not.toHaveBeenCalled();
        expect(api.start).not.toHaveBeenCalled();
    });

    it("forgets a remembered run that no longer exists", async () => {
        const storage = memoryStorage(RUN_ID);
        const { api, state } = setup({ storage });
        api.get.mockResolvedValue(problem(404, "RUN_NOT_FOUND"));

        state().resume();
        await settle();

        expect(storage.clear).toHaveBeenCalled();
        expect(state().loading).toBe(false);
    });

    it("never recovers a stale-looking run by itself", async () => {
        const { api, state } = setup({ storage: memoryStorage(RUN_ID) });
        api.get.mockResolvedValue(
            snapshot({ heartbeatAt: "2000-01-01T00:00:00.000Z" }, history.slice(0, 2)),
        );

        state().resume();
        await vi.advanceTimersByTimeAsync(5 * POLL_INTERVAL_MS);

        expect(api.recover).not.toHaveBeenCalled();
        state().dispose();
    });
});

describe("cancelling", () => {
    async function running() {
        const harness = setup({ storage: memoryStorage() });
        harness.api.start.mockResolvedValue(ok({ runId: RUN_ID, status: "running" as const }, 202));
        harness.api.get.mockResolvedValueOnce(snapshot({}, history.slice(0, 4)));
        await harness.state().start("hi");
        await settle();
        return harness;
    }

    it("requests the stop, shows that it was requested, and keeps polling to the end", async () => {
        const { api, state } = await running();
        api.cancel.mockResolvedValue(ok({ status: "running" as const, cancelRequested: true }, 202));
        api.get.mockResolvedValueOnce(
            snapshot({ cancelRequestedAt: "2026-01-01T00:00:05.000Z" }, history.slice(4, 5)),
        );

        await state().cancel();
        await settle();

        expect(state().cancelRequested).toBe(true);
        expect(state().notice).toEqual({ tone: "info", code: "cancel_requested" });
        expect(state().run?.status).toBe("running");
        expect(vi.getTimerCount()).toBe(1);

        api.get.mockResolvedValueOnce(
            snapshot({ status: "cancelled", cancelRequestedAt: "2026-01-01T00:00:05.000Z" }, history.slice(5)),
        );
        await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);
        expect(state().run?.status).toBe("cancelled");
        expect(vi.getTimerCount()).toBe(0);
    });

    it("sends one request however often it is clicked", async () => {
        const { api, state } = await running();
        api.cancel.mockResolvedValue(ok({ status: "running" as const, cancelRequested: true }, 202));
        api.get.mockResolvedValue(snapshot({}, history.slice(4, 5)));

        await Promise.all([state().cancel(), state().cancel(), state().cancel()]);

        expect(api.cancel).toHaveBeenCalledTimes(1);
        state().dispose();
    });

    it("is not available once the run has ended", async () => {
        const { api, state } = await running();
        api.get.mockResolvedValueOnce(snapshot({ status: "succeeded" }, history.slice(4)));
        await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);

        await state().cancel();

        expect(api.cancel).not.toHaveBeenCalled();
    });

    it("says so when the run had finished first, and shows the stored status", async () => {
        const { api, state } = await running();
        api.cancel.mockResolvedValue(ok({ status: "succeeded" as const, cancelRequested: false }, 200));
        api.get.mockResolvedValueOnce(snapshot({ status: "succeeded" }, history.slice(4)));

        await state().cancel();
        await settle();

        expect(state().cancelRequested).toBe(false);
        expect(state().notice?.code).toBe("already_finished");
        expect(state().run?.status).toBe("succeeded");
    });

    it("reports a failed request and keeps following the run", async () => {
        const { api, state } = await running();
        api.cancel.mockResolvedValue(network);

        await state().cancel();

        expect(state().notice).toEqual({ tone: "error", code: "cancel_failed" });
        expect(state().cancelRequested).toBe(false);
        expect(state().action).toBe("idle");
        expect(vi.getTimerCount()).toBe(1);
        state().dispose();
    });
});

describe("recovering", () => {
    async function running() {
        const harness = setup({ storage: memoryStorage() });
        harness.api.start.mockResolvedValue(ok({ runId: RUN_ID, status: "running" as const }, 202));
        harness.api.get.mockResolvedValueOnce(snapshot({}, history.slice(0, 2)));
        await harness.state().start("hi");
        await settle();
        return harness;
    }

    it("marks the run interrupted on request, then shows the stored result", async () => {
        const { api, state } = await running();
        api.recover.mockResolvedValue(ok({ status: "failed" as const, recovered: true }));
        api.get.mockResolvedValue(
            snapshot({ status: "failed", errorCode: "RUN_INTERRUPTED", lastSeq: 2 }, history.slice(2, 2)),
        );

        await state().recover();
        await settle();

        expect(api.recover).toHaveBeenCalledWith(WORKFLOW_ID, RUN_ID);
        expect(state().notice).toEqual({ tone: "info", code: "recovered" });
        expect(state().run?.status).toBe("failed");
        // No node is left looking as if it were still running.
        expect(state().nodes.in.status).toBe("interrupted");
        expect(vi.getTimerCount()).toBe(0);
    });

    it("tells the user when the server left a live run alone, and keeps polling", async () => {
        const { api, state } = await running();
        api.recover.mockResolvedValue(ok({ status: "running" as const, recovered: false }));
        api.get.mockResolvedValue(snapshot({}, history.slice(2, 3)));

        await state().recover();
        await settle();

        expect(state().notice).toEqual({ tone: "error", code: "recovery_refused" });
        expect(state().run?.status).toBe("running");
        expect(vi.getTimerCount()).toBe(1);
        state().dispose();
    });

    it("is not available for a run that has ended", async () => {
        const { api, state } = await running();
        api.get.mockResolvedValueOnce(snapshot({ status: "failed" }, history.slice(2)));
        await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);

        await state().recover();

        expect(api.recover).not.toHaveBeenCalled();
    });

    it("sends one request however often it is clicked, and reports a failed one", async () => {
        const { api, state } = await running();
        api.recover.mockResolvedValue(network);

        await Promise.all([state().recover(), state().recover()]);

        expect(api.recover).toHaveBeenCalledTimes(1);
        expect(state().notice).toEqual({ tone: "error", code: "recovery_failed" });
        state().dispose();
    });
});

describe("clearing", () => {
    it("refuses while the run is going, and resets once it has ended", async () => {
        const storage = memoryStorage();
        const { api, state } = setup({ storage });
        api.start.mockResolvedValue(ok({ runId: RUN_ID, status: "running" as const }, 202));
        api.get.mockResolvedValueOnce(snapshot({}, history.slice(0, 2)));
        await state().start("hi");
        await settle();

        state().clear();
        expect(state().runId).toBe(RUN_ID);

        api.get.mockResolvedValueOnce(snapshot({ status: "succeeded" }, history.slice(2)));
        await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);
        state().clear();

        expect(state()).toMatchObject({ runId: null, run: null, events: [], phase: "idle" });
        expect(storage.clear).toHaveBeenCalled();
    });
});

describe("the saved workflow", () => {
    it("is never marked unsaved by anything that happens to a run", async () => {
        const builder = createBuilderStore({ definition: linear, revision: 4 });
        const before = builder.getState();
        const seen: boolean[] = [];
        builder.subscribe((state) => seen.push(state.isDirty));

        const { api, store } = (() => {
            const harness = setup({ storage: memoryStorage() });
            return { api: harness.api, store: harness.store };
        })();
        api.start.mockResolvedValue(ok({ runId: RUN_ID, status: "running" as const }, 202));
        api.get.mockResolvedValueOnce(snapshot({}, history.slice(0, 4)));
        api.get.mockResolvedValueOnce(snapshot({ status: "failed" }, history.slice(4)));
        api.cancel.mockResolvedValue(ok({ status: "running" as const, cancelRequested: true }, 202));
        await store.getState().start("hi");
        await settle();
        await store.getState().cancel();
        await vi.advanceTimersByTimeAsync(5 * POLL_INTERVAL_MS);

        const after = builder.getState();
        expect(after.isDirty).toBe(false);
        expect(after.editCount).toBe(0);
        expect(after.nodes).toBe(before.nodes);
        expect(after.edges).toBe(before.edges);
        expect(seen).toEqual([]);
    });

    it("is not marked unsaved by selecting a node from the timeline", () => {
        const builder = createBuilderStore({ definition: linear, revision: 4 });

        builder.getState().selectNode("ai");

        expect(builder.getState().nodes.filter((node) => node.selected).map((node) => node.id)).toEqual(["ai"]);
        expect(builder.getState().isDirty).toBe(false);
        expect(builder.getState().editCount).toBe(0);

        builder.getState().selectNode("up");
        expect(builder.getState().nodes.filter((node) => node.selected).map((node) => node.id)).toEqual(["up"]);
        builder.getState().selectNode(null);
        expect(builder.getState().nodes.some((node) => node.selected)).toBe(false);
        expect(builder.getState().isDirty).toBe(false);
    });
});

describe("finding an active run", () => {
    const active = (runId = RUN_ID) =>
        ok({
            run: {
                runId,
                status: "running" as const,
                workflowRevision: 4,
                startedAt: "2026-01-01T00:00:00.000Z",
            },
        });

    it("reattaches to a running run when the browser has forgotten it", async () => {
        const storage = memoryStorage();
        const { api, state } = setup({ storage });
        api.active.mockResolvedValue(active());
        api.get.mockResolvedValue(snapshot({}, history.slice(0, 3)));

        state().resume();
        await settle();

        expect(api.active).toHaveBeenCalledWith(WORKFLOW_ID, expect.any(AbortSignal));
        expect(state()).toMatchObject({ runId: RUN_ID, existing: true, lastSeq: 3 });
        expect(storage.set).toHaveBeenCalledWith(RUN_ID);
        state().dispose();
    });

    it("continues incremental polling from the first answer on", async () => {
        const { api, state } = setup();
        api.active.mockResolvedValue(active());
        api.get.mockResolvedValueOnce(snapshot({}, history.slice(0, 3)));
        api.get.mockResolvedValueOnce(snapshot({}, history.slice(3, 5)));

        state().resume();
        await settle();
        await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);

        expect(api.get.mock.calls.map(([, , afterSeq]) => afterSeq)).toEqual([0, 3]);
        expect(state().lastSeq).toBe(5);
        state().dispose();
    });

    it("does nothing when no run is active", async () => {
        const { api, state } = setup({ storage: memoryStorage() });

        state().resume();
        await settle();

        expect(api.get).not.toHaveBeenCalled();
        expect(state()).toMatchObject({ runId: null, phase: "idle" });
        expect(vi.getTimerCount()).toBe(0);
    });

    it("carries on as it was when the lookup fails", async () => {
        const { api, state } = setup({ storage: memoryStorage() });
        api.active.mockResolvedValue(network);

        state().resume();
        await settle();
        expect(state().runId).toBeNull();
        expect(state().startFailure).toBeNull();

        api.active.mockResolvedValue(problem(500));
        expect(await state().discover()).toBe(false);
    });

    it("asks once however many callers ask at the same time", async () => {
        const { api, state } = setup();
        let answer!: (value: ReturnType<typeof active>) => void;
        api.active.mockReturnValue(new Promise((resolve) => (answer = resolve)));
        api.get.mockResolvedValue(snapshot({}, history.slice(0, 2)));

        state().resume();
        const second = state().discover();
        const third = state().discover();
        answer(active());
        expect(await Promise.all([second, third])).toEqual([true, true]);
        await settle();

        expect(api.active).toHaveBeenCalledTimes(1);
        expect(api.get).toHaveBeenCalledTimes(1);
        expect(vi.getTimerCount()).toBe(1);
        state().dispose();
    });

    it("never starts a second polling loop for the same run", async () => {
        const { api, state } = setup({ storage: memoryStorage(RUN_ID) });
        api.active.mockResolvedValue(active());
        api.get.mockResolvedValue(snapshot({}, history.slice(0, 2)));

        state().resume();
        await settle();
        state().resume();
        await settle();
        await vi.advanceTimersByTimeAsync(3 * POLL_INTERVAL_MS);

        // One loop: the first request, then one a second.
        expect(api.get.mock.calls.length).toBeLessThanOrEqual(5);
        expect(vi.getTimerCount()).toBe(1);
        state().dispose();
    });

    it("does not displace a run that is still going", async () => {
        const other = "b2222222-2222-4222-8222-222222222222";
        const { api, state } = setup({ storage: memoryStorage(RUN_ID) });
        api.get.mockResolvedValue(snapshot({}, history.slice(0, 2)));
        state().resume();
        await settle();

        api.active.mockResolvedValue(active(other));
        expect(await state().discover()).toBe(false);

        expect(state().runId).toBe(RUN_ID);
        state().dispose();
    });

    it("replaces a finished remembered run with the one that is running", async () => {
        const other = "b2222222-2222-4222-8222-222222222222";
        const storage = memoryStorage(RUN_ID);
        const { api, state } = setup({ storage });
        api.active.mockResolvedValue(active(other));
        api.get.mockImplementation(async (_workflow, runId) =>
            runId === RUN_ID
                ? snapshot({ status: "succeeded" }, history)
                : snapshot({ id: other }, history.slice(0, 2)),
        );

        state().resume();
        await settle();

        expect(state().runId).toBe(other);
        expect(state().run?.status).toBe("running");
        expect(storage.set).toHaveBeenCalledWith(other);
        state().dispose();
    });

    it("does not interrupt a start that is in flight", async () => {
        const { api, state } = setup();
        let answer!: (value: ApiResult<{ runId: string; status: "running" }>) => void;
        api.start.mockReturnValue(new Promise((resolve) => (answer = resolve)));
        api.active.mockResolvedValue(active("b2222222-2222-4222-8222-222222222222"));
        api.get.mockResolvedValue(snapshot({}, history.slice(0, 1)));

        const starting = state().start("hi");
        expect(await state().discover()).toBe(false);
        answer(ok({ runId: RUN_ID, status: "running" }, 202));
        await starting;

        expect(state().runId).toBe(RUN_ID);
        state().dispose();
    });

    it("drops a lookup that finishes after dispose", async () => {
        const { api, state } = setup();
        let answer!: (value: ReturnType<typeof active>) => void;
        api.active.mockReturnValue(new Promise((resolve) => (answer = resolve)));

        state().resume();
        state().dispose();
        answer(active());
        await settle();

        expect(state().runId).toBeNull();
        expect(api.get).not.toHaveBeenCalled();
    });

    it("reconnects when starting is refused because the workflow is already running", async () => {
        const storage = memoryStorage();
        const { api, state } = setup({ storage });
        api.start.mockResolvedValue(problem(409, "ALREADY_RUNNING"));
        api.active.mockResolvedValue(active());
        api.get.mockResolvedValue(snapshot({}, history.slice(0, 3)));

        await state().start("hi");
        await settle();

        expect(state()).toMatchObject({ runId: RUN_ID, startFailure: null, phase: "watching" });
        expect(state().notice).toEqual({ tone: "info", code: "reconnected" });
        expect(storage.set).toHaveBeenCalledWith(RUN_ID);
        // Reconnecting never starts anything, and never recovers.
        expect(api.start).toHaveBeenCalledTimes(1);
        expect(api.recover).not.toHaveBeenCalled();
        state().dispose();
    });

    it("keeps the refusal when the running run has finished in the meantime", async () => {
        const { api, state } = setup();
        api.start.mockResolvedValue(problem(409, "ALREADY_RUNNING"));
        api.active.mockResolvedValue(ok({ run: null }));

        await state().start("hi");

        expect(state().startFailure).toMatchObject({ code: "ALREADY_RUNNING" });
        expect(state().runId).toBeNull();
    });

    it("does not look for a run after other refusals", async () => {
        const { api, state } = setup();
        api.start.mockResolvedValue(problem(429, "RATE_LIMITED"));

        await state().start("hi");

        expect(state().startFailure).toMatchObject({ code: "RATE_LIMITED" });
        expect(api.active).not.toHaveBeenCalled();
    });
});

describe("pausing, approving and resuming", () => {
    const toApproval = events(
        runStarted("in", "ok", "out"),
        nodeStarted("in"),
        nodeCompleted("in", "hi"),
        nodeStarted("ok", "hi"),
        nodeWaiting("ok"),
        runPaused("approval"),
    );
    const decided = events(
        runStarted("in", "ok", "out"),
        nodeStarted("in"),
        nodeCompleted("in", "hi"),
        nodeStarted("ok", "hi"),
        nodeWaiting("ok"),
        runPaused("approval"),
        approvalDecided("ok", "rejected"),
    );
    const waiting = {
        status: "paused" as const,
        pauseReason: "approval" as const,
        waitingNodeId: "ok",
    };

    async function watching(
        run: Partial<RunSummary>,
        held: typeof toApproval = toApproval,
    ) {
        const harness = setup({ storage: memoryStorage() });
        harness.api.start.mockResolvedValue(ok({ runId: RUN_ID, status: "running" as const }, 202));
        harness.api.get.mockResolvedValueOnce(snapshot(run, held));
        await harness.state().start("hi");
        await settle();
        return harness;
    }

    it("stops polling once the run is paused, and polls again when it is continued", async () => {
        const { api, state } = await watching(waiting);

        // Not over, but nothing changes until someone acts.
        expect(state().run?.status).toBe("paused");
        expect(state().nodes.ok.status).toBe("waiting");
        expect(vi.getTimerCount()).toBe(0);
        const polls = api.get.mock.calls.length;
        await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS * 5);
        expect(api.get).toHaveBeenCalledTimes(polls);

        api.resume.mockResolvedValue(ok({ status: "running" as const, approvalPending: false }, 202));
        api.get.mockResolvedValue(snapshot({ status: "running" }, toApproval));
        await state().continueRun();
        await settle();

        expect(api.resume).toHaveBeenCalledWith(WORKFLOW_ID, RUN_ID);
        expect(state().notice).toEqual({ tone: "info", code: "resumed" });
        expect(state().run?.status).toBe("running");
        expect(vi.getTimerCount()).toBe(1);
        state().dispose();
    });

    it("keeps a paused run from being replaced or cleared", async () => {
        const { api, state } = await watching(waiting);

        await state().start("again");
        state().clear();

        expect(api.start).toHaveBeenCalledTimes(1);
        expect(state().runId).toBe(RUN_ID);
    });

    it("asks for a pause while running, and keeps following the run", async () => {
        const { api, state } = await watching({ status: "running" }, toApproval.slice(0, 2));
        api.pause.mockResolvedValue(ok({ status: "running" as const, pauseRequested: true }, 202));
        api.get.mockResolvedValue(
            snapshot({ status: "running", pauseRequestedAt: "2026-01-01T00:00:03.000Z" }, toApproval.slice(0, 2)),
        );

        await state().pause();
        await settle();

        expect(api.pause).toHaveBeenCalledWith(WORKFLOW_ID, RUN_ID);
        expect(state().notice).toEqual({ tone: "info", code: "pause_requested" });
        expect(state().run?.pauseRequestedAt).not.toBeNull();
        expect(vi.getTimerCount()).toBe(1);
        state().dispose();
    });

    it("does not ask to pause a run that is not running", async () => {
        const { api, state } = await watching(waiting);

        await state().pause();

        expect(api.pause).not.toHaveBeenCalled();
    });

    it("records a decision and then continues the run", async () => {
        const { api, state } = await watching(waiting);
        api.decide.mockResolvedValue(ok({ nodeId: "ok", decision: "approved" as const }));
        api.resume.mockResolvedValue(ok({ status: "running" as const, approvalPending: false }, 202));
        api.get.mockResolvedValue(snapshot({ status: "running" }, toApproval));

        await state().decide("ok", "approved");
        await settle();

        expect(api.decide).toHaveBeenCalledWith(WORKFLOW_ID, RUN_ID, "ok", "approved");
        expect(api.decide.mock.invocationCallOrder[0]).toBeLessThan(
            api.resume.mock.invocationCallOrder[0],
        );
        expect(state().action).toBe("idle");
        expect(state().notice).toEqual({ tone: "info", code: "resumed" });
        state().dispose();
    });

    it("keeps a decision that was recorded when continuing fails, and lets it be continued again", async () => {
        const { api, state } = await watching(waiting);
        api.decide.mockResolvedValue(ok({ nodeId: "ok", decision: "rejected" as const }));
        api.resume.mockResolvedValueOnce(network);
        api.get.mockResolvedValue(
            snapshot({ ...waiting, approvalDecision: "rejected" }, decided),
        );

        await state().decide("ok", "rejected");
        await settle();

        expect(state().notice).toEqual({ tone: "error", code: "resume_failed" });
        expect(state().action).toBe("idle");
        expect(state().run?.status).toBe("paused");

        api.resume.mockResolvedValue(ok({ status: "running" as const, approvalPending: false }, 202));
        await state().continueRun();
        expect(api.decide).toHaveBeenCalledTimes(1);
        expect(api.resume).toHaveBeenCalledTimes(2);
        state().dispose();
    });

    it.each(["APPROVAL_ALREADY_DECIDED", "APPROVAL_NOT_WAITING"])(
        "does not continue the run when the decision is refused as %s, and shows what is stored",
        async (code) => {
            const { api, state } = await watching(waiting);
            api.decide.mockResolvedValue(problem(409, code));
            api.get.mockResolvedValue(snapshot(waiting, toApproval));

            await state().decide("ok", "approved");
            await settle();

            expect(api.resume).not.toHaveBeenCalled();
            expect(state().notice).toEqual({ tone: "error", code: "decision_conflict" });
            expect(api.get).toHaveBeenCalledTimes(2);
        },
    );

    it("reports a decision that could not be sent without continuing", async () => {
        const { api, state } = await watching(waiting);
        api.decide.mockResolvedValue(network);

        await state().decide("ok", "approved");

        expect(api.resume).not.toHaveBeenCalled();
        expect(state().notice).toEqual({ tone: "error", code: "decision_failed" });
    });

    it("says so when the server found the approval still undecided, or the run busy", async () => {
        const { api, state } = await watching(waiting);
        api.resume.mockResolvedValueOnce(ok({ status: "paused" as const, approvalPending: true }));
        api.get.mockResolvedValue(snapshot(waiting, toApproval));
        await state().continueRun();
        expect(state().notice).toEqual({ tone: "info", code: "approval_pending" });

        api.resume.mockResolvedValueOnce(problem(409, "RUN_BEING_EXECUTED"));
        await state().continueRun();
        expect(state().notice).toEqual({ tone: "info", code: "resume_busy" });
    });

    it.each([
        ["RUN_BUDGET_EXHAUSTED", "resume_budget_exhausted"],
        ["RUN_LIMIT_EXCEEDED", "resume_limit_exceeded"],
    ])(
        "says a refusal of %s cannot be retried when continuing a run",
        async (code, notice) => {
            const { api, state } = await watching({ status: "running" }, toApproval.slice(0, 2));
            api.resume.mockResolvedValueOnce(problem(409, code));
            api.get.mockResolvedValue(snapshot({ status: "running" }, toApproval.slice(0, 2)));

            await state().continueRun();

            expect(state().notice).toEqual({ tone: "error", code: notice });
            expect(state().action).toBe("idle");
            state().dispose();
        },
    );

    it.each([
        ["RUN_BUDGET_EXHAUSTED", "pause_budget_exhausted"],
        ["RUN_LIMIT_EXCEEDED", "pause_limit_exceeded"],
        ["INTERNAL_ERROR", "pause_failed"],
    ])("reports a pause refused as %s as %s", async (code, notice) => {
        const { api, state } = await watching({ status: "running" }, toApproval.slice(0, 2));
        api.pause.mockResolvedValue(problem(code === "INTERNAL_ERROR" ? 500 : 409, code));

        await state().pause();

        expect(state().notice).toEqual({ tone: "error", code: notice });
        state().dispose();
    });

    it("does not say a pause was requested when a stop was already on record", async () => {
        const { api, state } = await watching({ status: "running" }, toApproval.slice(0, 2));
        api.pause.mockResolvedValue(ok({ status: "running" as const, pauseRequested: false }));
        api.get.mockResolvedValue(snapshot({ status: "running" }, toApproval.slice(0, 2)));

        await state().pause();

        expect(state().notice).toEqual({ tone: "info", code: "pause_not_recorded" });
        state().dispose();
    });

    it("says the run is already paused when the pause was carried out before the answer", async () => {
        const { api, state } = await watching({ status: "running" }, toApproval.slice(0, 2));
        api.pause.mockResolvedValue(ok({ status: "paused" as const, pauseRequested: false }));
        api.get.mockResolvedValue(snapshot({ status: "paused", pauseReason: "manual" }, toApproval.slice(0, 2)));

        await state().pause();

        expect(state().notice).toEqual({ tone: "info", code: "already_paused" });
        state().dispose();
    });

    it.each(["succeeded", "failed", "cancelled"] as const)(
        "still says the run is not running when it is %s",
        async (status) => {
            const { api, state } = await watching({ status: "running" }, toApproval.slice(0, 2));
            api.pause.mockResolvedValue(ok({ status, pauseRequested: false }));
            api.get.mockResolvedValue(snapshot({ status }, toApproval.slice(0, 2)));

            await state().pause();

            expect(state().notice).toEqual({ tone: "info", code: "pause_not_running" });
            state().dispose();
        },
    );

    it("says a decision the run has no room to record cannot be retried", async () => {
        const { api, state } = await watching(waiting);
        api.decide.mockResolvedValue(problem(409, "RUN_LIMIT_EXCEEDED"));

        await state().decide("ok", "approved");

        expect(api.resume).not.toHaveBeenCalled();
        expect(state().notice).toEqual({ tone: "error", code: "decision_limit_exceeded" });
    });

    it("tells a cancelled paused run apart from one that had already finished", async () => {
        const { api, state } = await watching(waiting);
        api.cancel.mockResolvedValue(
            ok({ status: "cancelled" as const, cancelRequested: false }),
        );
        api.get.mockResolvedValue(
            snapshot({ status: "cancelled", errorCode: "RUN_CANCELLED" }, toApproval),
        );

        await state().cancel();
        await settle();

        expect(state().notice).toEqual({ tone: "info", code: "cancelled" });
        expect(state().run?.status).toBe("cancelled");
        expect(vi.getTimerCount()).toBe(0);
    });

    it("finds a paused run that the browser lost track of", async () => {
        const { api, state } = setup({ storage: memoryStorage() });
        api.active.mockResolvedValue(
            ok({
                run: {
                    runId: RUN_ID,
                    status: "paused" as const,
                    workflowRevision: 4,
                    startedAt: "2026-01-01T00:00:00.000Z",
                },
            }),
        );
        api.get.mockResolvedValue(snapshot(waiting, toApproval));

        expect(await state().discover()).toBe(true);
        await settle();

        expect(state().run?.status).toBe("paused");
        expect(state().nodes.ok.status).toBe("waiting");
        expect(vi.getTimerCount()).toBe(0);
    });
});
