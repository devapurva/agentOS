import {
    workflowEventSchema,
    type WorkflowEvent,
} from "@/features/workflows/engine/events";
import { compareIds } from "@/features/workflows/engine/order";
import {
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
    let state: RunState | undefined;
    let order: string[] = [];
    let nodes = new Map<string, NodeState>();
    /** How many nodes, from the start of the order, are finished. */
    let resolved = 0;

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
        if (state.status !== "running") fail("the run has already ended.");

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
        // Nodes start and finish one at a time, in the announced order.
        if (nodeId !== order[resolved]) fail("node is out of order.");
        const node = nodes.get(nodeId) as NodeState;
        const failedBeforeStarting =
            event.type === "node.failed" &&
            node.status === "pending" &&
            preStartFailureCodes.some(
                (code) => code === event.payload.error.code,
            );
        const expected =
            event.type === "node.started" || event.type === "node.skipped"
                ? "pending"
                : "running";
        if (node.status !== expected && !failedBeforeStarting) {
            fail(`node is ${node.status}.`);
        }

        switch (event.type) {
            case "node.started":
                if (state.failure) fail("work started after a failure.");
                node.status = "running";
                node.input = event.payload.input;
                return;
            case "node.completed":
                node.status = "succeeded";
                Object.assign(node, event.payload);
                break;
            case "node.failed":
                if (state.failure) fail("the run has already failed.");
                node.status = "failed";
                node.error = event.payload.error;
                state.failure = { nodeId, error: event.payload.error };
                break;
            case "node.skipped": {
                const { reason } = event.payload;
                if ((reason === "run_failed") !== Boolean(state.failure)) {
                    fail("skip reason does not match the run.");
                }
                node.status = "skipped";
                node.skipReason = reason;
                break;
            }
        }
        resolved += 1;
    });

    if (!state) throw new ReplayError(1, "there are no events.");
    const result: RunState = state;
    // fromEntries defines own properties, so an ID like "__proto__" is safe.
    result.nodes = Object.fromEntries(nodes);
    return result;
}
