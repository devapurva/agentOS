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

    const configuredDefinition: WorkflowDefinition = {
        schemaVersion: 1,
        nodes: [
            {
                id: "a",
                type: "condition",
                position: { x: 0, y: 0 },
                data: {
                    label: "A",
                    config: { operator: "equals", value: "  spaced\n " },
                },
            },
            {
                id: "b",
                type: "tool",
                position: { x: 1, y: 0 },
                data: { label: "B", config: { toolId: "sort_lines" } },
            },
        ],
        edges: [],
    };

    it("round-trips configuration exactly, without sharing objects", () => {
        const { nodes, edges } = toFlowGraph(configuredDefinition);
        const result = toWorkflowDefinition(nodes, edges);

        expect(result).toEqual(configuredDefinition);
        expect(workflowDefinitionSchema.parse(result)).toEqual(
            configuredDefinition,
        );
        expect(nodes[0].data.config).not.toBe(
            configuredDefinition.nodes[0].data.config,
        );
        expect(result.nodes[0].data.config).not.toBe(nodes[0].data.config);
    });

    it("adds no configuration and drops an empty one", () => {
        const plain = toFlowGraph(definition);
        expect(plain.nodes.some((node) => "config" in node.data)).toBe(false);

        const { nodes, edges } = toFlowGraph({
            ...configuredDefinition,
            nodes: configuredDefinition.nodes.map((node) => ({
                ...node,
                data: { ...node.data, config: {} },
            })),
        });
        const saved = toWorkflowDefinition(nodes, edges);
        for (const { data } of [...nodes, ...saved.nodes]) {
            expect(data).not.toHaveProperty("config");
        }
    });

    it("does not share position objects with the source", () => {
        const { nodes } = toFlowGraph(definition);
        expect(nodes[0].position).not.toBe(definition.nodes[0].position);
    });
});
