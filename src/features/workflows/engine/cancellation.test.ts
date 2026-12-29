import { describe, expect, it, vi } from "vitest";
import type { WorkflowEvent } from "@/features/workflows/engine/events";
import { replayEvents } from "@/features/workflows/engine/replay";
import {
    fakeHandlers,
    run,
    trace,
} from "@/features/workflows/engine/test-helpers";
import type {
    HandlerContext,
    HandlerResult,
} from "@/features/workflows/engine/types";

const timeoutReason = () => new DOMException("late", "TimeoutError");

/** An agent handler that settles only when the test says so. */
function pendingAgent() {
    const handlers = fakeHandlers();
    let context: HandlerContext | undefined;
    let settle = {} as {
        resolve: (result: HandlerResult) => void;
        reject: (error: unknown) => void;
    };
    handlers.agent.mockImplementation(
        (_request, received) =>
            new Promise((resolve, reject) => {
                context = received;
                settle = { resolve, reject };
            }),
    );
    return { handlers, settle: () => settle, context: () => context };
}

/** Starts the linear run and aborts once the agent handler is waiting. */
async function abortWhilePending(reason?: unknown) {
    const controller = new AbortController();
    const pending = pendingAgent();
    const events: WorkflowEvent[] = [];
    const running = run({
        handlers: pending.handlers,
        signal: controller.signal,
        onEvent: (event) => {
            events.push(event);
        },
    });
    await vi.waitFor(() => expect(pending.handlers.agent).toHaveBeenCalled());
    controller.abort(reason);
    return { ...pending, events, result: (await running).result };
}

const failedWith = (code: string, nodeId = "ai") => ({
    status: "failed",
    failure: { nodeId, error: { code } },
});

describe("cancellation", () => {
    it.each([
        ["RUN_CANCELLED", undefined],
        ["RUN_TIMEOUT", timeoutReason()],
    ])("fails a run aborted before it starts as %s", async (code, reason) => {
        const controller = new AbortController();
        controller.abort(reason);
        const handlers = fakeHandlers();

        const { result, events } = await run({
            handlers,
            signal: controller.signal,
        });

        expect(result).toMatchObject(failedWith(code, "in"));
        expect(trace(events)).toEqual([
            "run.started",
            "node.failed:in",
            "node.skipped:ai",
            "node.skipped:up",
            "node.skipped:out",
            "run.failed",
        ]);
        expect(handlers.agent).not.toHaveBeenCalled();
        expect(replayEvents(events).status).toBe("failed");
    });

    it("does not start the next node after an abort between nodes", async () => {
        const controller = new AbortController();
        const handlers = fakeHandlers();
        const events: WorkflowEvent[] = [];

        const { result } = await run({
            handlers,
            signal: controller.signal,
            onEvent: (event) => {
                events.push(event);
                if (trace([event])[0] === "node.completed:in") {
                    controller.abort();
                }
            },
        });

        expect(result).toMatchObject(failedWith("RUN_CANCELLED"));
        expect(trace(events)).not.toContain("node.started:ai");
        expect(handlers.agent).not.toHaveBeenCalled();
        expect(replayEvents(events).status).toBe("failed");
    });

    it("does not call the handler if aborted while the start is stored", async () => {
        const controller = new AbortController();
        const handlers = fakeHandlers();
        const events: WorkflowEvent[] = [];

        const { result } = await run({
            handlers,
            signal: controller.signal,
            onEvent: (event) => {
                events.push(event);
                if (trace([event])[0] === "node.started:ai") controller.abort();
            },
        });

        expect(result).toMatchObject(failedWith("RUN_CANCELLED"));
        expect(handlers.agent).not.toHaveBeenCalled();
        expect(replayEvents(events).nodes.ai.status).toBe("failed");
    });

    it.each([
        ["RUN_CANCELLED", undefined],
        ["RUN_CANCELLED", "user pressed stop"],
        ["RUN_TIMEOUT", timeoutReason()],
    ])("stops waiting for a hung handler: %s", async (code, reason) => {
        const { result, events, context } = await abortWhilePending(reason);

        expect(result).toMatchObject(failedWith(code));
        expect(context()?.signal.aborted).toBe(true);
        expect(trace(events).slice(-4)).toEqual([
            "node.failed:ai",
            "node.skipped:up",
            "node.skipped:out",
            "run.failed",
        ]);
        expect(replayEvents(events).failure?.error.code).toBe(code);
    });

    it("records a real AbortSignal.timeout as a timeout", async () => {
        const { handlers } = pendingAgent();

        const { result } = await run({
            handlers,
            signal: AbortSignal.timeout(20),
        });

        expect(result).toMatchObject(failedWith("RUN_TIMEOUT"));
    });

    it.each(["resolves", "rejects"])(
        "ignores a handler that %s after the abort",
        async (outcome) => {
            const { handlers, events, result, settle } =
                await abortWhilePending();
            const eventsAtAbort = structuredClone(events);
            const resultAtAbort = structuredClone(result);

            if (outcome === "resolves") settle().resolve({ output: "late" });
            else settle().reject(new Error("late"));
            await new Promise((resolve) => setTimeout(resolve, 10));

            expect(events).toEqual(eventsAtAbort);
            expect(result).toEqual(resultAtAbort);
            expect(handlers.tool).not.toHaveBeenCalled();
        },
    );

    it.each(["returns", "throws"])(
        "reports the abort when the handler aborts and then %s",
        async (outcome) => {
            const controller = new AbortController();
            const handlers = fakeHandlers();
            handlers.agent.mockImplementation(async () => {
                controller.abort();
                if (outcome === "throws") throw new Error("aborted");
                return { output: "too late" };
            });

            const { result, events } = await run({
                handlers,
                signal: controller.signal,
            });

            expect(result).toMatchObject(failedWith("RUN_CANCELLED"));
            expect(JSON.stringify(events)).not.toContain("too late");
        },
    );

    it("removes its abort listeners", async () => {
        const controller = new AbortController();
        const added = vi.spyOn(controller.signal, "addEventListener");
        const removed = vi.spyOn(controller.signal, "removeEventListener");

        const { result } = await run({ signal: controller.signal });

        expect(result.status).toBe("succeeded");
        expect(added).toHaveBeenCalledTimes(2);
        expect(removed).toHaveBeenCalledTimes(2);
    });

    it("keeps a finished run successful", async () => {
        const controller = new AbortController();
        const events: WorkflowEvent[] = [];

        const { result } = await run({
            signal: controller.signal,
            onEvent: (event) => {
                events.push(event);
                if (trace([event])[0] === "node.completed:out") {
                    controller.abort();
                }
            },
        });

        expect(result.status).toBe("succeeded");
        expect(replayEvents(events).status).toBe("succeeded");
    });
});
