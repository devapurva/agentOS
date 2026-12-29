import { describe, expect, it } from "vitest";
import {
    WORKFLOW_MAX_EDGES,
    type WorkflowNodeType,
} from "@/features/workflows/workflows-data";
import {
    findConnectionProblem,
    findCyclicNodeIds,
    findGraphIssues,
    hasCycle,
    type Graph,
    type GraphEdge,
} from "@/features/workflows/workflows-graph";

const node = (id: string, type: WorkflowNodeType = "agent") => ({ id, type });
const edge = (
    source: string,
    target: string,
    sourceHandle?: "true" | "false",
): GraphEdge => ({
    id: `${source}-${sourceHandle ?? ""}-${target}`,
    source,
    target,
    ...(sourceHandle ? { sourceHandle } : {}),
});

describe("cycle detection", () => {
    it("accepts empty, linear and diamond-shaped graphs", () => {
        expect(hasCycle({ nodes: [], edges: [] })).toBe(false);
        expect(
            hasCycle({
                nodes: ["a", "b", "c", "d"].map((id) => node(id)),
                edges: [
                    edge("a", "b"),
                    edge("a", "c"),
                    edge("b", "d"),
                    edge("c", "d"),
                ],
            }),
        ).toBe(false);
    });

    it("finds a cycle and the nodes stuck behind it", () => {
        const graph: Graph = {
            nodes: ["start", "a", "b", "after"].map((id) => node(id)),
            edges: [
                edge("start", "a"),
                edge("a", "b"),
                edge("b", "a"),
                edge("b", "after"),
            ],
        };
        expect(findCyclicNodeIds(graph)).toEqual(["a", "b", "after"]);
    });

    it("finds a cycle in one component while another is fine", () => {
        expect(
            findCyclicNodeIds({
                nodes: ["a", "b", "x", "y"].map((id) => node(id)),
                edges: [edge("a", "b"), edge("x", "y"), edge("y", "x")],
            }),
        ).toEqual(["x", "y"]);
    });

    it("ignores edges with missing endpoints", () => {
        expect(
            hasCycle({
                nodes: [node("a")],
                edges: [edge("a", "gone"), edge("gone", "a")],
            }),
        ).toBe(false);
    });
});

describe("findConnectionProblem", () => {
    const graph: Graph = {
        nodes: [
            node("in", "input"),
            node("a"),
            node("b"),
            node("if", "condition"),
            node("out", "output"),
        ],
        edges: [edge("in", "a"), edge("a", "b"), edge("if", "b", "true")],
    };

    it("allows valid connections", () => {
        expect(
            findConnectionProblem(graph, { source: "b", target: "out" }),
        ).toBeNull();
        expect(
            findConnectionProblem(graph, {
                source: "if",
                target: "out",
                sourceHandle: "false",
            }),
        ).toBeNull();
    });

    it.each([
        ["missing source", "gone", "a", null, "missing_endpoint"],
        ["missing target", "a", "gone", null, "missing_endpoint"],
        ["itself", "a", "a", null, "self_connection"],
        ["into an input", "a", "in", null, "input_target"],
        ["out of an output", "out", "a", null, "output_source"],
        ["condition without a branch", "if", "out", null, "invalid_handle"],
        ["condition with a wrong branch", "if", "out", "x", "invalid_handle"],
        ["branch on a plain node", "a", "out", "true", "invalid_handle"],
        ["an existing connection", "a", "b", null, "duplicate_connection"],
        ["a direct loop", "b", "a", null, "cycle"],
    ])("rejects %s", (_name, source, target, sourceHandle, problem) => {
        expect(
            findConnectionProblem(graph, { source, target, sourceHandle }),
        ).toBe(problem);
    });

    it("rejects an indirect loop", () => {
        const chain: Graph = {
            nodes: ["a", "b", "c"].map((id) => node(id)),
            edges: [edge("a", "b"), edge("b", "c")],
        };
        expect(findConnectionProblem(chain, { source: "c", target: "a" })).toBe(
            "cycle",
        );
    });

    it("lets both branches of a condition reach the same node", () => {
        expect(
            findConnectionProblem(graph, {
                source: "if",
                target: "b",
                sourceHandle: "false",
            }),
        ).toBeNull();
    });

    it("enforces the connection limit", () => {
        const targets = Array.from({ length: WORKFLOW_MAX_EDGES + 1 }, (_, i) =>
            node(`t${i}`),
        );
        expect(
            findConnectionProblem(
                {
                    nodes: [node("a"), ...targets],
                    edges: targets.slice(1).map(({ id }) => edge("a", id)),
                },
                { source: "a", target: "t0" },
            ),
        ).toBe("too_many_edges");
    });
});

describe("findGraphIssues", () => {
    it("does not report disconnected nodes or an empty canvas", () => {
        expect(findGraphIssues({ nodes: [], edges: [] })).toEqual([]);
        expect(
            findGraphIssues({
                nodes: [node("a"), node("b"), node("lonely", "tool")],
                edges: [edge("a", "b")],
            }),
        ).toEqual([]);
    });

    it("reports duplicate IDs, bad edges, duplicates and cycles", () => {
        const duplicate = { ...edge("a", "b"), id: "copy" };
        expect(
            findGraphIssues({
                nodes: [node("a"), node("b"), node("b")],
                edges: [
                    edge("a", "b"),
                    edge("a", "b"),
                    duplicate,
                    edge("a", "gone"),
                ],
            }),
        ).toEqual([
            { kind: "duplicate_node_id", id: "b" },
            { kind: "duplicate_edge_id", id: "a--b" },
            {
                kind: "invalid_edge",
                id: "a--b",
                problem: "duplicate_connection",
            },
            {
                kind: "invalid_edge",
                id: "copy",
                problem: "duplicate_connection",
            },
            { kind: "invalid_edge", id: "a--gone", problem: "missing_endpoint" },
        ]);
        expect(
            findGraphIssues({
                nodes: [node("a"), node("b")],
                edges: [edge("a", "b"), edge("b", "a")],
            }),
        ).toEqual([{ kind: "cycle", nodeIds: ["a", "b"] }]);
    });
});
