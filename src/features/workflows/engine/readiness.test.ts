import { describe, expect, it } from "vitest";
import {
    checkReadiness,
    type ReadinessIssueCode,
} from "@/features/workflows/engine/readiness";
import {
    agent,
    branching,
    branchingConfig,
    contains,
    definition,
    edge,
    fakeHandlers,
    linear,
    linearConfig,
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
    return {
        definition: definition(
            [input, output, ...ids.map((id) => node(id, "agent"))],
            ids.flatMap((id) => [edge("i", id), edge(id, "o")]),
        ),
        config: Object.fromEntries(ids.map((id) => [id, agent])),
    };
};

describe("checkReadiness", () => {
    it("accepts runnable workflows and returns the execution order", () => {
        const readiness = checkReadiness(branching, branchingConfig);

        expect(readiness.ready && readiness.nodes.map(({ id }) => id)).toEqual([
            "a-in",
            "b-if",
            "c-yes",
            "d-yes2",
            "e-no",
            "f-join",
            "g-out",
        ]);
        expect(checkReadiness(linear, linearConfig).ready).toBe(true);
        expect(checkReadiness(agents(5).definition, agents(5).config).ready).toBe(
            true,
        );
    });

    it.each<[string, ReadinessIssueCode, unknown, unknown]>([
        ["a malformed definition", "invalid_definition", { nodes: [] }, {}],
        [
            "a cycle",
            "invalid_definition",
            definition(
                [input, node("a", "tool"), node("b", "tool"), output],
                [edge("i", "a"), edge("a", "b"), edge("b", "a"), edge("b", "o")],
            ),
            {},
        ],
        [
            "a missing endpoint",
            "invalid_definition",
            definition([input, output], [edge("i", "gone")]),
            {},
        ],
        ["no input", "input_node_count", definition([output], []), {}],
        [
            "two inputs",
            "input_node_count",
            definition(
                [input, node("i2", "input"), output],
                [edge("i", "o"), edge("i2", "o")],
            ),
            {},
        ],
        ["no output", "missing_output", definition([input], []), {}],
        [
            "an unreachable node",
            "unreachable_node",
            definition([input, output, node("x", "output")], [edge("i", "o")]),
            {},
        ],
        ["an approval node", "unsupported_node", through("approval"), {}],
        [
            "a missing true branch",
            "missing_branch",
            oneBranch("false"),
            { m: contains("a") },
        ],
        [
            "a missing false branch",
            "missing_branch",
            oneBranch("true"),
            { m: contains("a") },
        ],
        [
            "a condition with no branches",
            "missing_branch",
            oneBranch(),
            { m: contains("a") },
        ],
        [
            "a dead end",
            "dead_end",
            definition(
                [input, node("t", "tool"), output],
                [edge("i", "o"), edge("i", "t")],
            ),
            { t: { toolId: "uppercase" } },
        ],
        [
            "a condition value the database cannot store",
            "invalid_config",
            through("condition"),
            { m: contains("a\u0000") },
        ],
        [
            "a condition value with an unpaired surrogate",
            "invalid_config",
            through("condition"),
            { m: contains("\ud800") },
        ],
        ["six agent nodes", "too_many_agents", agents(6).definition, agents(6).config],
        ["an agent without configuration", "invalid_config", through("agent"), {}],
        [
            "an agent ID that is not a UUID",
            "invalid_config",
            through("agent"),
            { m: { agentId: "me" } },
        ],
        ["a tool without configuration", "invalid_config", through("tool"), {}],
        [
            "an unknown tool",
            "invalid_config",
            through("tool"),
            { m: { toolId: "constructor" } },
        ],
        ["a condition without a rule", "invalid_config", through("condition"), {}],
        [
            "an unsupported operator",
            "invalid_config",
            through("condition"),
            { m: { operator: "matches", value: "a" } },
        ],
        [
            "an empty condition value",
            "invalid_config",
            through("condition"),
            { m: contains("") },
        ],
        [
            "an oversized condition value",
            "invalid_config",
            through("condition"),
            { m: contains("a".repeat(1001)) },
        ],
        [
            "unknown configuration keys",
            "invalid_config",
            through("agent"),
            { m: { ...agent, prompt: "x" } },
        ],
        ["a configuration that is not an object", "invalid_config", simple, []],
        [
            "configuration on an input node",
            "unexpected_config",
            simple,
            { i: agent },
        ],
        [
            "configuration for a missing node",
            "unexpected_config",
            simple,
            { gone: agent },
        ],
    ])("rejects %s", async (_case, code, shape, config) => {
        const readiness = checkReadiness(shape, config);
        expect(
            !readiness.ready && readiness.issues.map((issue) => issue.code),
        ).toContain(code);

        const handlers = fakeHandlers();
        const { result, events } = await run({
            definition: shape,
            config,
            handlers,
        });
        expect(result.status).toBe("rejected");
        expect(events).toEqual([]);
        expect(handlers.agent).not.toHaveBeenCalled();
    });

    it("leaves unfinished drafts savable", () => {
        for (const draft of [
            oneBranch(),
            definition([node("t", "tool")], []),
            definition([], []),
        ]) {
            expect(workflowDefinitionSchema.safeParse(draft).success).toBe(true);
            expect(checkReadiness(draft, {}).ready).toBe(false);
        }
    });

    it("accepts emoji in a condition value", () => {
        expect(
            checkReadiness(through("condition"), { m: contains("😀") }).ready,
        ).toBe(true);
    });

    it("does not read configuration from the object prototype", () => {
        const shape = definition(
            [input, node("constructor", "output")],
            [edge("i", "constructor")],
        );

        expect(checkReadiness(shape, {}).ready).toBe(true);
    });
});
