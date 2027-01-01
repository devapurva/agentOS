import { describe, expect, it } from "vitest";
import type { WorkflowEvent } from "@/features/workflows/engine/events";
import { ReplayError, replayEvents } from "@/features/workflows/engine/replay";
import type { ResumeResult } from "@/features/workflows/engine/types";
import {
    approving,
    branching,
    configured,
    contains,
    decision,
    definition,
    edge,
    fakeHandlers,
    linear,
    node,
    resume,
    run,
    trace,
} from "@/features/workflows/engine/test-helpers";

const approvals = { allowApprovals: true };
const LINEAR_OUTPUT = { nodeId: "out", output: "AI(HI)" };

/** Pauses in front of the named node. */
const pauseBefore = (nodeId: string) => ({
    shouldPause: ({ nextNodeId }: { nextNodeId: string }) =>
        nextNodeId === nodeId,
});

const pausedLinear = async () =>
    (await run({ ...pauseBefore("up") })).events;
const pausedApproval = async () =>
    (await run({ definition: approving, ...approvals })).events;

describe("uninterrupted runs", () => {
    it("are unchanged by a pause check that never asks for a pause", async () => {
        const plain = await run();
        const checked = await run({ shouldPause: () => false });

        expect(checked.events).toEqual(plain.events);
        expect(checked.result).toEqual(plain.result);
    });

    it("still refuse approval nodes unless the caller allows them", async () => {
        const { result, events } = await run({ definition: approving });

        expect(result).toMatchObject({
            status: "rejected",
            issues: [{ code: "unsupported_node", nodeId: "ok" }],
        });
        expect(events).toEqual([]);
    });
});

describe("manual pause", () => {
    it("pauses after a completed node and keeps the progress", async () => {
        const handlers = fakeHandlers();
        const { result, events } = await run({
            handlers,
            ...pauseBefore("up"),
        });

        expect(result).toEqual({
            status: "paused",
            reason: "manual",
            nodeId: "up",
        });
        expect(trace(events)).toEqual([
            "run.started",
            "node.started:in",
            "node.completed:in",
            "node.started:ai",
            "node.completed:ai",
            "run.paused",
        ]);
        expect(events.at(-1)).toMatchObject({ payload: { reason: "manual" } });
        expect(handlers.tool).not.toHaveBeenCalled();

        const state = replayEvents(events);
        expect(state).toMatchObject({ status: "paused", pauseReason: "manual" });
        expect(state.nodes.ai).toMatchObject({
            status: "succeeded",
            output: "ai(hi)",
        });
        expect(state.nodes.up).toEqual({ status: "pending" });
    });

    it("can pause before the first node", async () => {
        const { result, events } = await run({ shouldPause: () => true });

        expect(result).toMatchObject({ status: "paused", nodeId: "in" });
        expect(trace(events)).toEqual(["run.started", "run.paused"]);
    });

    it("asks only between nodes, never while one is working", async () => {
        const asked: string[] = [];
        const events: WorkflowEvent[] = [];
        await run({
            onEvent: (event) => {
                events.push(event);
            },
            shouldPause: ({ nextNodeId }) => {
                asked.push(`${nextNodeId} after ${trace(events).at(-1)}`);
                return false;
            },
        });

        expect(asked).toEqual([
            "in after run.started",
            "ai after node.completed:in",
            "up after node.completed:ai",
            "out after node.completed:up",
        ]);
    });

    it("lets a node in flight finish when a pause is requested meanwhile", async () => {
        let requested = false;
        const handlers = fakeHandlers();
        handlers.agent.mockImplementation(async () => {
            requested = true;
            return { output: "done" };
        });

        const { result, events } = await run({
            handlers,
            shouldPause: () => requested,
        });

        expect(result).toMatchObject({ status: "paused", nodeId: "up" });
        expect(replayEvents(events).nodes.ai).toMatchObject({
            status: "succeeded",
            output: "done",
        });
    });

    it("prefers success to a pause requested during the last node", async () => {
        let requested = false;
        const { result, events } = await run({
            onEvent: (event) => {
                if (event.type === "node.started" && event.nodeId === "out") {
                    requested = true;
                }
            },
            shouldPause: () => requested,
        });

        expect(result).toEqual({ status: "succeeded", outputs: [LINEAR_OUTPUT] });
        expect(trace(events)).not.toContain("run.paused");
    });

    it("does not pause a run that is already failing", async () => {
        const handlers = fakeHandlers();
        handlers.agent.mockRejectedValue(new Error("boom"));

        const { result, events } = await run({
            handlers,
            shouldPause: ({ nextNodeId }) => nextNodeId === "out",
        });

        expect(result.status).toBe("failed");
        expect(trace(events)).not.toContain("run.paused");
    });

    it("does not pause a cancelled run", async () => {
        const { result } = await run({
            signal: AbortSignal.abort(),
            shouldPause: () => true,
        });

        expect(result).toMatchObject({ status: "failed" });
    });

    it("stops with the error if the pause check fails, leaving a resumable history", async () => {
        const events: WorkflowEvent[] = [];
        const failing = run({
            onEvent: (event) => {
                events.push(event);
            },
            shouldPause: ({ nextNodeId }) => {
                if (nextNodeId === "up") throw new Error("database down");
                return false;
            },
        });

        await expect(failing).rejects.toThrow("database down");
        expect(trace(events).at(-1)).toBe("node.completed:ai");
        const { result } = await resume(events);
        expect(result).toEqual({ status: "succeeded", outputs: [LINEAR_OUTPUT] });
    });

    it("resumes from a manually paused history", async () => {
        const events = await pausedLinear();
        const handlers = fakeHandlers();

        const { result, emitted, all } = await resume(events, { handlers });

        expect(result).toEqual({ status: "succeeded", outputs: [LINEAR_OUTPUT] });
        expect(trace(emitted)).toEqual([
            "run.resumed",
            "node.started:up",
            "node.completed:up",
            "node.started:out",
            "node.completed:out",
            "run.succeeded",
        ]);
        expect(emitted[0]).toMatchObject({ payload: { reason: "paused" } });
        expect(handlers.agent).not.toHaveBeenCalled();
        expect(replayEvents(all).status).toBe("succeeded");
    });

    it("can pause again after resuming", async () => {
        const first = await pausedLinear();

        const { result, all } = await resume(first, {
            shouldPause: ({ nextNodeId }) => nextNodeId === "out",
        });
        expect(result).toMatchObject({ status: "paused", nodeId: "out" });

        const last = await resume(all);
        expect(last.result.status).toBe("succeeded");
        expect(trace(last.all).filter((t) => t === "run.resumed")).toHaveLength(2);
        expect(replayEvents(last.all).status).toBe("succeeded");
    });
});

describe("approval", () => {
    it("waits at an approval node and pauses the run", async () => {
        const handlers = fakeHandlers();
        const { result, events } = await run({
            definition: approving,
            handlers,
            ...approvals,
        });

        expect(result).toEqual({
            status: "paused",
            reason: "approval",
            nodeId: "ok",
        });
        expect(trace(events).slice(-3)).toEqual([
            "node.started:ok",
            "node.waiting:ok",
            "run.paused",
        ]);
        expect(events.at(-1)).toMatchObject({ payload: { reason: "approval" } });
        expect(handlers.tool).not.toHaveBeenCalled();

        const state = replayEvents(events);
        expect(state).toMatchObject({ status: "paused", pauseReason: "approval" });
        // The content to approve is the node's input.
        expect(state.nodes.ok).toEqual({ status: "waiting", input: "ai(hi)" });
    });

    it("continues after an approval, passing its input on", async () => {
        const events = await pausedApproval();
        const handlers = fakeHandlers();

        const { result, emitted, all } = await resume(
            [...events, decision(events, "ok", "approved")],
            { definition: approving, handlers, ...approvals },
        );

        expect(result).toEqual({ status: "succeeded", outputs: [LINEAR_OUTPUT] });
        expect(trace(emitted)).toEqual([
            "run.resumed",
            "node.completed:ok",
            "node.started:up",
            "node.completed:up",
            "node.started:out",
            "node.completed:out",
            "run.succeeded",
        ]);
        expect(emitted[1]).toMatchObject({ payload: { output: "ai(hi)" } });
        expect(handlers.agent).not.toHaveBeenCalled();
        expect(replayEvents(all).nodes.ok).toMatchObject({
            status: "succeeded",
            decision: "approved",
        });
    });

    it("fails the node when the approval is rejected, and skips the rest", async () => {
        const events = await pausedApproval();
        const handlers = fakeHandlers();

        const { result, emitted, all } = await resume(
            [...events, decision(events, "ok", "rejected")],
            { definition: approving, handlers, ...approvals },
        );

        expect(result).toEqual({
            status: "failed",
            failure: {
                nodeId: "ok",
                error: {
                    code: "APPROVAL_REJECTED",
                    message: "The approval was rejected.",
                },
            },
        });
        expect(trace(emitted)).toEqual([
            "run.resumed",
            "node.failed:ok",
            "node.skipped:up",
            "node.skipped:out",
            "run.failed",
        ]);
        expect(handlers.tool).not.toHaveBeenCalled();
        expect(replayEvents(all)).toMatchObject({
            status: "failed",
            failure: { nodeId: "ok" },
        });
    });

    it("cannot be resumed without a decision, and emits nothing", async () => {
        const events = await pausedApproval();
        const handlers = fakeHandlers();

        const { result, emitted } = await resume(events, {
            definition: approving,
            handlers,
            ...approvals,
        });

        expect(result).toEqual({
            status: "not_resumable",
            reason: "approval_pending",
        });
        expect(emitted).toEqual([]);
        expect(handlers.agent).not.toHaveBeenCalled();
        expect(handlers.tool).not.toHaveBeenCalled();
    });

    it("cannot be resumed without a decision even if the pause was never recorded", async () => {
        const events = (await pausedApproval()).slice(0, -1);

        const { result } = await resume(events, {
            definition: approving,
            ...approvals,
        });

        expect(result).toMatchObject({ reason: "approval_pending" });
    });

    it("applies a decision recorded before the pause was", async () => {
        const events = (await pausedApproval()).slice(0, -1);

        const { result, emitted } = await resume(
            [...events, decision(events, "ok", "approved")],
            { definition: approving, ...approvals },
        );

        expect(result.status).toBe("succeeded");
        expect(emitted[0]).toMatchObject({ payload: { reason: "interrupted" } });
    });

    it("applies a decision to a resumed run that was interrupted meanwhile", async () => {
        const events = await pausedApproval();
        const approved = [...events, decision(events, "ok", "approved")];
        const first = await resume(approved, {
            definition: approving,
            ...approvals,
        });

        // The resume itself stopped right after run.resumed and node.completed.
        const cut = first.all.slice(0, approved.length + 2);
        const again = await resume(cut, { definition: approving, ...approvals });

        expect(again.result).toEqual({
            status: "succeeded",
            outputs: [LINEAR_OUTPUT],
        });
        expect(trace(again.emitted)[0]).toBe("run.resumed");
        expect(trace(again.all).filter((t) => t === "node.completed:ok")).toHaveLength(1);
    });

    it("does not stop at an approval that is on a branch not taken", async () => {
        const gated = configured(
            definition(
                [
                    node("i", "input"),
                    node("j", "condition"),
                    node("k", "approval"),
                    node("o", "output"),
                ],
                [
                    edge("i", "j"),
                    edge("j", "k", "true"),
                    edge("k", "o"),
                    edge("j", "o", "false"),
                ],
            ),
            { j: contains("review") },
        );

        const skip = await run({
            definition: gated,
            input: "no",
            ...approvals,
        });
        expect(skip.result.status).toBe("succeeded");
        expect(trace(skip.events)).toContain("node.skipped:k");

        const wait = await run({
            definition: gated,
            input: "review me",
            ...approvals,
        });
        expect(wait.result).toMatchObject({ status: "paused", nodeId: "k" });
    });
});

describe("recovery of an interrupted node", () => {
    // run.started, in (2 events), ai started.
    const interruptedAt = async (length: number) =>
        (await run()).events.slice(0, length);

    it("runs only the node that was in flight", async () => {
        const events = await interruptedAt(4);
        const handlers = fakeHandlers();

        const { result, emitted, all } = await resume(events, { handlers });

        expect(result).toEqual({ status: "succeeded", outputs: [LINEAR_OUTPUT] });
        expect(trace(emitted)).toEqual([
            "run.resumed",
            "node.started:ai",
            "node.completed:ai",
            "node.started:up",
            "node.completed:up",
            "node.started:out",
            "node.completed:out",
            "run.succeeded",
        ]);
        expect(emitted[0]).toMatchObject({ payload: { reason: "interrupted" } });
        expect(handlers.agent).toHaveBeenCalledTimes(1);
        expect(handlers.agent.mock.calls[0][0]).toMatchObject({
            nodeId: "ai",
            input: "hi",
        });
        expect(replayEvents(all).status).toBe("succeeded");
    });

    it("does not pause a node it is recovering", async () => {
        const events = await interruptedAt(4);

        const { result, emitted } = await resume(events, {
            shouldPause: () => true,
        });

        expect(result).toMatchObject({ status: "paused", nodeId: "up" });
        expect(trace(emitted)).toEqual([
            "run.resumed",
            "node.started:ai",
            "node.completed:ai",
            "run.paused",
        ]);
    });

    it("gives up on the node if the run was cancelled meanwhile", async () => {
        const events = await interruptedAt(4);
        const handlers = fakeHandlers();

        const { result, emitted, all } = await resume(events, {
            handlers,
            signal: AbortSignal.abort(),
        });

        expect(result).toMatchObject({
            status: "failed",
            failure: { nodeId: "ai", error: { code: "RUN_CANCELLED" } },
        });
        expect(trace(emitted)).toEqual([
            "run.resumed",
            "node.failed:ai",
            "node.skipped:up",
            "node.skipped:out",
            "run.failed",
        ]);
        expect(handlers.agent).not.toHaveBeenCalled();
        expect(replayEvents(all).status).toBe("failed");
    });

    it("recovers an approval that started but never began waiting", async () => {
        const events = (await pausedApproval()).slice(0, 6);

        const { result, emitted } = await resume(events, {
            definition: approving,
            ...approvals,
        });

        expect(result).toMatchObject({ status: "paused", nodeId: "ok" });
        expect(trace(emitted)).toEqual([
            "run.resumed",
            "node.started:ok",
            "node.waiting:ok",
            "run.paused",
        ]);
    });

    it("recovers a run that stopped between two nodes", async () => {
        const events = await interruptedAt(5);

        const { result, emitted } = await resume(events);

        expect(result.status).toBe("succeeded");
        expect(emitted[0]).toMatchObject({ payload: { reason: "interrupted" } });
        expect(trace(emitted)[1]).toBe("node.started:up");
    });

    it("can be interrupted and recovered again", async () => {
        const events = await interruptedAt(4);
        const first = await resume(events);
        // Stopped again in the same node, right after it restarted.
        const again = await resume(first.all.slice(0, events.length + 2));

        expect(again.result.status).toBe("succeeded");
        expect(trace(again.all).filter((t) => t === "run.resumed")).toHaveLength(2);
        expect(replayEvents(again.all).status).toBe("succeeded");
    });
});

describe("continuing the history", () => {
    it("numbers what it adds from the last stored event, without gaps", async () => {
        const events = await pausedLinear();

        const { emitted, all } = await resume(events);

        expect(emitted[0].seq).toBe(events.length + 1);
        expect(all.map(({ seq }) => seq)).toEqual(all.map((_, i) => i + 1));
        expect(emitted.every(({ runId }) => runId === "run-1")).toBe(true);
    });

    it("delivers events through the sink in order and awaits it", async () => {
        const events = await pausedLinear();
        const order: string[] = [];

        await resume(events, {
            onEvent: async (event) => {
                order.push(`start ${event.seq}`);
                await Promise.resolve();
                order.push(`end ${event.seq}`);
            },
        });

        expect(order.slice(0, 4)).toEqual([
            `start ${events.length + 1}`,
            `end ${events.length + 1}`,
            `start ${events.length + 2}`,
            `end ${events.length + 2}`,
        ]);
    });

    it("stops and rejects if the sink does", async () => {
        const events = await pausedLinear();
        const handlers = fakeHandlers();

        await expect(
            resume(events, {
                handlers,
                onEvent: () => {
                    throw new Error("store full");
                },
            }),
        ).rejects.toThrow("store full");
        expect(handlers.tool).not.toHaveBeenCalled();
    });

    it("refuses a run that has ended", async () => {
        const { events } = await run();

        const { result, emitted } = await resume(events);

        expect(result).toEqual({ status: "not_resumable", reason: "finished" });
        expect(emitted).toEqual([]);
    });

    it("refuses a run that has failed", async () => {
        const handlers = fakeHandlers();
        handlers.agent.mockRejectedValue(new Error("boom"));
        const { events } = await run({ handlers });

        expect((await resume(events)).result).toMatchObject({
            reason: "finished",
        });
    });

    it("rejects a definition that cannot run, without reading the history", async () => {
        const { result, emitted } = await resume(["garbage"], {
            definition: { nodes: [] },
        });

        expect(result.status).toBe("rejected");
        expect(emitted).toEqual([]);
    });

    it("rejects a history that belongs to another run", async () => {
        const events = await pausedLinear();

        await expect(resume(events, { runId: "run-2" })).rejects.toThrow(
            ReplayError,
        );
    });

    it("rejects a malformed run ID", async () => {
        await expect(resume([], { runId: "" })).rejects.toThrow(TypeError);
    });

    it("refuses an approval workflow unless the caller allows approvals", async () => {
        const events = await pausedApproval();

        const { result } = await resume(
            [...events, decision(events, "ok", "approved")],
            { definition: approving },
        );

        expect(result).toMatchObject({
            status: "rejected",
            issues: [{ code: "unsupported_node" }],
        });
    });
});

/**
 * Every way the history of an uninterrupted run can be cut short, resumed and
 * then compared with the run that was never interrupted.
 */
describe("resuming from every event boundary", () => {
    const scenarios = [
        {
            name: "a linear run",
            options: {},
        },
        {
            name: "the true branch",
            options: { definition: branching, input: "urgent" },
        },
        {
            name: "the false branch",
            options: { definition: branching, input: "later" },
        },
        {
            name: "a run that fails",
            options: {
                handlers: (() => {
                    const handlers = fakeHandlers();
                    handlers.agent.mockRejectedValue(new Error("boom"));
                    return handlers;
                })(),
            },
        },
    ];

    it.each(scenarios)(
        "gives the same result as an uninterrupted run: $name",
        async ({ options }) => {
            const whole = await run(options);
            const expected = replayEvents(whole.events);
            const definitionUnderTest = options.definition ?? linear;

            // The last event ends the run, so a resume has nothing to do.
            for (let length = 1; length < whole.events.length; length++) {
                const prefix = whole.events.slice(0, length);
                const handlers = fakeHandlers();
                handlers.agent.mockImplementation(
                    options.handlers?.agent.getMockImplementation() ??
                        handlers.agent.getMockImplementation()!,
                );

                const resumed = await resume(prefix, {
                    definition: definitionUnderTest,
                    handlers,
                });

                const at = `after ${length} events (${trace(prefix).at(-1)})`;
                expect(resumed.result, at).toEqual(whole.result);
                const final = replayEvents(resumed.all);
                expect(final.status, at).toBe(expected.status);
                expect(final.outputs, at).toEqual(expected.outputs);
                expect(final.failure, at).toEqual(expected.failure);
                expect(final.nodes, at).toEqual(expected.nodes);
            }
        },
    );

    it("never runs a finished node again", async () => {
        const whole = await run();

        for (let length = 1; length < whole.events.length; length++) {
            const prefix = whole.events.slice(0, length);
            const { nodes } = replayEvents(prefix);
            const handlers = fakeHandlers();

            await resume(prefix, { handlers });

            const called = (fn: typeof handlers.agent | typeof handlers.tool) =>
                fn.mock.calls.map(([request]) => request.nodeId);
            const at = `after ${length} events`;
            expect(called(handlers.agent), at).toEqual(
                nodes.ai.status === "succeeded" ? [] : ["ai"],
            );
            expect(called(handlers.tool), at).toEqual(
                nodes.up.status === "succeeded" ? [] : ["up"],
            );
        }
    });

    it("gives the same result when an approval run is cut anywhere", async () => {
        const whole = await run({ definition: approving, ...approvals });
        const events = whole.events;
        const approved = [...events, decision(events, "ok", "approved")];
        const uninterrupted = await resume(approved, {
            definition: approving,
            ...approvals,
        });
        const expected = replayEvents(uninterrupted.all);
        expect(expected.status).toBe("succeeded");

        // Cut the resumed history anywhere after the decision was recorded.
        for (let length = approved.length; length < uninterrupted.all.length; length++) {
            const prefix = uninterrupted.all.slice(0, length);
            const again = await resume(prefix, {
                definition: approving,
                ...approvals,
            });
            const at = `after ${length} events (${trace(prefix).at(-1)})`;

            expect(again.result, at).toEqual(uninterrupted.result);
            const final = replayEvents(again.all);
            expect(final.outputs, at).toEqual(expected.outputs);
            expect(final.nodes.ok.status, at).toBe("succeeded");
            expect(trace(again.all).filter((t) => t === "node.completed:ok"), at).toHaveLength(1);
        }
    });

    it("runs each node once across a chain of one-node resumes", async () => {
        const handlers = fakeHandlers();
        // Lets one node run per call, then asks for a pause before the next.
        const oneNode = () => {
            let asked = 0;
            return () => ++asked > 1;
        };
        const first = await run({ handlers, shouldPause: () => true });
        let result: ResumeResult = first.result;
        let events: WorkflowEvent[] = first.events;
        let resumes = 0;

        while (result.status === "paused") {
            const resumed = await resume(events, {
                handlers,
                shouldPause: oneNode(),
            });
            result = resumed.result;
            events = resumed.all;
            resumes += 1;
            expect(resumes).toBeLessThan(10);
        }

        expect(result).toEqual({ status: "succeeded", outputs: [LINEAR_OUTPUT] });
        expect(handlers.agent).toHaveBeenCalledTimes(1);
        expect(handlers.tool).toHaveBeenCalledTimes(1);
        expect(replayEvents(events).status).toBe("succeeded");
    });
});
