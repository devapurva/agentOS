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

export type WorkflowPosition = { x: number; y: number };

export type WorkflowNodeData = { label: string };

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
