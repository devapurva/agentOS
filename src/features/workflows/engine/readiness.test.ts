import { describe, expect, it } from "vitest";
import {
    checkReadiness,
    checkRunInput,
    type ReadinessIssueCode,
} from "@/features/workflows/engine/readiness";
import {
    agent,
    branching,
    configured,
    contains,
    definition,
    edge,
    fakeHandlers,
    linear,
    node,
    run,
} from "@/features/workflows/engine/test-helpers";
import { workflowDefinitionSchema } from "@/features/workflows/workflows-schema";

const input = node("i", "input");
const output = node("o", "output");
const simple = definition([input, output], [edge("i", "o")]);

/** input -> middle -> output */
const through = (type: "agent" | "tool" | "condition" | "approval") =>
    definition(
        [input, node("m", type), output],
        [
            edge("i", "m"),
            ...(type === "condition"
                ? [edge("m", "o", "true"), edge("m", "o", "false")]
                : [edge("m", "o")]),
        ],
    );

const oneBranch = (...handles: ("true" | "false")[]) =>
    definition(
        [input, node("m", "condition"), output],
        [
            edge("i", "m"),
            edge("i", "o"),
            ...handles.map((handle) => edge("m", "o", handle)),
        ],
    );

const agents = (count: number) => {
    const ids = Array.from({ length: count }, (_, i) => `a${i}`);
    return configured(
        definition(
            [input, output, ...ids.map((id) => node(id, "agent"))],
            ids.flatMap((id) => [edge("i", id), edge(id, "o")]),
        ),
        Object.fromEntries(ids.map((id) => [id, agent])),
    );
};

describe("checkReadiness", () => {
    it("accepts runnable workflows and returns the execution order", () => {
        const readiness = checkReadiness(branching);

        expect(readiness.ready && readiness.nodes.map(({ id }) => id)).toEqual([
            "a-in",
            "b-if",
            "c-yes",
            "d-yes2",
            "e-no",
            "f-join",
            "g-out",
        ]);
        expect(checkReadiness(linear).ready).toBe(true);
        expect(checkReadiness(agents(5)).ready).toBe(true);
    });

    const withConfig = (
        type: "agent" | "tool" | "condition",
        config: unknown,
    ) => configured(through(type), { m: config });

    it.each<[string, ReadinessIssueCode, unknown]>([
        ["a malformed definition", "invalid_definition", { nodes: [] }],
        [
            "a cycle",
            "invalid_definition",
            definition(
                [input, node("a", "tool"), node("b", "tool"), output],
                [edge("i", "a"), edge("a", "b"), edge("b", "a"), edge("b", "o")],
            ),
        ],
        [
            "a missing endpoint",
            "invalid_definition",
            definition([input, output], [edge("i", "gone")]),
        ],
        ["no input", "input_node_count", definition([output], [])],
        [
            "two inputs",
            "input_node_count",
            definition(
                [input, node("i2", "input"), output],
                [edge("i", "o"), edge("i2", "o")],
            ),
        ],
        ["no output", "missing_output", definition([input], [])],
        [
            "an unreachable node",
            "unreachable_node",
            definition([input, output, node("x", "output")], [edge("i", "o")]),
        ],
        ["an approval node", "unsupported_node", through("approval")],
        [
            "a missing true branch",
            "missing_branch",
            configured(oneBranch("false"), { m: contains("a") }),
        ],
        [
            "a missing false branch",
            "missing_branch",
            configured(oneBranch("true"), { m: contains("a") }),
        ],
        [
            "a condition with no branches",
            "missing_branch",
            configured(oneBranch(), { m: contains("a") }),
        ],
        [
            "a dead end",
            "dead_end",
            configured(
                definition(
                    [input, node("t", "tool"), output],
                    [edge("i", "o"), edge("i", "t")],
                ),
                { t: { toolId: "uppercase" } },
            ),
        ],
        ["six agent nodes", "too_many_agents", agents(6)],

        // Incomplete configuration: fine in a draft, not runnable.
        ["an agent without configuration", "invalid_config", through("agent")],
        ["an agent without an agent ID", "invalid_config", withConfig("agent", {})],
        ["a tool without configuration", "invalid_config", through("tool")],
        ["a tool without a tool ID", "invalid_config", withConfig("tool", {})],
        ["a condition without a rule", "invalid_config", through("condition")],
        [
            "a condition without an operator",
            "invalid_config",
            withConfig("condition", { value: "a" }),
        ],
        [
            "a condition without a value",
            "invalid_config",
            withConfig("condition", { operator: "equals" }),
        ],
        [
            "an empty condition value",
            "invalid_config",
            withConfig("condition", contains("")),
        ],

        // Malformed configuration: not even a draft.
        [
            "a condition value the database cannot store",
            "invalid_definition",
            withConfig("condition", contains("a\u0000")),
        ],
        [
            "a condition value with an unpaired surrogate",
            "invalid_definition",
            withConfig("condition", contains("\ud800")),
        ],
        [
            "an agent ID that is not a UUID",
            "invalid_definition",
            withConfig("agent", { agentId: "me" }),
        ],
        [
            "an unknown tool",
            "invalid_definition",
            withConfig("tool", { toolId: "constructor" }),
        ],
        [
            "an unsupported operator",
            "invalid_definition",
            withConfig("condition", { operator: "matches", value: "a" }),
        ],
        [
            "an oversized condition value",
            "invalid_definition",
            withConfig("condition", contains("a".repeat(1001))),
        ],
        [
            "unknown configuration keys",
            "invalid_definition",
            withConfig("agent", { ...agent, prompt: "x" }),
        ],
        [
            "a configuration that is not an object",
            "invalid_definition",
            withConfig("tool", []),
        ],
        [
            "configuration on an input node",
            "invalid_definition",
            configured(simple, { i: agent }),
        ],
    ])("rejects %s", async (_case, code, shape) => {
        const readiness = checkReadiness(shape);
        expect(
            !readiness.ready && readiness.issues.map((issue) => issue.code),
        ).toContain(code);

        const handlers = fakeHandlers();
        const { result, events } = await run({ definition: shape, handlers });
        expect(result.status).toBe("rejected");
        expect(events).toEqual([]);
        expect(handlers.agent).not.toHaveBeenCalled();
    });

    it("leaves unfinished drafts savable", () => {
        for (const draft of [
            oneBranch(),
            definition([node("t", "tool")], []),
            definition([], []),
            withConfig("condition", { operator: "equals" }),
        ]) {
            expect(workflowDefinitionSchema.safeParse(draft).success).toBe(true);
            expect(checkReadiness(draft).ready).toBe(false);
        }
    });

    it("accepts emoji in a condition value", () => {
        expect(
            checkReadiness(withConfig("condition", contains("😀"))).ready,
        ).toBe(true);
    });
});

describe("checkRunInput", () => {
    it.each([
        ["", null],
        ["text", null],
        ["😀".repeat(8_000), null],
        ["a".repeat(16_000), null],
        ["a".repeat(16_001), "input_too_long"],
        ["😀".repeat(8_001), "input_too_long"],
        [1, "invalid_input"],
        [null, "invalid_input"],
        [undefined, "invalid_input"],
        [["a"], "invalid_input"],
        ["a\0b", "invalid_input"],
        ["\ud800", "invalid_input"],
    ])("judges %j", (value, code) => {
        expect(checkRunInput(value)?.code ?? null).toBe(code);
    });

    it("agrees with the engine, which rejects the same inputs", async () => {
        for (const value of ["a".repeat(16_001), 1, "a\0b", "ok"]) {
            const { result, events } = await run({ input: value });
            const issue = checkRunInput(value);
            if (issue) {
                expect(result).toEqual({ status: "rejected", issues: [issue] });
                expect(events).toEqual([]);
            } else {
                expect(result.status).toBe("succeeded");
            }
        }
    });
});
