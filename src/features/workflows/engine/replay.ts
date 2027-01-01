import {
    workflowEventSchema,
    type WorkflowEvent,
} from "@/features/workflows/engine/events";
import { compareIds } from "@/features/workflows/engine/order";
import {
    APPROVAL_REJECTED_CODE,
    preStartFailureCodes,
    type NodeState,
    type RunState,
} from "@/features/workflows/engine/types";

export class ReplayError extends Error {
    constructor(
        readonly seq: number,
        message: string,
    ) {
        super(`Event ${seq}: ${message}`);
        this.name = "ReplayError";
    }
}

/** What structural replay knows beyond the run's state. */
export type ReplayHistory = {
    state: RunState;
    /** Every node, in the order run.started announced. */
    order: string[];
    /** How many nodes, from the start of the order, are finished. */
    resolved: number;
    lastSeq: number;
    /** The sequence number of the last event about each node. */
    nodeSeq: Map<string, number>;
};

const isPreStartFailure = (code: string) =>
    preStartFailureCodes.some((item) => item === code);

/**
 * Checks that events, given in order, form a legal history, and rebuilds the
 * run from them. It knows node IDs but not node types, edges or
 * configuration, so it cannot check a branch decision or a node's input; see
 * reconstructRun for that.
 *
 * The rules, beyond the order of the events:
 * - Nodes start and finish one at a time, in the announced order.
 * - A node that started and never finished is in flight. It may start again
 *   only right after run.resumed, which is how a run is recovered.
 * - An approval node goes from started to waiting, then receives one decision.
 *   Once the run resumes, an approval ends the node (completed, or failed with
 *   APPROVAL_REJECTED), and nothing else can.
 * - A run pauses only between nodes, never before its last node is done, or
 *   when an approval is waiting. While paused only a decision or a resume may
 *   follow. A run cannot resume while an approval has no decision.
 */
export function replayHistory(events: readonly unknown[]): ReplayHistory {
    let state: RunState | undefined;
    let order: string[] = [];
    let nodes = new Map<string, NodeState>();
    let resolved = 0;
    /**
     * The node a resume just gave back its turn to: one that was in flight, or
     * an approval that holds a decision. The next event about it uses the turn.
     */
    let turnOf: string | undefined;
    const nodeSeq = new Map<string, number>();

    events.forEach((raw, index) => {
        const seq = index + 1;
        const fail = (message: string): never => {
            throw new ReplayError(seq, message);
        };

        const parsed = workflowEventSchema.safeParse(raw);
        if (!parsed.success) fail("malformed event.");
        const event = parsed.data as WorkflowEvent;
        if (event.seq !== seq) fail(`expected seq ${seq}, got ${event.seq}.`);

        if (event.type === "run.started") {
            if (state) fail("the run has already started.");
            const { input, nodeIds } = event.payload;
            if (new Set(nodeIds).size !== nodeIds.length) {
                fail("duplicate node IDs.");
            }
            order = nodeIds;
            nodes = new Map(nodeIds.map((id) => [id, { status: "pending" }]));
            state = {
                runId: event.runId,
                status: "running",
                input,
                nodes: {},
            };
            return;
        }

        if (!state) return fail("the run has not started.");
        if (event.runId !== state.runId) fail("belongs to another run.");
        if (state.status === "succeeded" || state.status === "failed") {
            fail("the run has already ended.");
        }
        const paused = state.status === "paused";
        if (
            paused &&
            event.type !== "run.resumed" &&
            event.type !== "approval.decided"
        ) {
            fail("the run is paused.");
        }

        const current = resolved < order.length ? order[resolved] : undefined;
        const currentNode =
            current === undefined ? undefined : nodes.get(current);

        if (event.type === "run.paused") {
            if (event.payload.reason === "manual") {
                if (!currentNode) fail("every node is finished, so nothing is left to pause.");
                if (state.failure) fail("a failed run cannot be paused.");
                if (currentNode?.status !== "pending") {
                    fail("a run pauses only between nodes.");
                }
            } else if (
                currentNode?.status !== "waiting" ||
                currentNode.decision
            ) {
                fail("no approval is waiting for a decision.");
            }
            state.status = "paused";
            state.pauseReason = event.payload.reason;
            return;
        }

        if (event.type === "run.resumed") {
            if (currentNode?.status === "waiting" && !currentNode.decision) {
                fail("an approval is still waiting for a decision.");
            }
            if ((event.payload.reason === "paused") !== paused) {
                fail(
                    paused
                        ? "a paused run resumes as paused."
                        : "the run is not paused.",
                );
            }
            state.status = "running";
            delete state.pauseReason;
            turnOf =
                currentNode?.status === "running" ||
                currentNode?.status === "waiting"
                    ? current
                    : undefined;
            return;
        }

        if (event.type === "run.succeeded" || event.type === "run.failed") {
            if (resolved !== order.length) fail("unresolved nodes remain.");
            if (event.type === "run.succeeded") {
                if (state.failure) fail("a node failed.");
                const { outputs } = event.payload;
                const sorted = outputs.every(
                    (item, i) =>
                        i === 0 ||
                        compareIds(outputs[i - 1].nodeId, item.nodeId) < 0,
                );
                const recorded = outputs.every(
                    ({ nodeId, output }) =>
                        nodes.get(nodeId)?.status === "succeeded" &&
                        nodes.get(nodeId)?.output === output,
                );
                if (!sorted || !recorded) {
                    fail("outputs do not match the node results.");
                }
                state.status = "succeeded";
                state.outputs = outputs;
            } else {
                const { nodeId, error } = event.payload;
                const failed = state.failure;
                if (
                    !failed ||
                    failed.nodeId !== nodeId ||
                    failed.error.code !== error.code ||
                    failed.error.message !== error.message
                ) {
                    fail("does not match the failed node.");
                }
                state.status = "failed";
            }
            return;
        }

        const { nodeId } = event;
        if (nodeId !== current || !currentNode) fail("node is out of order.");
        const node = currentNode as NodeState;
        nodeSeq.set(nodeId, seq);
        const hasTurn = turnOf === nodeId;

        switch (event.type) {
            case "node.started":
                if (state.failure) fail("work started after a failure.");
                // Only an in-flight node may start twice, and only once the
                // run has been resumed.
                if (
                    node.status !== "pending" &&
                    !(node.status === "running" && hasTurn)
                ) {
                    fail(`node is ${node.status}.`);
                }
                turnOf = undefined;
                node.status = "running";
                node.input = event.payload.input;
                return;
            case "node.waiting":
                if (node.status !== "running" || hasTurn) {
                    fail(`node is ${node.status}.`);
                }
                node.status = "waiting";
                return;
            case "approval.decided":
                if (node.status !== "waiting" || node.decision) {
                    fail("no approval is waiting for a decision here.");
                }
                node.decision = event.payload.decision;
                return;
            case "node.completed":
                if (node.status === "waiting") {
                    if (node.decision !== "approved" || !hasTurn) {
                        fail("the approval is not approved and resumed.");
                    }
                } else if (node.status !== "running" || hasTurn) {
                    fail(`node is ${node.status}.`);
                }
                node.status = "succeeded";
                Object.assign(node, event.payload);
                break;
            case "node.failed": {
                if (state.failure) fail("the run has already failed.");
                const { code } = event.payload.error;
                const allowed =
                    node.status === "pending"
                        ? isPreStartFailure(code)
                        : node.status === "running"
                          ? hasTurn
                              ? // An aborted run may give up on recovery.
                                isPreStartFailure(code)
                              : code !== APPROVAL_REJECTED_CODE
                          : node.status === "waiting"
                            ? node.decision === "rejected" &&
                              hasTurn &&
                              code === APPROVAL_REJECTED_CODE
                            : false;
                if (!allowed) fail(`node is ${node.status}.`);
                node.status = "failed";
                node.error = event.payload.error;
                state.failure = { nodeId, error: event.payload.error };
                break;
            }
            case "node.skipped": {
                if (node.status !== "pending") fail(`node is ${node.status}.`);
                const { reason } = event.payload;
                if ((reason === "run_failed") !== Boolean(state.failure)) {
                    fail("skip reason does not match the run.");
                }
                node.status = "skipped";
                node.skipReason = reason;
                break;
            }
        }
        turnOf = undefined;
        resolved += 1;
    });

    if (!state) throw new ReplayError(1, "there are no events.");
    const result: RunState = state;
    // fromEntries defines own properties, so an ID like "__proto__" is safe.
    result.nodes = Object.fromEntries(nodes);
    return {
        state: result,
        order,
        resolved,
        lastSeq: events.length,
        nodeSeq,
    };
}

/**
 * Rebuilds a run from its events, which must be given in order. A history that
 * stops early yields a running state; anything inconsistent throws.
 *
 * This validates that a history is well formed. It does not show that the
 * history is authentic, or consistent with the workflow that was run: replay
 * knows node IDs but not node types, edges or configuration, so it cannot
 * check a branch decision, a node's input or which nodes are outputs.
 */
export function replayEvents(events: readonly unknown[]): RunState {
    return replayHistory(events).state;
}
