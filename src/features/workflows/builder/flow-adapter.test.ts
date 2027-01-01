import { describe, expect, it } from "vitest";
import {
    FLOW_NODE_TYPE,
    toFlowGraph,
    toWorkflowDefinition,
} from "@/features/workflows/builder/flow-adapter";
import {
    createEmptyDefinition,
    workflowNodeTypes,
    type WorkflowDefinition,
} from "@/features/workflows/workflows-data";
import { workflowDefinitionSchema } from "@/features/workflows/workflows-schema";

const definition: WorkflowDefinition = {
    schemaVersion: 1,
    nodes: workflowNodeTypes.map((type, index) => ({
        id: type,
        type,
        position: { x: index * 100, y: -index },
        data: { label: `My ${type}` },
    })),
    edges: [
        { id: "e1", source: "input", target: "condition" },
        {
            id: "e2",
            source: "condition",
            target: "output",
            sourceHandle: "false",
        },
    ],
};

describe("flow adapter", () => {
    it("round-trips every node type and both kinds of edge", () => {
        const { nodes, edges } = toFlowGraph(definition);
        expect(toWorkflowDefinition(nodes, edges)).toEqual(definition);
    });

    it("round-trips an empty definition", () => {
        const { nodes, edges } = toFlowGraph(createEmptyDefinition());
        expect(toWorkflowDefinition(nodes, edges)).toEqual(
            createEmptyDefinition(),
        );
    });

    it("keeps the workflow type in data, not in the React Flow type", () => {
        const { nodes } = toFlowGraph(definition);
        expect(new Set(nodes.map((node) => node.type))).toEqual(
            new Set([FLOW_NODE_TYPE]),
        );
        expect(nodes.map((node) => node.data.nodeType)).toEqual([
            ...workflowNodeTypes,
        ]);
    });

    it("drops editor-only state so the result passes strict validation", () => {
        const { nodes, edges } = toFlowGraph(definition);
        const result = toWorkflowDefinition(
            nodes.map((node) => ({
                ...node,
                selected: true,
                dragging: true,
                width: 208,
                height: 56,
            })),
            edges.map((edge) => ({ ...edge, selected: true, animated: true })),
        );
        expect(result).toEqual(definition);
        expect(workflowDefinitionSchema.safeParse(result).success).toBe(true);
    });

    it("does not share position objects with the source", () => {
        const { nodes } = toFlowGraph(definition);
        expect(nodes[0].position).not.toBe(definition.nodes[0].position);
    });
});
