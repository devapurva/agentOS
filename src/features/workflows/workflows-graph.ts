import {
    WORKFLOW_MAX_EDGES,
    isConditionHandle,
    type WorkflowEdge,
    type WorkflowNode,
} from "@/features/workflows/workflows-data";

/** The parts of a graph these helpers need; positions and data are ignored. */
export type GraphNode = Pick<WorkflowNode, "id" | "type">;
export type GraphEdge = Pick<
    WorkflowEdge,
    "id" | "source" | "target" | "sourceHandle"
>;
export type Graph = {
    nodes: readonly GraphNode[];
    edges: readonly GraphEdge[];
};

/** An edge that does not exist yet. Handles may come from untyped UI events. */
export type ProposedConnection = {
    source: string;
    target: string;
    sourceHandle?: string | null;
};

export type ConnectionProblem =
    | "missing_endpoint"
    | "self_connection"
    | "input_target"
    | "output_source"
    | "invalid_handle"
    | "duplicate_connection"
    | "too_many_edges"
    | "cycle";

export const connectionProblemMessages: Record<ConnectionProblem, string> = {
    missing_endpoint: "Both ends of a connection must be existing nodes.",
    self_connection: "A node can't connect to itself.",
    input_target: "Input nodes can't receive connections.",
    output_source: "Output nodes can't start connections.",
    invalid_handle:
        "Connections from a condition must use its True or False branch.",
    duplicate_connection: "These nodes are already connected.",
    too_many_edges: `A workflow can have at most ${WORKFLOW_MAX_EDGES} connections.`,
    cycle: "This connection would create a loop.",
};

export type GraphIssue =
    | { kind: "duplicate_node_id"; id: string }
    | { kind: "duplicate_edge_id"; id: string }
    | { kind: "invalid_edge"; id: string; problem: ConnectionProblem }
    | { kind: "cycle"; nodeIds: string[] };

/**
 * Kahn's algorithm: repeatedly removes nodes with no incoming edges. Whatever
 * cannot be removed is on a cycle or downstream of one. Edges with a missing
 * endpoint are ignored; findGraphIssues reports those separately.
 */
export function findCyclicNodeIds({ nodes, edges }: Graph): string[] {
    const incoming = new Map(nodes.map((node) => [node.id, 0]));
    const targets = new Map<string, string[]>();

    for (const { source, target } of edges) {
        const count = incoming.get(target);
        if (count === undefined || !incoming.has(source)) continue;
        incoming.set(target, count + 1);
        const existing = targets.get(source);
        if (existing) existing.push(target);
        else targets.set(source, [target]);
    }

    const queue = [...incoming].flatMap(([id, count]) =>
        count === 0 ? [id] : [],
    );
    // The queue grows while it is being read.
    for (let index = 0; index < queue.length; index += 1) {
        for (const target of targets.get(queue[index]) ?? []) {
            const remaining = (incoming.get(target) ?? 0) - 1;
            incoming.set(target, remaining);
            if (remaining === 0) queue.push(target);
        }
    }

    const removed = new Set(queue);
    return [...incoming.keys()].filter((id) => !removed.has(id));
}

export function hasCycle(graph: Graph) {
    return findCyclicNodeIds(graph).length > 0;
}

/** Problems with one edge's own endpoints and handle. */
function findEndpointProblem(
    nodesById: ReadonlyMap<string, GraphNode>,
    { source, target, sourceHandle }: ProposedConnection,
): ConnectionProblem | null {
    const sourceNode = nodesById.get(source);
    const targetNode = nodesById.get(target);

    if (!sourceNode || !targetNode) return "missing_endpoint";
    if (source === target) return "self_connection";
    if (targetNode.type === "input") return "input_target";
    if (sourceNode.type === "output") return "output_source";

    const handleIsValid =
        sourceNode.type === "condition"
            ? isConditionHandle(sourceHandle)
            : (sourceHandle ?? null) === null;
    return handleIsValid ? null : "invalid_handle";
}

/** Two edges are duplicates when they leave the same branch for one target. */
function getConnectionKey({
    source,
    target,
    sourceHandle,
}: ProposedConnection) {
    return JSON.stringify([source, sourceHandle ?? null, target]);
}

/** Returns why a new connection is not allowed, or null when it is. */
export function findConnectionProblem(
    graph: Graph,
    connection: ProposedConnection,
): ConnectionProblem | null {
    const endpointProblem = findEndpointProblem(
        new Map(graph.nodes.map((node) => [node.id, node])),
        connection,
    );
    if (endpointProblem) return endpointProblem;

    const key = getConnectionKey(connection);
    if (graph.edges.some((edge) => getConnectionKey(edge) === key)) {
        return "duplicate_connection";
    }
    if (graph.edges.length >= WORKFLOW_MAX_EDGES) return "too_many_edges";

    const { source, target } = connection;
    return hasCycle({
        nodes: graph.nodes,
        edges: [...graph.edges, { id: "", source, target }],
    })
        ? "cycle"
        : null;
}

/**
 * Structural problems that make a graph unusable. Unfinished work, such as
 * disconnected nodes, a missing input or an empty canvas, is not an issue.
 */
export function findGraphIssues(graph: Graph): GraphIssue[] {
    const issues: GraphIssue[] = [];

    const nodesById = new Map<string, GraphNode>();
    for (const node of graph.nodes) {
        if (nodesById.has(node.id)) {
            issues.push({ kind: "duplicate_node_id", id: node.id });
        }
        nodesById.set(node.id, node);
    }

    const edgeIds = new Set<string>();
    const connectionKeys = new Set<string>();
    for (const edge of graph.edges) {
        if (edgeIds.has(edge.id)) {
            issues.push({ kind: "duplicate_edge_id", id: edge.id });
        }
        edgeIds.add(edge.id);

        const key = getConnectionKey(edge);
        const problem =
            findEndpointProblem(nodesById, edge) ??
            (connectionKeys.has(key) ? "duplicate_connection" : null);
        connectionKeys.add(key);
        if (problem) {
            issues.push({ kind: "invalid_edge", id: edge.id, problem });
        }
    }

    // A self-connection is already reported above as an invalid edge.
    const cyclicNodeIds = findCyclicNodeIds({
        nodes: graph.nodes,
        edges: graph.edges.filter((edge) => edge.source !== edge.target),
    });
    if (cyclicNodeIds.length > 0) {
        issues.push({ kind: "cycle", nodeIds: cyclicNodeIds });
    }

    return issues;
}
