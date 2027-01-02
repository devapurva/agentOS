/**
 * Rebuilds a run from its history and checks it against the workflow
 * definition, which is immutable for the life of a run. replayEvents can only
 * tell that a history is well formed. Here the workflow is run again on paper:
 * every node's input, every condition's branch and every skip must be what the
 * definition and the results so far require, or the history is refused.
 */
import {
    evaluateCondition,
    gatherInput,
    type NodeResult,
} from "@/features/workflows/engine/advance";
import type {
    ApprovalDecision,
    NodeFailure,
    NodeOutput,
} from "@/features/workflows/engine/events";
import { compareIds } from "@/features/workflows/engine/order";
import {
    checkReadiness,
    checkRunInput,
    type ReadinessIssue,
    type ReadinessOptions,
    type RunnableNode,
} from "@/features/workflows/engine/readiness";
import {
    ReplayError,
    replayHistory,
} from "@/features/workflows/engine/replay";
import {
    ENGINE_MAX_TEXT_LENGTH,
    preStartFailureCodes,
    type RunState,
} from "@/features/workflows/engine/types";
import type { WorkflowEdge } from "@/features/workflows/workflows-data";
import { isStorableText } from "@/features/workflows/workflows-schema";

/**
 * What a resume has to do with a run:
 * - finished: the run has ended.
 * - awaiting_approval: an approval has no decision yet.
 * - paused: the run stopped on request, or at an approval that has a decision.
 * - interrupted: nothing marks a stop. The history just ends, possibly in the
 *   middle of a node, which is then named by inFlightNodeId.
 */
export type Disposition =
    | "finished"
    | "awaiting_approval"
    | "paused"
    | "interrupted";

export type Reconstruction = {
    state: RunState;
    lastSeq: number;
    /** In execution order, with the configuration each needs. */
    nodes: RunnableNode[];
    edges: WorkflowEdge[];
    /** The results of the nodes that succeeded, ready for the next ones. */
    results: Map<string, NodeResult>;
    /** The output nodes that succeeded so far. */
    outputs: NodeOutput[];
    failure?: NodeFailure;
    /** How many nodes, from the start of the execution order, are finished. */
    cursor: number;
    /** The next node to run, or null when every node is finished. */
    nextNodeId: string | null;
    disposition: Disposition;
    /** A node that started and never finished. It alone has to run again. */
    inFlightNodeId?: string;
    /** The decision waiting to be applied to the approval at the cursor. */
    decision?: ApprovalDecision;
};

export type ReconstructResult =
    /** The definition cannot be run; the history was not looked at. */
    | { status: "rejected"; issues: ReadinessIssue[] }
    | { status: "reconstructed"; progress: Reconstruction };

const isPreStartFailure = (code: string) =>
    preStartFailureCodes.some((item) => item === code);

/**
 * Throws a ReplayError, naming the offending event, for a history that is
 * malformed or that this definition could not have produced.
 */
export function reconstructRun(
    definition: unknown,
    events: readonly unknown[],
    options: ReadinessOptions = {},
): ReconstructResult {
    const readiness = checkReadiness(definition, options);
    if (!readiness.ready) {
        return { status: "rejected", issues: readiness.issues };
    }
    const { nodes, edges } = readiness;

    const { state, order, resolved, lastSeq, nodeSeq } = replayHistory(events);
    const invalid = (seq: number, message: string): never => {
        throw new ReplayError(seq, message);
    };

    if (checkRunInput(state.input)) invalid(1, "the run input is not valid.");
    if (
        order.length !== nodes.length ||
        nodes.some(({ id }, i) => id !== order[i])
    ) {
        invalid(1, "the nodes do not match the workflow definition.");
    }

    // The invariant normal execution enforces, held for what it wrote.
    const storable = (seq: number, what: string, value: string | undefined) => {
        if (value !== undefined && !isStorableText(value)) {
            invalid(seq, `${what} contains characters that can't be saved.`);
        }
    };

    const results = new Map<string, NodeResult>();
    const outputs: NodeOutput[] = [];
    let failure: NodeFailure | undefined;

    for (const node of nodes) {
        const recorded = state.nodes[node.id];
        if (recorded.status === "pending") break;
        const seq = nodeSeq.get(node.id) ?? lastSeq;
        const expected = gatherInput(node, edges, results, state.input);
        const reached = !failure && expected !== null;

        if (recorded.status === "skipped") {
            if (reached) invalid(seq, "a node the run reached was skipped.");
            continue;
        }
        if (failure || expected === null) {
            invalid(seq, "a node ran that the run did not reach.");
            continue;
        }
        storable(seq, "the node input", recorded.input);
        storable(seq, "the node output", recorded.output);
        storable(seq, "the error code", recorded.error?.code);
        storable(seq, "the error message", recorded.error?.message);
        // A node that failed before it started has no input to compare.
        if (recorded.input !== undefined && recorded.input !== expected) {
            invalid(seq, "the node input does not match the earlier results.");
        }

        const isApproval = node.type === "approval";
        if (!isApproval && (recorded.status === "waiting" || recorded.decision)) {
            invalid(seq, "only an approval node can wait for a decision.");
        }

        switch (recorded.status) {
            case "running":
            case "waiting":
                break;
            case "failed": {
                const { error } = recorded;
                if (
                    isApproval &&
                    recorded.decision !== "rejected" &&
                    !isPreStartFailure(error?.code ?? "")
                ) {
                    invalid(seq, "an approval failed without being rejected.");
                }
                failure = { nodeId: node.id, error: error! };
                break;
            }
            case "succeeded": {
                const output = recorded.output as string;
                if (output.length > ENGINE_MAX_TEXT_LENGTH) {
                    invalid(seq, "the node output is too long.");
                }
                const passesInput =
                    node.type === "input" ||
                    node.type === "output" ||
                    node.type === "condition" ||
                    node.type === "approval";
                if (passesInput && output !== expected) {
                    invalid(seq, "the node changed what it should pass on.");
                }
                if (isApproval && recorded.decision !== "approved") {
                    invalid(seq, "an approval completed without approval.");
                }
                const branch =
                    node.type === "condition"
                        ? evaluateCondition(expected, node.config)
                            ? "true"
                            : "false"
                        : undefined;
                if (recorded.branch !== branch) {
                    invalid(seq, "the branch does not match the node's input.");
                }
                results.set(node.id, {
                    output,
                    usage: recorded.usage,
                    ...(branch ? { branch } : {}),
                });
                if (node.type === "output") {
                    outputs.push({ nodeId: node.id, output });
                }
                break;
            }
        }
    }

    outputs.sort((a, b) => compareIds(a.nodeId, b.nodeId));
    for (const { output } of state.outputs ?? []) {
        storable(lastSeq, "the run output", output);
    }
    if (
        state.status === "succeeded" &&
        JSON.stringify(state.outputs) !== JSON.stringify(outputs)
    ) {
        invalid(lastSeq, "the outputs do not match the output nodes.");
    }

    const cursorNode = resolved < order.length ? state.nodes[order[resolved]] : undefined;
    const disposition: Disposition =
        state.status === "succeeded" || state.status === "failed"
            ? "finished"
            : cursorNode?.status === "waiting" && !cursorNode.decision
              ? "awaiting_approval"
              : state.status === "paused"
                ? "paused"
                : "interrupted";

    return {
        status: "reconstructed",
        progress: {
            state,
            lastSeq,
            nodes,
            edges,
            results,
            outputs,
            failure,
            cursor: resolved,
            nextNodeId: resolved < order.length ? order[resolved] : null,
            disposition,
            ...(cursorNode?.status === "running"
                ? { inFlightNodeId: order[resolved] }
                : {}),
            ...(cursorNode?.status === "waiting" && cursorNode.decision
                ? { decision: cursorNode.decision }
                : {}),
        },
    };
}
