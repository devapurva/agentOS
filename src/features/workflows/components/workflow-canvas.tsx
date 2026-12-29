"use client";

import "@xyflow/react/dist/style.css";

import {
    useCallback,
    useRef,
    useState,
    type CSSProperties,
    type DragEvent,
} from "react";
import {
    Background,
    Controls,
    ReactFlow,
    useReactFlow,
    type NodeTypes,
    type OnConnectEnd,
} from "@xyflow/react";
import { X } from "lucide-react";
import {
    useBuilderStore,
    useBuilderStoreApi,
} from "@/features/workflows/builder/builder-store-context";
import {
    FLOW_NODE_TYPE,
    type FlowEdge,
    type FlowNode,
} from "@/features/workflows/builder/flow-adapter";
import { NodeInspector } from "@/features/workflows/components/node-inspector";
import {
    NODE_DRAG_MIME_TYPE,
    NodePalette,
} from "@/features/workflows/components/node-palette";
import { WorkflowNodeCard } from "@/features/workflows/components/workflow-node";
import {
    WORKFLOW_MAX_NODES,
    isWorkflowNodeType,
    type WorkflowNodeType,
    type WorkflowPosition,
} from "@/features/workflows/workflows-data";
import {
    connectionProblemMessages,
    type ProposedConnection,
} from "@/features/workflows/workflows-graph";

// Defined once: a new object on every render would remount every node.
const nodeTypes: NodeTypes = { [FLOW_NODE_TYPE]: WorkflowNodeCard };
const deleteKeys = ["Backspace", "Delete"];
const fitViewOptions = { padding: 0.2, maxZoom: 1 };

/** Maps React Flow's own theme variables onto the app's design tokens. */
const canvasStyle = {
    "--xy-background-color": "var(--background)",
    "--xy-background-pattern-color": "var(--border)",
    "--xy-edge-stroke": "var(--muted-foreground)",
    "--xy-edge-stroke-selected": "var(--primary)",
    "--xy-edge-stroke-width": "1.5",
    "--xy-connectionline-stroke": "var(--primary)",
    "--xy-controls-button-background-color": "var(--card)",
    "--xy-controls-button-background-color-hover": "var(--accent)",
    "--xy-controls-button-color": "var(--foreground)",
    "--xy-controls-button-color-hover": "var(--foreground)",
    "--xy-controls-button-border-color": "var(--border)",
    "--xy-attribution-background-color": "transparent",
} as CSSProperties;

/** Roughly half a node, so new nodes appear centred on the chosen point. */
const NODE_CENTER_OFFSET = { x: 104, y: 28 };
/** Spacing that keeps two nodes, including a tall condition, fully apart. */
const NODE_SPACING = { x: 250, y: 140 };
const SEARCH_RADIUS = 10;

/** Grid steps around the starting point, nearest first. */
const placementSteps = Array.from(
    { length: (2 * SEARCH_RADIUS + 1) ** 2 },
    (_, index) => ({
        x: (index % (2 * SEARCH_RADIUS + 1)) - SEARCH_RADIUS,
        y: Math.floor(index / (2 * SEARCH_RADIUS + 1)) - SEARCH_RADIUS,
    }),
).sort((a, b) => Math.hypot(a.x, a.y) - Math.hypot(b.x, b.y));

/** The closest spot where a new node would not cover an existing one. */
function findFreePosition(
    nodes: readonly FlowNode[],
    start: WorkflowPosition,
): WorkflowPosition {
    const candidates = placementSteps.map((step) => ({
        x: start.x + step.x * NODE_SPACING.x,
        y: start.y + step.y * NODE_SPACING.y,
    }));
    return (
        candidates.find((candidate) =>
            nodes.every(
                ({ position }) =>
                    Math.abs(position.x - candidate.x) >= NODE_SPACING.x ||
                    Math.abs(position.y - candidate.y) >= NODE_SPACING.y,
            ),
        ) ?? start
    );
}

export function WorkflowCanvas() {
    const canvasRef = useRef<HTMLDivElement>(null);
    const store = useBuilderStoreApi();
    const nodes = useBuilderStore((state) => state.nodes);
    const edges = useBuilderStore((state) => state.edges);
    const applyNodeChanges = useBuilderStore((state) => state.applyNodeChanges);
    const applyEdgeChanges = useBuilderStore((state) => state.applyEdgeChanges);
    const { screenToFlowPosition } = useReactFlow<FlowNode, FlowEdge>();
    const [notice, setNotice] = useState("");

    /** Converts a screen point to the position of a node centred on it. */
    const toNodePosition = (screenPoint: WorkflowPosition) => {
        const point = screenToFlowPosition(screenPoint);
        return {
            x: Math.round(point.x - NODE_CENTER_OFFSET.x),
            y: Math.round(point.y - NODE_CENTER_OFFSET.y),
        };
    };

    const addNode = (type: WorkflowNodeType, position: WorkflowPosition) => {
        setNotice(
            store.getState().addNode(type, position)
                ? ""
                : `A workflow can have at most ${WORKFLOW_MAX_NODES} nodes.`,
        );
    };

    const addNodeNearCenter = (type: WorkflowNodeType) => {
        const bounds = canvasRef.current?.getBoundingClientRect();
        if (!bounds) return;
        const center = toNodePosition({
            x: bounds.left + bounds.width / 2,
            y: bounds.top + bounds.height / 2,
        });
        addNode(type, findFreePosition(store.getState().nodes, center));
    };

    const handleDrop = (event: DragEvent<HTMLDivElement>) => {
        const type = event.dataTransfer.getData(NODE_DRAG_MIME_TYPE);
        if (!isWorkflowNodeType(type)) return;
        event.preventDefault();
        addNode(type, toNodePosition({ x: event.clientX, y: event.clientY }));
    };

    const isValidConnection = useCallback(
        (connection: ProposedConnection) =>
            store.getState().getConnectionProblem(connection) === null,
        [store],
    );

    const handleConnect = useCallback(
        (connection: ProposedConnection) => {
            const problem = store.getState().connect(connection);
            setNotice(problem ? connectionProblemMessages[problem] : "");
        },
        [store],
    );

    // React Flow never calls onConnect for a connection isValidConnection
    // rejected, so the reason is worked out here when the drag ends.
    const handleConnectEnd: OnConnectEnd = useCallback(
        (_event, connection) => {
            const { fromHandle, toHandle } = connection;
            if (connection.isValid !== false || !fromHandle || !toHandle) {
                return;
            }
            const [source, target] =
                fromHandle.type === "source"
                    ? [fromHandle, toHandle]
                    : [toHandle, fromHandle];
            if (source.type !== "source" || target.type !== "target") return;

            const problem = store.getState().getConnectionProblem({
                source: source.nodeId,
                target: target.nodeId,
                sourceHandle: source.id,
            });
            if (problem) setNotice(connectionProblemMessages[problem]);
        },
        [store],
    );

    return (
        <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
            <NodePalette onAdd={addNodeNearCenter} />
            <div className="flex min-h-0 min-w-0 flex-1 flex-col xl:flex-row">
                <div
                    ref={canvasRef}
                    className="relative min-h-0 min-w-0 flex-1"
                    onDragOver={(event) => {
                        if (
                            !event.dataTransfer.types.includes(NODE_DRAG_MIME_TYPE)
                        ) {
                            return;
                        }
                        event.preventDefault();
                        event.dataTransfer.dropEffect = "copy";
                    }}
                    onDrop={handleDrop}
                >
                    <ReactFlow<FlowNode, FlowEdge>
                        aria-label="Workflow canvas"
                        nodes={nodes}
                        edges={edges}
                        nodeTypes={nodeTypes}
                        onNodesChange={applyNodeChanges}
                        onEdgesChange={applyEdgeChanges}
                        onConnect={handleConnect}
                        onConnectEnd={handleConnectEnd}
                        isValidConnection={isValidConnection}
                        deleteKeyCode={deleteKeys}
                        // null makes arrowheads use the edge colour set above.
                        defaultMarkerColor={null}
                        fitView
                        fitViewOptions={fitViewOptions}
                        minZoom={0.2}
                        style={canvasStyle}
                    >
                        <Background gap={20} />
                        <Controls
                            showInteractive={false}
                            fitViewOptions={fitViewOptions}
                        />
                    </ReactFlow>
                    {nodes.length === 0 && (
                        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center px-6 text-center">
                            <p className="text-sm font-semibold">
                                Your canvas is empty
                            </p>
                            <p className="mt-1 max-w-xs text-xs leading-relaxed text-muted-foreground">
                                Add an Input node to begin, then connect it to the
                                next step.
                            </p>
                        </div>
                    )}
                    <div
                        role="status"
                        className="pointer-events-none absolute inset-x-3 top-3 flex justify-center"
                    >
                        {notice && (
                            <p className="pointer-events-auto flex items-center gap-2 rounded-lg border border-border bg-popover px-3 py-2 text-xs shadow-lg">
                                {notice}
                                <button
                                    type="button"
                                    aria-label="Dismiss message"
                                    onClick={() => setNotice("")}
                                    className="rounded-md p-0.5 text-muted-foreground hover:bg-accent"
                                >
                                    <X className="size-3.5" aria-hidden="true" />
                                </button>
                            </p>
                        )}
                    </div>
                </div>
                <NodeInspector />
            </div>
        </div>
    );
}
