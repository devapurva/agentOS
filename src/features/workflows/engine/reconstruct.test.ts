import { describe, expect, it } from "vitest";
import type { WorkflowEvent } from "@/features/workflows/engine/events";
import { reconstructRun } from "@/features/workflows/engine/reconstruct";
import { ReplayError } from "@/features/workflows/engine/replay";
import {
    approving,
    branching,
    configured,
    decision,
    definition,
    edge,
    linear,
    node,
    resume,
    run,
} from "@/features/workflows/engine/test-helpers";

const approvals = { allowApprovals: true };

type Corrupt = (events: WorkflowEvent[]) => unknown[];
const renumber = (events: object[]) =>
    events.map((event, i) => ({ ...event, seq: i + 1 }));
const change =
    (index: number, patch: object): Corrupt =>
    (events) =>
        events.map((event, i) => (i === index ? { ...event, ...patch } : event));
/** An event copied from another, as a new one for the same run. */
const like = (event: WorkflowEvent, patch: object) => ({ ...event, ...patch });
const resumed = (
    reason: "paused" | "interrupted",
    after: readonly unknown[],
) => ({
    runId: "run-1",
    seq: after.length + 1,
    timestamp: "2026-01-01T12:00:00.000Z",
    type: "run.resumed",
    payload: { reason },
});

/** Reads the history the way resume does, failing the way it fails. */
const reconstruct = (
    definitionUnderTest: unknown,
    events: unknown[],
    options = approvals,
) => reconstructRun(definitionUnderTest, events, options);

describe("reconstructRun", () => {
    it("rebuilds the results of a run without running anything", async () => {
        const { events } = await run({ definition: branching, input: "urgent" });
        // Everything up to the second agent of the true branch is finished.
        const result = reconstruct(branching, events.slice(0, 9));

        expect(result.status).toBe("reconstructed");
        if (result.status !== "reconstructed") return;
        const { progress } = result;
        expect(progress).toMatchObject({
            cursor: 4,
            nextNodeId: "e-no",
            disposition: "interrupted",
            lastSeq: 9,
        });
        expect([...progress.results]).toEqual([
            ["a-in", { output: "urgent" }],
            ["b-if", { output: "urgent", branch: "true" }],
            ["c-yes", { output: "c-yes(urgent)" }],
            ["d-yes2", { output: "d-yes2(c-yes(urgent))" }],
        ]);
    });

    it("finds the node in flight, the pause and the pending approval", async () => {
        const all = (await run({ definition: approving, ...approvals })).events;

        const inFlight = reconstruct(approving, all.slice(0, 4));
        const paused = reconstruct(approving, all);
        const decided = reconstruct(approving, [
            ...all,
            decision(all, "ok", "rejected"),
        ]);

        expect(inFlight).toMatchObject({
            progress: { inFlightNodeId: "ai", disposition: "interrupted" },
        });
        expect(paused).toMatchObject({
            progress: {
                disposition: "awaiting_approval",
                nextNodeId: "ok",
            },
        });
        expect(decided).toMatchObject({
            progress: {
                disposition: "paused",
                decision: "rejected",
                nextNodeId: "ok",
            },
        });
    });

    it("rejects a definition that cannot run", async () => {
        const { events } = await run();

        expect(reconstruct({ nodes: 1 }, events)).toMatchObject({
            status: "rejected",
        });
    });

    it("reads events as they come back from storage", async () => {
        const { events } = await run();

        expect(
            reconstruct(linear, JSON.parse(JSON.stringify(events))).status,
        ).toBe("reconstructed");
    });
});

describe("a history that breaks the event rules", () => {
    // Indexes: 0 run.started, 1-2 in, 3-4 ai, 5-6 up, 7-8 out, 9 run.succeeded.
    it.each<[string, Corrupt]>([
        ["a finished node started again", (e) => renumber([...e.slice(0, 5), like(e[3], {})])],
        [
            "a node finished twice",
            (e) => renumber([...e.slice(0, 5), like(e[4], {})]),
        ],
        [
            "a node completed without starting",
            (e) => renumber([...e.slice(0, 3), e[4]]),
        ],
        [
            "a node out of the announced order",
            (e) => renumber([...e.slice(0, 3), like(e[5], {})]),
        ],
        [
            "a pause while a node is in flight",
            (e) => renumber([...e.slice(0, 4), pausedEvent("manual")]),
        ],
        [
            "a pause with every node finished",
            (e) => renumber([...e.slice(0, 9), pausedEvent("manual")]),
        ],
        [
            "an approval pause with no approval waiting",
            (e) => renumber([...e.slice(0, 5), pausedEvent("approval")]),
        ],
        [
            "work after a pause without a resume",
            (e) => renumber([...e.slice(0, 5), pausedEvent("manual"), e[5]]),
        ],
        [
            "the end of the run while paused",
            (e) => renumber([...e.slice(0, 5), pausedEvent("manual"), e[9]]),
        ],
        [
            "a pause twice",
            (e) =>
                renumber([
                    ...e.slice(0, 5),
                    pausedEvent("manual"),
                    pausedEvent("manual"),
                ]),
        ],
        [
            "a resume of a run that is not paused",
            (e) => renumber([...e.slice(0, 5), resumedEvent("paused")]),
        ],
        [
            "a recovery of a run that is paused",
            (e) =>
                renumber([
                    ...e.slice(0, 5),
                    pausedEvent("manual"),
                    resumedEvent("interrupted"),
                ]),
        ],
        [
            "an event after the run ended",
            (e) => renumber([...e, resumedEvent("interrupted")]),
        ],
        ["a gap in the sequence", (e) => e.filter((_, i) => i !== 2)],
        ["a repeated sequence number", change(3, { seq: 3 })],
        ["a waiting node with no start", (e) =>
            renumber([...e.slice(0, 3), like(e[3], { type: "node.waiting", payload: {} })])],
    ])("rejects %s", async (_case, corrupt) => {
        const events = corrupt((await run()).events);

        expect(() => reconstruct(linear, events)).toThrow(ReplayError);
    });

    function pausedEvent(reason: string) {
        return { ...pauseTemplate, payload: { reason } };
    }
    function resumedEvent(reason: string) {
        return { ...pauseTemplate, type: "run.resumed", payload: { reason } };
    }
    const pauseTemplate = {
        runId: "run-1",
        seq: 1,
        timestamp: "2026-01-01T12:00:00.000Z",
        type: "run.paused",
    };

    it("points at the event that broke the rules", async () => {
        const events = renumber([...(await run()).events.slice(0, 5), pausedEvent("approval")]);

        const thrown = captured(() => reconstruct(linear, events));

        expect(thrown).toBeInstanceOf(ReplayError);
        expect((thrown as ReplayError).seq).toBe(6);
    });
});

function captured(action: () => unknown) {
    try {
        action();
    } catch (error) {
        return error;
    }
    return undefined;
}

describe("text that could not have been saved", () => {
    // Indexes: 0 started, 1-2 in, 3-4 ai, 5-6 up, 7-8 out, 9 succeeded.
    const bad = [
        ["a NUL character", "a\0b"],
        ["an unpaired high surrogate", "a\uD800b"],
        ["an unpaired low surrogate", "a\uDC00b"],
    ] as const;

    it.each(bad)("rejects %s in a node output", async (_name, text) => {
        const events = change(4, { payload: { output: text } })(
            (await run()).events,
        );

        expect(() => reconstruct(linear, events)).toThrow(/can't be saved/);
    });

    it.each(bad)("rejects %s in a node input", async (_name, text) => {
        const events = change(3, { payload: { input: text } })(
            (await run()).events,
        );

        expect(() => reconstruct(linear, events)).toThrow(/can't be saved/);
    });

    it.each(bad)("rejects %s in the run input", async (_name, text) => {
        const { events } = await run();
        const first = events[0];
        if (first.type !== "run.started") throw new Error("unexpected");
        const changed = change(0, {
            payload: { ...first.payload, input: text },
        })(events);

        expect(() => reconstruct(linear, changed)).toThrow(ReplayError);
    });

    it.each(bad)("rejects %s in a failure message", async (_name, text) => {
        const failing = (await run()).events.slice(0, 4);
        const failed = [
            ...failing,
            {
                ...failing[3],
                seq: 5,
                type: "node.failed",
                payload: { error: { code: "NODE_FAILED", message: text } },
            },
        ];

        expect(() => reconstruct(linear, failed)).toThrow(/can't be saved/);
    });

    it.each(bad)("rejects %s in the outputs of a finished run", async (_name, text) => {
        const events = (await run()).events.map((event) =>
            event.type === "run.succeeded"
                ? { ...event, payload: { outputs: [{ nodeId: "out", output: text }] } }
                : event.type === "node.completed" && event.nodeId !== "in"
                  ? { ...event, payload: { output: text } }
                  : event,
        );

        expect(() => reconstruct(linear, events)).toThrow(ReplayError);
    });

    it("accepts well-formed surrogate pairs", async () => {
        const { events } = await run({ input: "hi 😀" });

        expect(reconstruct(linear, events).status).toBe("reconstructed");
    });
});

describe("a retry", () => {
    // run.started, in (2 events), then the agent started and never finished.
    const interrupted = async () => (await run()).events.slice(0, 4);

    it("without a recovery event is refused", async () => {
        const events = await interrupted();

        expect(() =>
            reconstruct(linear, renumber([...events, like(events[3], {})])),
        ).toThrow(ReplayError);
    });

    it("after a resume that was not a recovery is refused", async () => {
        const events = await interrupted();

        expect(() =>
            reconstruct(linear, [
                ...events,
                resumed("paused", events),
            ]),
        ).toThrow(ReplayError);
    });

    it("is allowed after a recovery event", async () => {
        const events = await interrupted();
        const recovered = [
            ...events,
            resumed("interrupted", events),
            like(events[3], { seq: events.length + 2 }),
        ];

        expect(reconstruct(linear, recovered)).toMatchObject({
            status: "reconstructed",
            progress: { inFlightNodeId: "ai" },
        });
    });

    it("cannot skip the restart and complete the node", async () => {
        const all = (await run()).events;
        const events = await interrupted();

        expect(() =>
            reconstruct(linear, [
                ...events,
                resumed("interrupted", events),
                like(all[4], { seq: events.length + 2 }),
            ]),
        ).toThrow(ReplayError);
    });

    it("cannot skip the restart and fail the node with an ordinary error", async () => {
        const events = await interrupted();
        const failure = (code: string) => [
            ...events,
            resumed("interrupted", events),
            {
                ...like(events[3], { seq: events.length + 2 }),
                type: "node.failed",
                payload: { error: { code, message: "x" } },
            },
        ];

        expect(() => reconstruct(linear, failure("NODE_FAILED"))).toThrow(
            ReplayError,
        );
        // Giving up because the run was cancelled meanwhile is legitimate.
        expect(reconstruct(linear, failure("RUN_CANCELLED")).status).toBe(
            "reconstructed",
        );
    });

    it("cannot start a third time without another recovery", async () => {
        const events = await interrupted();
        const twice = [
            ...events,
            resumed("interrupted", events),
            like(events[3], { seq: events.length + 2 }),
        ];

        expect(() =>
            reconstruct(linear, [
                ...twice,
                like(events[3], { seq: twice.length + 1 }),
            ]),
        ).toThrow(ReplayError);
    });
});

describe("a history that does not fit the definition", () => {
    // Indexes for the true branch: 0 started, 1-2 a-in, 3-4 b-if, 5-6 c-yes,
    // 7-8 d-yes2, 9 e-no skipped, 10-11 f-join, 12-13 g-out, 14 succeeded.
    const urgent = async () =>
        (await run({ definition: branching, input: "urgent" })).events;

    it.each<[string, Corrupt]>([
        [
            "a branch that the condition would not take",
            change(4, { payload: { output: "urgent", branch: "false" } }),
        ],
        [
            "a condition that recorded no branch",
            change(4, { payload: { output: "urgent" } }),
        ],
        [
            "a branch recorded by a node that is not a condition",
            change(6, { payload: { output: "c-yes(urgent)", branch: "true" } }),
        ],
        [
            "a condition that changed its input",
            change(4, { payload: { output: "other", branch: "true" } }),
        ],
        [
            "a node that was not given what earlier nodes produced",
            change(5, { payload: { input: "other" } }),
        ],
        [
            "a node on the branch not taken that ran",
            (e) =>
                renumber([
                    ...e.slice(0, 9),
                    like(e[5], { nodeId: "e-no" }),
                    like(e[6], { nodeId: "e-no" }),
                    ...e.slice(10),
                ]),
        ],
        [
            "a node on the branch taken that was skipped",
            (e) =>
                renumber([
                    ...e.slice(0, 5),
                    like(e[9], { nodeId: "c-yes" }),
                    ...e.slice(7),
                ]),
        ],
        [
            "nodes announced in another order",
            change(0, {
                payload: {
                    input: "urgent",
                    nodeIds: [
                        "a-in",
                        "b-if",
                        "e-no",
                        "c-yes",
                        "d-yes2",
                        "f-join",
                        "g-out",
                    ],
                },
            }),
        ],
    ])("rejects %s", async (_case, corrupt) => {
        const events = corrupt(await urgent());

        expect(() => reconstruct(branching, events)).toThrow(ReplayError);
    });

    it("rejects a successful run that leaves out one of its output nodes", async () => {
        const twoOutputs = definition(
            [node("i", "input"), node("o1", "output"), node("o2", "output")],
            [edge("i", "o1"), edge("i", "o2")],
        );
        const { events } = await run({ definition: twoOutputs });
        const last = events.length - 1;
        expect(reconstruct(twoOutputs, events).status).toBe("reconstructed");

        const omitted = change(last, {
            payload: { outputs: [{ nodeId: "o1", output: "hi" }] },
        })(events);

        expect(() => reconstruct(twoOutputs, omitted)).toThrow(
            /outputs do not match the output nodes/,
        );
    });

    it("accepts the unmodified history", async () => {
        expect((await urgent()).length).toBe(15);
        expect(reconstruct(branching, await urgent()).status).toBe(
            "reconstructed",
        );
    });

    it("rejects a history of another workflow", async () => {
        const { events } = await run();

        expect(() => reconstruct(branching, events)).toThrow(/definition/);
    });

    it("rejects a history when the workflow was rewired after it started", async () => {
        const { events } = await run();
        const rewired = configured(
            definition(
                [
                    node("in", "input"),
                    node("ai", "agent"),
                    node("up", "tool"),
                    node("out", "output"),
                ],
                [edge("in", "up"), edge("up", "ai"), edge("ai", "out")],
            ),
            {
                ai: { agentId: "c1111111-1111-4111-8111-111111111111" },
                up: { toolId: "uppercase" },
            },
        );

        expect(() => reconstruct(rewired, events)).toThrow(ReplayError);
    });

    it("rejects a history whose run input is too long for the engine", async () => {
        const { events } = await run();
        const long = change(0, {
            payload: {
                input: "x".repeat(20_000),
                nodeIds: ["in", "ai", "up", "out"],
            },
        })(events);

        expect(() => reconstruct(linear, long)).toThrow(ReplayError);
    });
});

describe("invalid approval decisions", () => {
    // Indexes: 0 started, 1-2 in, 3-4 ai, 5 ok started, 6 ok waiting, 7 paused,
    // then 8 decided, 9 resumed, 10 ok completed, 11-12 up, 13-14 out, 15 done.
    const finished = async () => {
        const events = (await run({ definition: approving, ...approvals }))
            .events;
        const decided = [...events, decision(events, "ok", "approved")];
        return (await resume(decided, { definition: approving, ...approvals }))
            .all as WorkflowEvent[];
    };

    it("accepts the unmodified approved history", async () => {
        const events = await finished();

        expect(events).toHaveLength(16);
        expect(reconstruct(approving, events).status).toBe("reconstructed");
    });

    it.each<[string, Corrupt]>([
        ["a decision twice", (e) => renumber([...e.slice(0, 9), like(e[8], {}), ...e.slice(9)])],
        ["a decision for a node that is not waiting", change(8, { nodeId: "up" })],
        [
            "a decision for a node that has not started",
            (e) =>
                renumber([...e.slice(0, 5), like(e[8], {}), ...e.slice(5, 8), ...e.slice(9)]),
        ],
        [
            "a decision after the approval finished",
            (e) => renumber([...e.slice(0, 11), like(e[8], {}), ...e.slice(11)]),
        ],
        [
            "a resume with no decision",
            (e) => renumber([...e.slice(0, 8), ...e.slice(9)]),
        ],
        [
            "an approval finished without being resumed",
            (e) => renumber([...e.slice(0, 9), ...e.slice(10)]),
        ],
        [
            "an approval that was approved but failed",
            change(10, {
                type: "node.failed",
                payload: { error: { code: "APPROVAL_REJECTED", message: "x" } },
            }),
        ],
        [
            "an approval that was rejected but completed",
            change(8, { payload: { decision: "rejected" } }),
        ],
        [
            "a rejection recorded with another error",
            (e) =>
                renumber([
                    ...e.slice(0, 8),
                    { ...e[8], payload: { decision: "rejected" } },
                    e[9],
                    {
                        ...e[10],
                        type: "node.failed",
                        payload: { error: { code: "NODE_FAILED", message: "x" } },
                    },
                ]),
        ],
        [
            "an approval rejection on a node that is not an approval",
            (e) =>
                renumber([
                    ...e.slice(0, 4),
                    {
                        ...e[4],
                        type: "node.failed",
                        payload: { error: { code: "APPROVAL_REJECTED", message: "x" } },
                    },
                ]),
        ],
        [
            "an approval completed with another output",
            change(10, { payload: { output: "other" } }),
        ],
        [
            "an approval completed with no waiting and no decision",
            (e) => renumber([...e.slice(0, 6), e[10], ...e.slice(11)]),
        ],
        [
            "a decision value that does not exist",
            change(8, { payload: { decision: "maybe" } }),
        ],
    ])("rejects %s", async (_case, corrupt) => {
        const events = corrupt(await finished());

        expect(() => reconstruct(approving, events)).toThrow(ReplayError);
    });

    function pauseOf(seq: number) {
        return {
            runId: "run-1",
            seq,
            timestamp: "2026-01-01T12:00:00.000Z",
            type: "run.paused",
        };
    }

    it("rejects a node that is not an approval waiting for a decision", async () => {
        const { events } = await run();
        const history = [
            ...events.slice(0, 4),
            like(events[3], { type: "node.waiting", payload: {}, seq: 5 }),
            { ...pauseOf(6), payload: { reason: "approval" } },
            decision(events.slice(0, 6), "ai", "approved"),
        ];
        const afterResume = [...history, resumed("paused", history)];

        expect(() => reconstruct(linear, afterResume)).toThrow(ReplayError);
    });

    it("refuses to resume the run through the engine as well", async () => {
        const events = (await finished()).slice(0, 9);
        // A second decision for the approval that already has one.
        const broken = [...events, like(events[8] as WorkflowEvent, { seq: 10 })];

        await expect(
            resume(broken, { definition: approving, ...approvals }),
        ).rejects.toThrow(ReplayError);
    });

    it("emits nothing when the history is inconsistent", async () => {
        const events = change(4, { payload: { output: "x", branch: "true" } })(
            (await run()).events,
        );
        const emitted: unknown[] = [];

        await expect(
            resume(events, {
                onEvent: (event) => {
                    emitted.push(event);
                },
            }),
        ).rejects.toThrow(ReplayError);
        expect(emitted).toEqual([]);
    });
});
