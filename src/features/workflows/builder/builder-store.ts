import type { EdgeChangeset, NodeChangeset } from "@xyflow/react";
import { createStore } from "zustand/vanilla";
import {
    configData,
    toFlowEdge,
    toFlowGraph,
    toFlowNode,
    toWorkflowDefinition,
    type FlowEdge,
    type FlowNode,
} from "@/features/workflows/builder/flow-adapter";
import {
    WORKFLOW_MAX_NODES,
    compactNodeConfig,
    getNextNodeLabel,
    isConditionHandle,
    type NodeConfigDraft,
    type SaveWorkflowResult,
    type Workflow,
    type WorkflowDefinition,
    type WorkflowNodeType,
    type WorkflowPosition,
} from "@/features/workflows/workflows-data";
import {
    findConnectionProblem,
    type ConnectionProblem,
    type ProposedConnection,
} from "@/features/workflows/workflows-graph";

export type SaveStatus = "idle" | "saving" | "saved" | "error" | "conflict";

/** What one save sends, plus the edit count it was taken at. */
export type SaveSnapshot = {
    definition: WorkflowDefinition;
    revision: number;
    editCount: number;
};

type LoadedWorkflow = Pick<Workflow, "definition" | "revision">;

export type BuilderState = {
    nodes: FlowNode[];
    edges: FlowEdge[];
    /** The server revision these edits are based on. */
    revision: number;
    isDirty: boolean;
    /** Increases with every edit, to detect edits made while saving. */
    editCount: number;
    saveStatus: SaveStatus;
    saveError: string;

    applyNodeChanges: (changes: NodeChangeset<FlowNode>) => void;
    applyEdgeChanges: (changes: EdgeChangeset<FlowEdge>) => void;
    /** Returns false when the workflow already has the maximum of nodes. */
    addNode: (type: WorkflowNodeType, position: WorkflowPosition) => boolean;
    getConnectionProblem: (
        connection: ProposedConnection,
    ) => ConnectionProblem | null;
    /** Adds the edge, or returns why it is not allowed. */
    connect: (connection: ProposedConnection) => ConnectionProblem | null;
    deleteSelection: () => void;
    /**
     * Selects one node, or none. Like any selection it is not an edit: the
     * workflow is not marked unsaved.
     */
    selectNode: (nodeId: string | null) => void;
    /** Replaces a node's configuration; an empty one removes it. */
    setNodeConfig: (nodeId: string, config: NodeConfigDraft) => void;

    /** Returns null when a save is running or cannot succeed. */
    beginSave: () => SaveSnapshot | null;
    finishSave: (snapshot: SaveSnapshot, result: SaveWorkflowResult) => void;
    /** Adopts a newer server version, unless that would lose local edits. */
    syncFromServer: (workflow: LoadedWorkflow) => void;
};

function isSameConfig(
    a: NodeConfigDraft | undefined,
    b: NodeConfigDraft | undefined,
) {
    const entries = Object.entries(a ?? {});
    return (
        entries.length === Object.keys(b ?? {}).length &&
        entries.every(
            ([key, value]) => b?.[key as keyof NodeConfigDraft] === value,
        )
    );
}

export type BuilderStore = ReturnType<typeof createBuilderStore>;

/**
 * Creates the editor state for one open workflow. Always one store per
 * builder: Next.js keeps recently visited pages mounted, so a shared store
 * would leak edits between workflows.
 */
export function createBuilderStore(workflow: LoadedWorkflow) {
    return createStore<BuilderState>()((set, get) => {
        /** Applies an edit to the graph and marks it unsaved. */
        const edit = (change: Partial<Pick<BuilderState, "nodes" | "edges">>) =>
            set((state) => ({
                ...change,
                isDirty: true,
                editCount: state.editCount + 1,
                // Errors and conflicts stay visible until they are resolved.
                saveStatus:
                    state.saveStatus === "saved" ? "idle" : state.saveStatus,
            }));

        const getGraph = () => {
            const { nodes, edges } = get();
            return toWorkflowDefinition(nodes, edges);
        };

        return {
            ...toFlowGraph(workflow.definition),
            revision: workflow.revision,
            isDirty: false,
            editCount: 0,
            saveStatus: "idle",
            saveError: "",

            applyNodeChanges: (changes) => {
                const current = get().nodes;
                const positions = new Map(
                    current.map((node) => [node.id, node.position]),
                );
                // Selecting, measuring or clicking a node is not an edit.
                const isEdit = changes.toArray().some((change) => {
                    if (change.type === "position") {
                        const previous = positions.get(change.id);
                        return (
                            change.position !== undefined &&
                            (change.position.x !== previous?.x ||
                                change.position.y !== previous?.y)
                        );
                    }
                    return (
                        change.type !== "select" && change.type !== "dimensions"
                    );
                });
                const nodes = changes.applyTo(current);
                if (isEdit) edit({ nodes });
                else set({ nodes });
            },

            applyEdgeChanges: (changes) => {
                const edges = changes.applyTo(get().edges);
                if (
                    changes.toArray().some((change) => change.type !== "select")
                ) {
                    edit({ edges });
                } else {
                    set({ edges });
                }
            },

            addNode: (type, position) => {
                const { nodes } = get();
                if (nodes.length >= WORKFLOW_MAX_NODES) return false;
                edit({
                    nodes: [
                        ...nodes,
                        toFlowNode({
                            id: crypto.randomUUID(),
                            type,
                            position,
                            data: {
                                label: getNextNodeLabel(
                                    type,
                                    nodes.map((node) => node.data.label),
                                ),
                            },
                        }),
                    ],
                });
                return true;
            },

            getConnectionProblem: (connection) =>
                findConnectionProblem(getGraph(), connection),

            connect: (connection) => {
                const problem = findConnectionProblem(getGraph(), connection);
                if (problem) return problem;

                const { source, target, sourceHandle } = connection;
                edit({
                    edges: [
                        ...get().edges,
                        toFlowEdge({
                            id: crypto.randomUUID(),
                            source,
                            target,
                            ...(isConditionHandle(sourceHandle)
                                ? { sourceHandle }
                                : {}),
                        }),
                    ],
                });
                return null;
            },

            deleteSelection: () => {
                const { nodes, edges } = get();
                const removed = new Set(
                    nodes.flatMap((node) => (node.selected ? [node.id] : [])),
                );
                const remainingEdges = edges.filter(
                    (edge) =>
                        !edge.selected &&
                        !removed.has(edge.source) &&
                        !removed.has(edge.target),
                );
                if (
                    removed.size === 0 &&
                    remainingEdges.length === edges.length
                ) {
                    return;
                }
                edit({
                    nodes: nodes.filter((node) => !removed.has(node.id)),
                    edges: remainingEdges,
                });
            },

            selectNode: (nodeId) =>
                set((state) => ({
                    nodes: state.nodes.map((node) =>
                        Boolean(node.selected) === (node.id === nodeId)
                            ? node
                            : { ...node, selected: node.id === nodeId },
                    ),
                    edges: state.edges.map((edge) =>
                        edge.selected ? { ...edge, selected: false } : edge,
                    ),
                })),

            setNodeConfig: (nodeId, config) => {
                const { nodes } = get();
                const node = nodes.find(({ id }) => id === nodeId);
                const next = compactNodeConfig(config);
                if (!node || isSameConfig(node.data.config, next)) return;

                const { nodeType, label } = node.data;
                edit({
                    nodes: nodes.map((current) =>
                        current === node
                            ? {
                                  ...node,
                                  data: {
                                      nodeType,
                                      label,
                                      ...configData(next),
                                  },
                              }
                            : current,
                    ),
                });
            },

            beginSave: () => {
                const { saveStatus, isDirty, revision, editCount } = get();
                if (
                    !isDirty ||
                    saveStatus === "saving" ||
                    // The revision is outdated, so this could only conflict.
                    saveStatus === "conflict"
                ) {
                    return null;
                }
                set({ saveStatus: "saving", saveError: "" });
                return { definition: getGraph(), revision, editCount };
            },

            finishSave: (snapshot, result) => {
                if (result.status === "saved") {
                    // Edits made while saving are not on the server yet.
                    const isDirty = get().editCount !== snapshot.editCount;
                    set({
                        revision: result.revision,
                        isDirty,
                        saveStatus: isDirty ? "idle" : "saved",
                    });
                } else if (result.status === "conflict") {
                    set({ saveStatus: "conflict" });
                } else {
                    set({ saveStatus: "error", saveError: result.message });
                }
            },

            syncFromServer: (next) => {
                const { isDirty, saveStatus, revision } = get();
                if (
                    isDirty ||
                    saveStatus === "saving" ||
                    next.revision <= revision
                ) {
                    return;
                }
                set({
                    ...toFlowGraph(next.definition),
                    revision: next.revision,
                    saveStatus: "idle",
                    saveError: "",
                });
            },
        };
    });
}
