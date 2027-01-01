/**
 * Workflow domain: framework-independent types, limits and helpers.
 *
 * Nothing here may import React, React Flow, Zustand or Supabase. The builder
 * converts to and from React Flow in builder/flow-adapter.ts.
 */

export const WORKFLOW_SCHEMA_VERSION = 1;

export const workflowNodeTypes = [
    "input",
    "agent",
    "condition",
    "approval",
    "tool",
    "output",
] as const;

export type WorkflowNodeType = (typeof workflowNodeTypes)[number];

/** The two outgoing branches of a condition node. */
export const conditionHandles = ["true", "false"] as const;

export type ConditionHandle = (typeof conditionHandles)[number];

export const WORKFLOW_NAME_MAX_LENGTH = 120;
export const WORKFLOW_DESCRIPTION_MAX_LENGTH = 500;
export const WORKFLOW_NODE_LABEL_MAX_LENGTH = 80;
export const WORKFLOW_ID_MAX_LENGTH = 64;
export const WORKFLOW_MAX_NODES = 200;
export const WORKFLOW_MAX_EDGES = 500;
export const WORKFLOW_MAX_COORDINATE = 1_000_000;

export const conditionOperators = ["contains", "equals", "not_equals"] as const;

export type ConditionOperator = (typeof conditionOperators)[number];

/** The simulated tools a tool node can use. */
export const simulatedToolIds = [
    "uppercase",
    "word_count",
    "sort_lines",
] as const;

export type SimulatedToolId = (typeof simulatedToolIds)[number];

export const WORKFLOW_CONDITION_VALUE_MAX_LENGTH = 1_000;

/* What a node needs to run. Input and output nodes need nothing. */
export type AgentNodeConfig = { agentId: string };
export type ToolNodeConfig = { toolId: SimulatedToolId };
export type ConditionNodeConfig = {
    operator: ConditionOperator;
    value: string;
};

/**
 * Configuration as stored: a draft may set only some fields. The definition
 * schema decides which of them a node of each type may have.
 */
export type NodeConfigDraft = Partial<
    AgentNodeConfig & ToolNodeConfig & ConditionNodeConfig
>;

export type WorkflowPosition = { x: number; y: number };

export type WorkflowNodeData = { label: string; config?: NodeConfigDraft };

export type WorkflowNode = {
    id: string;
    type: WorkflowNodeType;
    position: WorkflowPosition;
    data: WorkflowNodeData;
};

export type WorkflowEdge = {
    id: string;
    source: string;
    target: string;
    /** Set only on edges leaving a condition node. */
    sourceHandle?: ConditionHandle;
};

export type WorkflowDefinition = {
    schemaVersion: typeof WORKFLOW_SCHEMA_VERSION;
    nodes: WorkflowNode[];
    edges: WorkflowEdge[];
};

/** Everything the builder needs. The owner's ID is deliberately omitted. */
export type Workflow = {
    id: string;
    name: string;
    description: string;
    definition: WorkflowDefinition;
    revision: number;
    updatedAt: string;
};

/** Listing fields. The definition is never loaded for the list. */
export type WorkflowSummary = Pick<
    Workflow,
    "id" | "name" | "description" | "updatedAt"
>;

export type CreateWorkflowResult =
    | { status: "created"; id: string }
    | { status: "error"; message: string };

export type SaveWorkflowResult =
    | { status: "saved"; revision: number }
    | { status: "conflict" }
    | { status: "error"; message: string };

export type DeleteWorkflowResult =
    | { status: "deleted" }
    | { status: "error"; message: string };

export const workflowNodeLabels: Record<WorkflowNodeType, string> = {
    input: "Input",
    agent: "AI Agent",
    condition: "Condition",
    approval: "Human Approval",
    tool: "Tool",
    output: "Output",
};

export function isWorkflowNodeType(value: unknown): value is WorkflowNodeType {
    return workflowNodeTypes.some((type) => type === value);
}

export function isConditionHandle(value: unknown): value is ConditionHandle {
    return conditionHandles.some((handle) => handle === value);
}

export function createEmptyDefinition(): WorkflowDefinition {
    return { schemaVersion: WORKFLOW_SCHEMA_VERSION, nodes: [], edges: [] };
}

/** A copy without unset fields, or undefined when nothing is set. */
export function compactNodeConfig(
    config: NodeConfigDraft | undefined,
): NodeConfigDraft | undefined {
    const entries = Object.entries(config ?? {}).filter(
        ([, value]) => value !== undefined,
    );
    return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

/** "Tool", then "Tool 2", "Tool 3" and so on, so nodes can be told apart. */
export function getNextNodeLabel(
    type: WorkflowNodeType,
    existingLabels: Iterable<string>,
) {
    const taken = new Set(existingLabels);
    const base = workflowNodeLabels[type];
    let label = base;
    for (let suffix = 2; taken.has(label); suffix += 1) {
        label = `${base} ${suffix}`;
    }
    return label;
}

export function buildWorkflowHref(id: string) {
    return `/workflows/${id}`;
}
