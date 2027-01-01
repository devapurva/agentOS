import { MarkerType, type Edge, type Node } from "@xyflow/react";
import {
    WORKFLOW_SCHEMA_VERSION,
    isConditionHandle,
    type WorkflowDefinition,
    type WorkflowEdge,
    type WorkflowNode,
    type WorkflowNodeType,
} from "@/features/workflows/workflows-data";

/**
 * Every node uses one React Flow type, with the workflow type kept in data.
 * React Flow's stylesheet has built-in styles for nodes typed "input" and
 * "output", which would otherwise clash with ours.
 */
export const FLOW_NODE_TYPE = "workflow";

export type FlowNode = Node<
    { nodeType: WorkflowNodeType; label: string },
    typeof FLOW_NODE_TYPE
>;
export type FlowEdge = Edge;

export function toFlowNode(node: WorkflowNode): FlowNode {
    return {
        id: node.id,
        type: FLOW_NODE_TYPE,
        position: { x: node.position.x, y: node.position.y },
        data: { nodeType: node.type, label: node.data.label },
    };
}

export function toFlowEdge(edge: WorkflowEdge): FlowEdge {
    return {
        id: edge.id,
        source: edge.source,
        target: edge.target,
        sourceHandle: edge.sourceHandle ?? null,
        markerEnd: { type: MarkerType.ArrowClosed },
    };
}

export function toFlowGraph(definition: WorkflowDefinition): {
    nodes: FlowNode[];
    edges: FlowEdge[];
} {
    return {
        nodes: definition.nodes.map(toFlowNode),
        edges: definition.edges.map(toFlowEdge),
    };
}

function toWorkflowEdge(edge: FlowEdge): WorkflowEdge {
    return {
        id: edge.id,
        source: edge.source,
        target: edge.target,
        ...(isConditionHandle(edge.sourceHandle)
            ? { sourceHandle: edge.sourceHandle }
            : {}),
    };
}

/** Drops everything that is only editor state: selection, sizes, styling. */
export function toWorkflowDefinition(
    nodes: readonly FlowNode[],
    edges: readonly FlowEdge[],
): WorkflowDefinition {
    return {
        schemaVersion: WORKFLOW_SCHEMA_VERSION,
        nodes: nodes.map((node) => ({
            id: node.id,
            type: node.data.nodeType,
            position: { x: node.position.x, y: node.position.y },
            data: { label: node.data.label },
        })),
        edges: edges.map(toWorkflowEdge),
    };
}
