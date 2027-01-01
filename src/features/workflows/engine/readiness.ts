/**
 * Whether a saved definition can be run. Saving allows unfinished drafts, so
 * this is stricter than the definition schema, which it builds on.
 */
import { z } from "zod";
import { isUuid } from "@/features/executions/executions-data";
import { compareIds, getExecutionOrder } from "@/features/workflows/engine/order";
import { simulatedToolIds } from "@/features/workflows/engine/tools";
import {
    ENGINE_MAX_AGENT_NODES,
    ENGINE_MAX_CONDITION_VALUE_LENGTH,
    conditionOperators,
    type AgentNodeConfig,
    type ConditionNodeConfig,
    type ToolNodeConfig,
} from "@/features/workflows/engine/types";
import {
    conditionHandles,
    type WorkflowDefinition,
    type WorkflowEdge,
    type WorkflowNode,
} from "@/features/workflows/workflows-data";
import {
    isStorableText,
    workflowDefinitionSchema,
} from "@/features/workflows/workflows-schema";

export type ReadinessIssueCode =
    | "invalid_definition"
    | "input_node_count"
    | "missing_output"
    | "unreachable_node"
    | "missing_branch"
    | "dead_end"
    | "unsupported_node"
    | "too_many_agents"
    | "invalid_config"
    | "unexpected_config"
    | "invalid_input"
    | "input_too_long";

export type ReadinessIssue = {
    code: ReadinessIssueCode;
    message: string;
    nodeId?: string;
};

/** A node paired with the validated configuration its type needs. */
export type RunnableNode = { id: string } & (
    | { type: "input" | "output" }
    | { type: "agent"; config: AgentNodeConfig }
    | { type: "tool"; config: ToolNodeConfig }
    | { type: "condition"; config: ConditionNodeConfig }
);

export type Readiness =
    | {
          ready: true;
          /** In execution order. */
          nodes: RunnableNode[];
          edges: WorkflowEdge[];
      }
    | { ready: false; issues: ReadinessIssue[] };

const agentConfigSchema = z.strictObject({
    agentId: z.string().refine(isUuid),
});
const toolConfigSchema = z.strictObject({
    toolId: z.enum(simulatedToolIds),
});
const conditionConfigSchema = z.strictObject({
    operator: z.enum(conditionOperators),
    value: z
        .string()
        .min(1)
        .max(ENGINE_MAX_CONDITION_VALUE_LENGTH)
        .refine(isStorableText),
});

function findReachable(startId: string, edges: readonly WorkflowEdge[]) {
    const reachable = new Set([startId]);
    // A Set keeps growing while it is iterated, which makes it the queue.
    for (const id of reachable) {
        for (const { source, target } of edges) {
            if (source === id) reachable.add(target);
        }
    }
    return reachable;
}

/**
 * With both rules met, every node that runs passes control to another until an
 * output is reached, so a run without failures always produces an output.
 */
function findOpenPaths(
    nodes: readonly WorkflowNode[],
    edges: readonly WorkflowEdge[],
): ReadinessIssue[] {
    return nodes.flatMap(({ id, type }): ReadinessIssue[] => {
        const outgoing = edges.filter((edge) => edge.source === id);
        if (type === "condition") {
            const missing = conditionHandles.filter(
                (handle) =>
                    !outgoing.some((edge) => edge.sourceHandle === handle),
            );
            return missing.map((handle) => ({
                code: "missing_branch",
                nodeId: id,
                message: `Connect the ${handle} branch of this condition.`,
            }));
        }
        return type !== "output" && outgoing.length === 0
            ? [
                  {
                      code: "dead_end",
                      nodeId: id,
                      message: "This node doesn't lead to an output.",
                  },
              ]
            : [];
    });
}

function toRunnableNode(
    { id, type }: WorkflowNode,
    config: unknown,
): RunnableNode | ReadinessIssue {
    const invalid: ReadinessIssue = {
        code: "invalid_config",
        nodeId: id,
        message: `This ${type} node is not configured correctly.`,
    };

    switch (type) {
        case "approval":
            return {
                code: "unsupported_node",
                nodeId: id,
                message: "Human approval nodes can't be run yet.",
            };
        case "input":
        case "output":
            return config === undefined
                ? { id, type }
                : {
                      code: "unexpected_config",
                      nodeId: id,
                      message: `An ${type} node takes no configuration.`,
                  };
        case "agent": {
            const parsed = agentConfigSchema.safeParse(config);
            return parsed.success ? { id, type, config: parsed.data } : invalid;
        }
        case "tool": {
            const parsed = toolConfigSchema.safeParse(config);
            return parsed.success ? { id, type, config: parsed.data } : invalid;
        }
        case "condition": {
            const parsed = conditionConfigSchema.safeParse(config);
            return parsed.success ? { id, type, config: parsed.data } : invalid;
        }
    }
}

export function checkReadiness(
    definition: unknown,
    config: unknown,
): Readiness {
    const parsed = workflowDefinitionSchema.safeParse(definition);
    if (!parsed.success) {
        return {
            ready: false,
            issues: parsed.error.issues.map(({ message }) => ({
                code: "invalid_definition",
                message,
            })),
        };
    }
    const configs = z.record(z.string(), z.unknown()).safeParse(config);
    if (!configs.success) {
        return {
            ready: false,
            issues: [
                {
                    code: "invalid_config",
                    message: "Node configuration must be an object.",
                },
            ],
        };
    }

    const { nodes, edges }: WorkflowDefinition = parsed.data;
    const sorted = [...nodes].sort((a, b) => compareIds(a.id, b.id));
    const issues: ReadinessIssue[] = [];

    const inputs = sorted.filter((node) => node.type === "input");
    if (inputs.length !== 1) {
        issues.push({
            code: "input_node_count",
            message: "A workflow needs exactly one input node.",
        });
    }
    if (!sorted.some((node) => node.type === "output")) {
        issues.push({
            code: "missing_output",
            message: "A workflow needs at least one output node.",
        });
    }
    if (
        sorted.filter((node) => node.type === "agent").length >
        ENGINE_MAX_AGENT_NODES
    ) {
        issues.push({
            code: "too_many_agents",
            message: `A workflow can run at most ${ENGINE_MAX_AGENT_NODES} agent nodes.`,
        });
    }
    // With no single starting point, reachability has no meaning.
    if (inputs.length === 1) {
        const reachable = findReachable(inputs[0].id, edges);
        for (const { id } of sorted) {
            if (!reachable.has(id)) {
                issues.push({
                    code: "unreachable_node",
                    nodeId: id,
                    message: "This node is not connected to the input.",
                });
            }
        }
    }

    issues.push(...findOpenPaths(sorted, edges));

    const runnable = new Map<string, RunnableNode>();
    for (const node of sorted) {
        const result = toRunnableNode(
            node,
            Object.hasOwn(configs.data, node.id)
                ? configs.data[node.id]
                : undefined,
        );
        if ("code" in result) issues.push(result);
        else runnable.set(node.id, result);
    }

    const nodeIds = new Set(sorted.map(({ id }) => id));
    for (const id of Object.keys(configs.data).sort(compareIds)) {
        if (!nodeIds.has(id)) {
            issues.push({
                code: "unexpected_config",
                nodeId: id,
                message: "There is configuration for a node that doesn't exist.",
            });
        }
    }

    if (issues.length > 0) return { ready: false, issues };

    return {
        ready: true,
        nodes: getExecutionOrder([...nodeIds], edges).map(
            (id) => runnable.get(id) as RunnableNode,
        ),
        edges,
    };
}
