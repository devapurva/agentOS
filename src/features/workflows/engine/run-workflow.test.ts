import { describe, expect, it, vi } from "vitest";
import type { WorkflowEvent } from "@/features/workflows/engine/events";
import { replayEvents } from "@/features/workflows/engine/replay";
import { runWorkflow } from "@/features/workflows/engine/run-workflow";
import {
    agent,
    branching,
    clock,
    configured,
    contains,
    definition,
    edge,
    fakeHandlers,
    linear,
    node,
    run,
    trace,
} from "@/features/workflows/engine/test-helpers";
import {
    ENGINE_MAX_TEXT_LENGTH,
    NodeExecutionError,
} from "@/features/workflows/engine/types";

const skipped = (events: WorkflowEvent[]) =>
    events.flatMap((event) =>
        event.type === "node.skipped"
            ? [`${event.nodeId}:${event.payload.reason}`]
            : [],
    );

describe("linear runs", () => {
    it("runs every node in order and passes values along", async () => {
        const handlers = fakeHandlers();
        const { result, events } = await run({ handlers });

        expect(result).toEqual({
            status: "succeeded",
            outputs: [{ nodeId: "out", output: "AI(HI)" }],
        });
        expect(trace(events)).toEqual([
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
        expect(handlers.agent).toHaveBeenCalledExactlyOnceWith(
            {
                runId: "run-1",
                nodeId: "ai",
                input: "hi",
                config: agent,
            },
            { signal: expect.any(AbortSignal) },
        );
    });

    it("numbers events from 1 without gaps and stamps them", async () => {
        const { events } = await run();

        expect(events.map(({ seq }) => seq)).toEqual(
            events.map((_, i) => i + 1),
        );
        expect(events.every(({ runId }) => runId === "run-1")).toBe(true);
        expect(events[0].timestamp).toBe("2026-01-01T00:00:00.000Z");
        expect(events[1].timestamp).toBe("2026-01-01T00:00:01.000Z");
    });

    it("keeps token usage reported by a handler", async () => {
        const usage = { inputTokens: 1, outputTokens: 2, totalTokens: 3 };
        const handlers = fakeHandlers();
        handlers.agent.mockResolvedValue({ output: "ok", usage });

        const { events } = await run({ handlers });

        expect(replayEvents(events).nodes.ai.usage).toEqual(usage);
    });

    it("is not affected by changes to the caller's data during a run", async () => {
        const draft = structuredClone(linear);
        const { result } = await run({
            definition: draft,
            onEvent: () => {
                draft.edges.length = 0;
                for (const { data } of draft.nodes) delete data.config;
            },
        });

        expect(result.status).toBe("succeeded");
    });
});

describe("branching", () => {
    const branchRun = (input: string) =>
        run({ definition: branching, input });

    it("takes the true branch and skips the false one", async () => {
        const { result, events } = await branchRun("urgent");

        expect(result).toMatchObject({
            outputs: [{ output: "D-YES2(C-YES(URGENT))" }],
        });
        expect(skipped(events)).toEqual(["e-no:branch_not_taken"]);
        expect(replayEvents(events).nodes["b-if"].branch).toBe("true");
    });

    it("takes the false branch and skips the whole other subtree", async () => {
        const { result, events } = await branchRun("later");

        expect(result).toMatchObject({ outputs: [{ output: "E-NO(LATER)" }] });
        expect(skipped(events)).toEqual([
            "c-yes:branch_not_taken",
            "d-yes2:branch_not_taken",
        ]);
        expect(replayEvents(events).nodes["b-if"].branch).toBe("false");
    });

    it.each([
        ["yes", "yes-out", "no-out"],
        ["no", "no-out", "yes-out"],
    ])(
        "skips the output on the branch not taken (%s)",
        async (input, taken, other) => {
            const { result, events } = await run({
                definition: configured(
                    definition(
                        [
                            node("i", "input"),
                            node("j", "condition"),
                            node("yes-out", "output"),
                            node("no-out", "output"),
                        ],
                        [
                            edge("i", "j"),
                            edge("j", "yes-out", "true"),
                            edge("j", "no-out", "false"),
                        ],
                    ),
                    { j: contains("yes") },
                ),
                input,
            });

            expect(result).toEqual({
                status: "succeeded",
                outputs: [{ nodeId: taken, output: input }],
            });
            expect(skipped(events)).toEqual([`${other}:branch_not_taken`]);
        },
    );

    it.each([
        ["contains", "ell", "hello", "true"],
        ["contains", "ELL", "hello", "false"],
        ["equals", "hello", "hello", "true"],
        ["equals", "hello", "hello ", "false"],
        ["not_equals", "hello", "hello", "false"],
        ["not_equals", "hello", "bye", "true"],
    ])("evaluates %s %j against %j", async (operator, value, input, branch) => {
        const { events } = await run({
            definition: configured(
                definition(
                    [node("i", "input"), node("j", "condition"), node("o", "output")],
                    [edge("i", "j"), edge("j", "o", "true"), edge("j", "o", "false")],
                ),
                { j: { operator, value } },
            ),
            input,
        });

        expect(replayEvents(events).nodes.j.branch).toBe(branch);
    });

    it.each(["yes", "no"])(
        "runs a node once when both branches lead to it (%s)",
        async (input) => {
            const { result } = await run({
                definition: configured(
                    definition(
                        [node("i", "input"), node("j", "condition"), node("o", "output")],
                        [edge("i", "j"), edge("j", "o", "true"), edge("j", "o", "false")],
                    ),
                    { j: contains("yes") },
                ),
                input,
            });

            expect(result).toMatchObject({ outputs: [{ output: input }] });
        },
    );

    it("joins several inputs in source ID order", async () => {
        const nodes = [
            node("i", "input"),
            node("z", "agent"),
            node("b", "agent"),
            node("B", "agent"),
            node("o", "output"),
        ];
        const edges = ["z", "b", "B"].flatMap((id) => [
            edge("i", id),
            edge(id, "o"),
        ]);

        const { result } = await run({
            definition: configured(definition(nodes, edges), {
                z: agent,
                b: agent,
                B: agent,
            }),
        });

        // Code unit order, which does not depend on the locale.
        expect(result).toMatchObject({
            outputs: [{ output: "B(hi)\n\nb(hi)\n\nz(hi)" }],
        });
    });

    it("lists several outputs in node ID order", async () => {
        const { result } = await run({
            definition: definition(
                [node("i", "input"), node("y", "output"), node("x", "output")],
                [edge("i", "y"), edge("i", "x")],
            ),
        });

        expect(result).toMatchObject({
            outputs: [{ nodeId: "x" }, { nodeId: "y" }],
        });
    });
});

describe("determinism", () => {
    it.each(["urgent", "later"])(
        "emits the same events whatever the array order (%s)",
        async (input) => {
            const reversed = {
                ...branching,
                nodes: [...branching.nodes].reverse(),
                edges: [...branching.edges].reverse(),
            };
            const rotated = {
                ...branching,
                nodes: [
                    ...branching.nodes.slice(3),
                    ...branching.nodes.slice(0, 3),
                ],
                edges: [
                    ...branching.edges.slice(2),
                    ...branching.edges.slice(0, 2),
                ],
            };
            const events = async (shape: unknown) =>
                (await run({ definition: shape, input })).events;

            const expected = await events(branching);
            expect(await events(reversed)).toEqual(expected);
            expect(await events(rotated)).toEqual(expected);
        },
    );

    it("picks the lowest ready node ID first", async () => {
        const { events } = await run({
            definition: definition(
                [
                    node("i", "input"),
                    node("c", "output"),
                    node("a", "output"),
                    node("b", "output"),
                ],
                [edge("i", "c"), edge("i", "a"), edge("i", "b")],
            ),
        });

        expect(
            events.flatMap((e) => (e.type === "node.started" ? [e.nodeId] : [])),
        ).toEqual(["i", "a", "b", "c"]);
    });
});

describe("failures", () => {
    const failingRun = async (error: unknown) => {
        const handlers = fakeHandlers();
        handlers.agent.mockRejectedValue(error);
        return { handlers, ...(await run({ handlers })) };
    };

    it("stops at the first failed node and skips the rest", async () => {
        const { handlers, result, events } = await failingRun(
            new NodeExecutionError("RATE_LIMITED", "Try again later."),
        );
        const failure = {
            nodeId: "ai",
            error: { code: "RATE_LIMITED", message: "Try again later." },
        };

        expect(result).toEqual({ status: "failed", failure });
        expect(trace(events).slice(3)).toEqual([
            "node.started:ai",
            "node.failed:ai",
            "node.skipped:up",
            "node.skipped:out",
            "run.failed",
        ]);
        expect(skipped(events)).toEqual(["up:run_failed", "out:run_failed"]);
        expect(handlers.tool).not.toHaveBeenCalled();
    });

    it("does not record the text of unexpected errors", async () => {
        const { events } = await failingRun(new Error("key=secret-123"));

        expect(JSON.stringify(events)).not.toContain("secret-123");
        expect(replayEvents(events).failure?.error.code).toBe("NODE_FAILED");
    });

    it.each([
        ["no result", undefined],
        ["a non-text output", { output: 5 }],
        ["invalid usage", { output: "a", usage: { inputTokens: -1 } }],
    ])("fails a node that returns %s", async (_case, returned) => {
        const handlers = fakeHandlers();
        handlers.agent.mockResolvedValue(returned as never);

        const { result, events } = await run({ handlers });

        expect(result).toMatchObject({
            failure: { error: { code: "INVALID_OUTPUT" } },
        });
        expect(replayEvents(events).status).toBe("failed");
    });
});

describe("size limit", () => {
    const sized = async (length: number) => {
        const handlers = fakeHandlers();
        handlers.agent.mockResolvedValue({ output: "a".repeat(length) });
        return { handlers, ...(await run({ handlers })) };
    };

    it("accepts output at the limit", async () => {
        const { result } = await sized(ENGINE_MAX_TEXT_LENGTH);

        expect(result).toMatchObject({ status: "succeeded" });
    });

    it("fails the node instead of truncating oversized output", async () => {
        const { handlers, result, events } = await sized(
            ENGINE_MAX_TEXT_LENGTH + 1,
        );

        expect(result).toMatchObject({
            status: "failed",
            failure: { nodeId: "ai", error: { code: "OUTPUT_TOO_LARGE" } },
        });
        expect(handlers.tool).not.toHaveBeenCalled();
        expect(replayEvents(events).nodes.ai.output).toBeUndefined();
    });

    it("applies to a join that grows past the limit", async () => {
        const { result } = await run({
            definition: configured(
                definition(
                    [node("i", "input"), node("a", "tool"), node("o", "output")],
                    [edge("i", "a"), edge("i", "o"), edge("a", "o")],
                ),
                { a: { toolId: "uppercase" } },
            ),
            input: "x".repeat(ENGINE_MAX_TEXT_LENGTH),
        });

        expect(result).toMatchObject({
            failure: { nodeId: "o", error: { code: "INPUT_TOO_LARGE" } },
        });
    });

    it("rejects an oversized run input before starting", async () => {
        const { result, events } = await run({
            input: "a".repeat(ENGINE_MAX_TEXT_LENGTH + 1),
        });

        expect(result).toMatchObject({
            status: "rejected",
            issues: [{ code: "input_too_long" }],
        });
        expect(events).toEqual([]);
    });
});

describe("event delivery", () => {
    it("waits for onEvent before starting node work", async () => {
        let release = () => {};
        const gate = new Promise<void>((resolve) => {
            release = resolve;
        });
        const handlers = fakeHandlers();
        const seen: string[] = [];
        const running = run({
            handlers,
            onEvent: async (event) => {
                seen.push(...trace([event]));
                if (event.type === "node.started" && event.nodeId === "ai") {
                    await gate;
                }
            },
        });

        await vi.waitFor(() => expect(seen).toContain("node.started:ai"));
        await new Promise((resolve) => setTimeout(resolve, 10));
        expect(handlers.agent).not.toHaveBeenCalled();
        expect(seen.at(-1)).toBe("node.started:ai");

        release();
        await running;
        expect(handlers.agent).toHaveBeenCalledOnce();
    });

    it.each(["node.started", "node.completed"])(
        "stops when %s is not accepted",
        async (type) => {
            const handlers = fakeHandlers();
            const seen: string[] = [];
            const running = runWorkflow({
                runId: "run-1",
                definition: linear,
                input: "hi",
                handlers,
                now: clock(),
                onEvent: (event) => {
                    seen.push(...trace([event]));
                    if (trace([event])[0] === `${type}:ai`) {
                        throw new Error("storage is down");
                    }
                },
            });

            await expect(running).rejects.toThrow("storage is down");
            expect(seen.at(-1)).toBe(`${type}:ai`);
            expect(handlers.tool).not.toHaveBeenCalled();
            expect(handlers.agent).toHaveBeenCalledTimes(
                type === "node.started" ? 0 : 1,
            );
        },
    );

    it.each(["", "a\u0000"])("requires a storable run ID (%j)", async (runId) => {
        await expect(run({ runId })).rejects.toThrow(TypeError);
    });
});

describe("joined input limit", () => {
    /** a and b both feed m, whose input is their outputs and a separator. */
    const joined = async (type: "agent" | "tool", secondLength: number) => {
        const handlers = fakeHandlers();
        const lengths: Record<string, number> = { a: 7_999, b: secondLength };
        handlers.agent.mockImplementation(async ({ nodeId }) => ({
            output: nodeId === "m" ? "ok" : "x".repeat(lengths[nodeId]),
        }));
        const outcome = await run({
            definition: configured(
                definition(
                    [
                        node("i", "input"),
                        node("a", "agent"),
                        node("b", "agent"),
                        node("m", type),
                        node("o", "output"),
                    ],
                    [
                        edge("i", "a"),
                        edge("i", "b"),
                        edge("a", "m"),
                        edge("b", "m"),
                        edge("m", "o"),
                    ],
                ),
                {
                    a: agent,
                    b: agent,
                    m: type === "agent" ? agent : { toolId: "word_count" },
                },
            ),
            handlers,
        });
        const reached = [
            ...handlers.agent.mock.calls,
            ...handlers.tool.mock.calls,
        ].filter(([request]) => request.nodeId === "m");
        return { ...outcome, reached };
    };

    it.each(["agent", "tool"] as const)(
        "passes exactly the limit to a %s node",
        async (type) => {
            const { result, reached } = await joined(type, 7_999);

            expect(reached[0][0].input).toHaveLength(ENGINE_MAX_TEXT_LENGTH);
            expect(result.status).toBe("succeeded");
        },
    );

    it.each(["agent", "tool"] as const)(
        "fails a %s node one over the limit without starting it",
        async (type) => {
            const { result, events, reached } = await joined(type, 8_000);

            expect(reached).toEqual([]);
            expect(trace(events)).not.toContain("node.started:m");
            expect(trace(events).slice(-3)).toEqual([
                "node.failed:m",
                "node.skipped:o",
                "run.failed",
            ]);
            expect(result).toMatchObject({
                failure: { nodeId: "m", error: { code: "INPUT_TOO_LARGE" } },
            });
            // Neither failure event carries the oversized text.
            expect(JSON.stringify(events.slice(-3)).length).toBeLessThan(1_000);
            const state = replayEvents(events);
            expect(state.status).toBe("failed");
            expect(state.nodes.m).toEqual({
                status: "failed",
                error: expect.objectContaining({ code: "INPUT_TOO_LARGE" }),
            });
        },
    );
});

describe("run input validation", () => {
    it.each<[string, unknown]>([
        ["a number", 5],
        ["null", null],
        ["undefined", undefined],
        ["an object", { length: 1 }],
        ["an array", ["a"]],
        ["NUL", "a\u0000b"],
        ["an unpaired high surrogate", "a\ud800"],
        ["an unpaired low surrogate", "\udc00a"],
    ])("rejects %s without emitting events", async (_case, input) => {
        const handlers = fakeHandlers();
        const { result, events } = await run({ input, handlers });

        expect(result).toMatchObject({
            status: "rejected",
            issues: [{ code: "invalid_input" }],
        });
        expect(events).toEqual([]);
        expect(handlers.agent).not.toHaveBeenCalled();
    });
});

describe("text the database cannot store", () => {
    it.each(["a\u0000", "a\ud800", "\udc00a"])(
        "fails a node whose output is %j",
        async (output) => {
            const handlers = fakeHandlers();
            handlers.agent.mockResolvedValue({ output });

            const { result, events } = await run({ handlers });

            expect(result).toMatchObject({
                failure: { nodeId: "ai", error: { code: "INVALID_OUTPUT" } },
            });
            expect(handlers.tool).not.toHaveBeenCalled();
            expect(events.some((e) => JSON.stringify(e).includes("\\u"))).toBe(
                false,
            );
        },
    );

    it("replaces an error whose code is unstorable", async () => {
        const handlers = fakeHandlers();
        handlers.agent.mockRejectedValue(
            new NodeExecutionError("BAD\u0000", "Fine."),
        );

        const { result } = await run({ handlers });

        expect(result).toMatchObject({
            failure: { error: { code: "NODE_FAILED" } },
        });
    });

    it("repairs a message with a lone surrogate and keeps its code", async () => {
        const handlers = fakeHandlers();
        handlers.agent.mockRejectedValue(
            new NodeExecutionError("FINE", "bad \ud800 text"),
        );

        const { result, events } = await run({ handlers });

        expect(result).toMatchObject({
            failure: { error: { code: "FINE", message: "bad \ufffd text" } },
        });
        expect(replayEvents(events).status).toBe("failed");
    });

    it("keeps emoji and other valid Unicode", async () => {
        const text = "😀 e\u0301 漢 \u{10FFFF}";
        const handlers = fakeHandlers();
        handlers.agent.mockImplementation(async ({ input }) => ({
            output: input,
        }));

        const { result, events } = await run({ input: text, handlers });

        expect(result.status).toBe("succeeded");
        expect(replayEvents(events).nodes.ai.output).toBe(text);
    });
});
