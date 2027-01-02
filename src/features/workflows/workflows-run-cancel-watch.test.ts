import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/features/workflows/workflows-runs-repository", () => ({
    getWorkflowRunControlState: vi.fn(),
}));

import type { WorkflowsSupabaseClient } from "@/features/workflows/workflows-repository";
import {
    CANCEL_POLL_INTERVAL_MS,
    watchRunCancellation,
} from "@/features/workflows/workflows-run-cancel-watch";
import { getWorkflowRunControlState } from "@/features/workflows/workflows-runs-repository";
import type { WorkflowRunControlState } from "@/features/workflows/workflows-runs-data";

const read = vi.mocked(getWorkflowRunControlState);
const supabase = {} as WorkflowsSupabaseClient;
const USER_ID = "11111111-1111-4111-8111-111111111111";
const RUN_ID = "a1111111-1111-4111-8111-111111111111";

const running: WorkflowRunControlState = {
    status: "running",
    cancelRequestedAt: null,
    pauseRequestedAt: null,
};
const cancelRequested: WorkflowRunControlState = {
    status: "running",
    cancelRequestedAt: "2026-01-01T00:00:00.000Z",
    pauseRequestedAt: null,
};

const unhandled: unknown[] = [];
const onUnhandled = (reason: unknown) => unhandled.push(reason);

function watch(intervalMs?: number) {
    const controller = new AbortController();
    const handle = watchRunCancellation({
        supabase,
        userId: USER_ID,
        runId: RUN_ID,
        controller,
        ...(intervalMs === undefined ? {} : { intervalMs }),
    });
    return { controller, ...handle };
}

/** Lets the promise of a poll settle without moving the clock. */
const settle = () => vi.advanceTimersByTimeAsync(0);
const tick = (ms = CANCEL_POLL_INTERVAL_MS) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
    vi.useFakeTimers();
    read.mockReset();
    unhandled.length = 0;
    process.on("unhandledRejection", onUnhandled);
});
afterEach(async () => {
    await settle();
    process.off("unhandledRejection", onUnhandled);
    expect(unhandled).toEqual([]);
    // Nothing the watch scheduled may outlive the test.
    expect(vi.getTimerCount()).toBe(0);
    vi.useRealTimers();
});

describe("polling", () => {
    it("polls every two seconds by default", async () => {
        read.mockResolvedValue(running);
        const { dispose } = watch();
        expect(CANCEL_POLL_INTERVAL_MS).toBe(2_000);

        await tick(1_999);
        expect(read).not.toHaveBeenCalled();
        await tick(1);
        expect(read).toHaveBeenCalledTimes(1);
        await tick(2_000);
        expect(read).toHaveBeenCalledTimes(2);
        dispose();
    });

    it("does not poll when it starts", async () => {
        read.mockResolvedValue(running);
        const { dispose } = watch();
        await settle();
        expect(read).not.toHaveBeenCalled();
        dispose();
    });

    it("asks for the run of the user it was given", async () => {
        read.mockResolvedValue(running);
        const { dispose } = watch(50);
        await tick(50);
        expect(read).toHaveBeenCalledWith(supabase, USER_ID, RUN_ID);
        dispose();
    });

    it("uses another interval when given one", async () => {
        read.mockResolvedValue(running);
        const { dispose } = watch(500);
        await tick(500);
        await tick(500);
        expect(read).toHaveBeenCalledTimes(2);
        dispose();
    });

    it("never has two polls under way", async () => {
        let inFlight = 0;
        let mostInFlight = 0;
        let release = () => {};
        read.mockImplementation(async () => {
            inFlight += 1;
            mostInFlight = Math.max(mostInFlight, inFlight);
            await new Promise<void>((resolve) => {
                release = resolve;
            });
            inFlight -= 1;
            return running;
        });
        const { dispose } = watch(100);

        await tick(100);
        // The check is slow: many intervals pass without another starting.
        await tick(1_000);
        expect(read).toHaveBeenCalledTimes(1);

        release();
        await settle();
        // The next one is an interval after the last finished.
        await tick(99);
        expect(read).toHaveBeenCalledTimes(1);
        await tick(1);
        expect(read).toHaveBeenCalledTimes(2);
        expect(mostInFlight).toBe(1);
        release();
        dispose();
    });
});

describe("cancellation", () => {
    it("aborts the controller as a cancellation, not a timeout", async () => {
        read.mockResolvedValue(cancelRequested);
        const { controller } = watch();
        await tick();
        expect(controller.signal.aborted).toBe(true);
        expect(controller.signal.reason).toMatchObject({ name: "AbortError" });
    });

    it("stops polling once cancellation is seen", async () => {
        read.mockResolvedValue(cancelRequested);
        watch();
        await tick();
        await tick(60_000);
        expect(read).toHaveBeenCalledTimes(1);
    });

    it("keeps polling while no cancellation is requested", async () => {
        read.mockResolvedValue(running);
        const { controller, dispose } = watch(100);
        await tick(1_000);
        expect(read).toHaveBeenCalledTimes(10);
        expect(controller.signal.aborted).toBe(false);
        dispose();
    });

    it("notices a request made after several polls", async () => {
        read.mockResolvedValueOnce(running)
            .mockResolvedValueOnce(running)
            .mockResolvedValue(cancelRequested);
        const { controller } = watch(100);
        await tick(200);
        expect(controller.signal.aborted).toBe(false);
        await tick(100);
        expect(controller.signal.aborted).toBe(true);
    });
});

describe("a run that has paused", () => {
    it("is not the watcher's to stop: it stops polling without aborting", async () => {
        read.mockResolvedValue({ ...running, status: "paused" });
        const { controller } = watch(100);
        await tick(100);
        await tick(10_000);
        expect(read).toHaveBeenCalledTimes(1);
        expect(controller.signal.aborted).toBe(false);
    });

    it("ignores a pause request: only a stop request aborts", async () => {
        read.mockResolvedValue({
            ...running,
            pauseRequestedAt: "2026-01-01T00:00:00.000Z",
        });
        const { controller } = watch(100);
        await tick(300);
        expect(read).toHaveBeenCalledTimes(3);
        expect(controller.signal.aborted).toBe(false);
        controller.abort();
    });
});

describe("a run that has ended", () => {
    it.each(["succeeded", "failed"] as const)(
        "stops polling when it is %s, without aborting",
        async (status) => {
            // Even with a request on record, a finished run has nothing to stop.
            read.mockResolvedValue({
                status,
                cancelRequestedAt: "2026-01-01T00:00:00.000Z",
                pauseRequestedAt: null,
            });
            const { controller } = watch(100);
            await tick(100);
            await tick(10_000);
            expect(read).toHaveBeenCalledTimes(1);
            expect(controller.signal.aborted).toBe(false);
        },
    );
});

describe("a run cancelled or gone while the executor is alive", () => {
    it.each([
        ["with no request on record (lease had expired)", null],
        ["with a request on record", "2026-01-01T00:00:00.000Z"],
    ] as const)(
        "aborts as a cancellation when the run is cancelled, %s",
        async (_name, requestedAt) => {
            read.mockResolvedValue({
                status: "cancelled",
                cancelRequestedAt: requestedAt,
                pauseRequestedAt: null,
            });
            const { controller } = watch(100);
            await tick(100);
            await tick(10_000);
            expect(read).toHaveBeenCalledTimes(1);
            expect(controller.signal.aborted).toBe(true);
            expect(controller.signal.reason).toMatchObject({
                name: "AbortError",
            });
        },
    );

    it("aborts when the run can no longer be read, and stops polling", async () => {
        read.mockResolvedValue(null);
        const { controller } = watch(100);
        await tick(100);
        await tick(10_000);
        expect(read).toHaveBeenCalledTimes(1);
        expect(controller.signal.aborted).toBe(true);
    });

    it("does not abort on a failed read, and aborts when a later read finds it cancelled", async () => {
        read.mockRejectedValueOnce(new Error("blip"));
        read.mockResolvedValueOnce(running);
        read.mockResolvedValue({ ...running, status: "cancelled" });
        const { controller } = watch(100);
        await tick(100);
        await tick(100);
        expect(controller.signal.aborted).toBe(false);
        await tick(100);
        expect(controller.signal.aborted).toBe(true);
        expect(read).toHaveBeenCalledTimes(3);
    });
});

describe("errors", () => {
    it("survives a failed poll and tries again", async () => {
        read.mockRejectedValueOnce(new Error("network secret"))
            .mockResolvedValue(cancelRequested);
        const { controller } = watch(100);
        await tick(100);
        expect(controller.signal.aborted).toBe(false);
        expect(vi.getTimerCount()).toBe(1);
        await tick(100);
        expect(read).toHaveBeenCalledTimes(2);
        expect(controller.signal.aborted).toBe(true);
    });

    it("keeps trying through repeated failures without aborting", async () => {
        read.mockRejectedValue(new Error("down"));
        const { controller, dispose } = watch(100);
        await tick(1_000);
        expect(read).toHaveBeenCalledTimes(10);
        expect(controller.signal.aborted).toBe(false);
        dispose();
    });

    it("survives a repository that throws at once", async () => {
        read.mockImplementationOnce(() => {
            throw new TypeError("bad call");
        });
        read.mockResolvedValue(running);
        const { dispose } = watch(100);
        await tick(200);
        expect(read).toHaveBeenCalledTimes(2);
        dispose();
    });
});

describe("disposal", () => {
    it("cancels the pending poll", async () => {
        read.mockResolvedValue(running);
        const { dispose } = watch(100);
        expect(vi.getTimerCount()).toBe(1);
        dispose();
        expect(vi.getTimerCount()).toBe(0);
        await tick(10_000);
        expect(read).not.toHaveBeenCalled();
    });

    it("may be called again, and after the watch ended", async () => {
        read.mockResolvedValue(cancelRequested);
        const { dispose } = watch(100);
        await tick(100);
        expect(() => {
            dispose();
            dispose();
        }).not.toThrow();
    });

    it("ignores a poll that was under way, even one that found a request", async () => {
        let finish: (state: WorkflowRunControlState) => void = () => {};
        read.mockImplementation(
            () =>
                new Promise((resolve) => {
                    finish = resolve;
                }),
        );
        const { controller, dispose } = watch(100);
        await tick(100);
        expect(read).toHaveBeenCalledTimes(1);

        dispose();
        finish(cancelRequested);
        await settle();
        expect(controller.signal.aborted).toBe(false);
        expect(vi.getTimerCount()).toBe(0);
        await tick(10_000);
        expect(read).toHaveBeenCalledTimes(1);
    });

    it("schedules nothing when a poll under way fails after disposal", async () => {
        let fail: (reason: unknown) => void = () => {};
        read.mockImplementation(
            () =>
                new Promise((_resolve, reject) => {
                    fail = reject;
                }),
        );
        const { dispose } = watch(100);
        await tick(100);
        dispose();
        fail(new Error("late"));
        await settle();
        expect(vi.getTimerCount()).toBe(0);
    });
});

describe("a controller aborted by something else", () => {
    it("stops the watch at once, so no timer is left", async () => {
        read.mockResolvedValue(running);
        const { controller } = watch(100);
        expect(vi.getTimerCount()).toBe(1);
        controller.abort(new DOMException("late", "TimeoutError"));
        expect(vi.getTimerCount()).toBe(0);
        await tick(10_000);
        expect(read).not.toHaveBeenCalled();
    });

    it("does not start when the controller has already aborted", async () => {
        const controller = new AbortController();
        controller.abort();
        watchRunCancellation({
            supabase,
            userId: USER_ID,
            runId: RUN_ID,
            controller,
            intervalMs: 100,
        });
        expect(vi.getTimerCount()).toBe(0);
        await tick(10_000);
        expect(read).not.toHaveBeenCalled();
    });

    it("does not abort again after a poll under way when it was aborted", async () => {
        let finish: (state: WorkflowRunControlState) => void = () => {};
        read.mockImplementation(
            () =>
                new Promise((resolve) => {
                    finish = resolve;
                }),
        );
        const { controller } = watch(100);
        await tick(100);
        const timeout = new DOMException("late", "TimeoutError");
        controller.abort(timeout);
        finish(cancelRequested);
        await settle();
        expect(controller.signal.reason).toBe(timeout);
    });
});
