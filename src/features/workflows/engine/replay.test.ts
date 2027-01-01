import { describe, expect, it } from "vitest";
import type { WorkflowEvent } from "@/features/workflows/engine/events";
import {
    ReplayError,
    replayEvents,
} from "@/features/workflows/engine/replay";
import {
    definition,
    edge,
    fakeHandlers,
    node,
    run,
} from "@/features/workflows/engine/test-helpers";

const succeeded = async () => (await run()).events;
const failed = async () => {
    const handlers = fakeHandlers();
    handlers.agent.mockRejectedValue(new Error("boom"));
    return (await run({ handlers })).events;
};

/** Copies the events, renumbers them and keeps them otherwise as edited. */
const renumber = (events: object[]) =>
    events.map((event, i) => ({ ...event, seq: i + 1 }));

describe("replayEvents", () => {
    it("rebuilds a successful run", async () => {
        const state = replayEvents(await succeeded());

        expect(state).toMatchObject({
            runId: "run-1",
            status: "succeeded",
            input: "hi",
            outputs: [{ nodeId: "out", output: "AI(HI)" }],
        });
        expect(state.nodes.ai).toEqual({
            status: "succeeded",
            input: "hi",
            output: "ai(hi)",
        });
    });

    it("rebuilds a failed run", async () => {
        const state = replayEvents(await failed());

        expect(state.status).toBe("failed");
        expect(state.failure?.nodeId).toBe("ai");
        expect(state.nodes.ai).toMatchObject({
            status: "failed",
            input: "hi",
            error: { code: "NODE_FAILED" },
        });
        expect(state.nodes.up).toEqual({
            status: "skipped",
            skipReason: "run_failed",
        });
    });

    it("reports a history that stops early as still running", async () => {
        const state = replayEvents((await succeeded()).slice(0, 4));

        expect(state.status).toBe("running");
        expect(state.nodes.ai.status).toBe("running");
        expect(state.nodes.up.status).toBe("pending");
    });

    it("survives being stored as JSON", async () => {
        const events = await succeeded();

        expect(replayEvents(JSON.parse(JSON.stringify(events)))).toEqual(
            replayEvents(events),
        );
    });

    it("keeps node IDs that clash with object internals", async () => {
        const { events } = await run({
            definition: definition(
                [node("__proto__", "input"), node("constructor", "output")],
                [edge("__proto__", "constructor")],
            ),
            config: {},
        });

        const state = replayEvents(events);
        expect(Object.keys(state.nodes)).toEqual(["__proto__", "constructor"]);
        expect(state.status).toBe("succeeded");
    });

    // Indexes: 0 run.started, 1-2 input, 3-4 agent, 5-6 tool, 7-8 output, 9 end.
    type Corrupt = (events: WorkflowEvent[]) => unknown[];
    const change = (index: number, patch: object): Corrupt => (events) =>
        events.map((event, i) => (i === index ? { ...event, ...patch } : event));

    it.each<[string, Corrupt]>([
        ["success with no outputs", change(9, { payload: { outputs: [] } })],
        [
            "a pending node failing with an ordinary error",
            (e) =>
                renumber([
                    ...e.slice(0, 3),
                    {
                        ...e[3],
                        type: "node.failed",
                        payload: { error: { code: "NODE_FAILED", message: "x" } },
                    },
                ]),
        ],
        ["no events", () => []],
        ["a missing first event", (e) => e.slice(1)],
        ["a gap", (e) => e.filter((_, i) => i !== 2)],
        ["a duplicate", (e) => [...e.slice(0, 3), ...e.slice(2)]],
        ["events out of order", (e) => [e[0], e[2], e[1], ...e.slice(3)]],
        ["a wrong sequence number", change(3, { seq: 9 })],
        ["a second start", (e) => renumber([e[0], e[0]])],
        ["a different run ID", change(2, { runId: "other" })],
        ["an unknown event type", change(1, { type: "node.paused" })],
        ["a missing payload", change(1, { payload: undefined })],
        ["a non-text output", change(2, { payload: { output: 1 } })],
        ["an unknown node", change(1, { nodeId: "gone" })],
        ["a node out of order", change(3, { nodeId: "up" })],
        [
            "a completion without a start",
            (e) => renumber([e[0], ...e.slice(2)]),
        ],
        [
            "an event after the end",
            (e) => renumber([...e, e[8]]),
        ],
        [
            "success with unfinished nodes",
            (e) => renumber([...e.slice(0, 5), e[9]]),
        ],
        [
            "outputs that differ from the node results",
            change(9, { payload: { outputs: [{ nodeId: "out", output: "?" }] } }),
        ],
        [
            "a skip blamed on a failure that didn't happen",
            (e) =>
                renumber([
                    e[0],
                    {
                        ...e[1],
                        type: "node.skipped",
                        payload: { reason: "run_failed" },
                    },
                ]),
        ],
    ])("rejects %s", async (_case, corrupt) => {
        const events = corrupt(await succeeded());

        expect(() => replayEvents(events)).toThrow(ReplayError);
    });

    // Indexes: 3 agent started, 4 agent failed, 5-6 skips, 7 run.failed.
    it.each<[string, Corrupt]>([
        [
            "work after a failure",
            (e) => renumber([...e.slice(0, 5), { ...e[3], nodeId: "up" }]),
        ],
        [
            "a second failure",
            (e) =>
                renumber([
                    ...e.slice(0, 5),
                    {
                        ...e[4],
                        nodeId: "up",
                        payload: {
                            error: { code: "RUN_CANCELLED", message: "x" },
                        },
                    },
                ]),
        ],
        [
            "success after a failure",
            change(7, { type: "run.succeeded", payload: { outputs: [] } }),
        ],
        [
            "a branch skip after a failure",
            change(5, { payload: { reason: "branch_not_taken" } }),
        ],
        [
            "a run failure that names another error",
            change(7, {
                payload: { nodeId: "ai", error: { code: "X", message: "x" } },
            }),
        ],
    ])("rejects %s", async (_case, corrupt) => {
        const events = corrupt(await failed());

        expect(() => replayEvents(events)).toThrow(ReplayError);
    });
});
