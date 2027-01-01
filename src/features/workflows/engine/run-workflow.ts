import { advance, type EventDraft } from "@/features/workflows/engine/advance";
import type { WorkflowEvent } from "@/features/workflows/engine/events";
import { checkReadiness, checkRunInput } from "@/features/workflows/engine/readiness";
import { reconstructRun } from "@/features/workflows/engine/reconstruct";
import { ReplayError } from "@/features/workflows/engine/replay";
import type {
    ResumeResult,
    ResumeWorkflowOptions,
    RunResult,
    RunWorkflowOptions,
} from "@/features/workflows/engine/types";
import { isStorableText } from "@/features/workflows/workflows-schema";

/** Stamps and delivers events, numbering them after the last one stored. */
function createEmitter(
    runId: string,
    lastSeq: number,
    onEvent: RunWorkflowOptions["onEvent"],
    now: RunWorkflowOptions["now"],
) {
    let seq = lastSeq;
    return async (draft: EventDraft) => {
        seq += 1;
        await onEvent({
            ...draft,
            runId,
            seq,
            timestamp: now().toISOString(),
        } as WorkflowEvent);
    };
}

function assertRunId(runId: string) {
    // Replay rejects such a history, so fail before writing any of it.
    if (!runId || !isStorableText(runId)) {
        throw new TypeError("A run needs a valid ID.");
    }
}

/**
 * Runs a workflow one node at a time from its first node. See advance() for
 * the rules of a run, including pausing; the run can end as paused and be
 * continued with resumeWorkflow.
 */
export async function runWorkflow({
    runId,
    definition,
    input,
    handlers,
    onEvent,
    now,
    shouldPause,
    allowApprovals,
    signal = new AbortController().signal,
}: RunWorkflowOptions): Promise<RunResult> {
    assertRunId(runId);

    const readiness = checkReadiness(definition, { allowApprovals });
    if (!readiness.ready) {
        return { status: "rejected", issues: readiness.issues };
    }
    const inputIssue = checkRunInput(input);
    if (inputIssue) return { status: "rejected", issues: [inputIssue] };
    // Narrowed by checkRunInput, which TypeScript cannot see.
    const text = input as string;

    const { nodes, edges } = readiness;
    const emit = createEmitter(runId, 0, onEvent, now);

    await emit({
        type: "run.started",
        payload: { input: text, nodeIds: nodes.map(({ id }) => id) },
    });

    return advance(
        { runId, nodes, edges, handlers, signal, shouldPause, emit },
        { runInput: text, results: new Map(), outputs: [], cursor: 0 },
    );
}

/**
 * Continues a run from its stored history, with the same rules as runWorkflow.
 * Finished nodes are rebuilt from the history and never run again. What
 * happens first depends on where the history stops:
 * - paused, or at a node boundary: the run carries on with the next node;
 * - an approval with a decision: the decision is applied, then the run goes on;
 * - a node that started and never finished: only that node runs again;
 * - an approval with no decision, or a run that has ended: nothing happens
 *   and not_resumable says why.
 * Anything that does not fit the definition or is not a legal history throws
 * a ReplayError before an event is emitted. Emitted events continue the
 * history's numbering, starting with run.resumed.
 */
export async function resumeWorkflow({
    runId,
    definition,
    events,
    handlers,
    onEvent,
    now,
    shouldPause,
    allowApprovals,
    signal = new AbortController().signal,
}: ResumeWorkflowOptions): Promise<ResumeResult> {
    assertRunId(runId);

    const restored = reconstructRun(definition, events, { allowApprovals });
    if (restored.status === "rejected") return restored;
    const { progress } = restored;
    if (progress.state.runId !== runId) {
        throw new ReplayError(1, "belongs to another run.");
    }
    if (progress.disposition === "finished") {
        return { status: "not_resumable", reason: "finished" };
    }
    if (progress.disposition === "awaiting_approval") {
        return { status: "not_resumable", reason: "approval_pending" };
    }

    const emit = createEmitter(runId, progress.lastSeq, onEvent, now);
    await emit({
        type: "run.resumed",
        payload: {
            reason: progress.disposition === "paused" ? "paused" : "interrupted",
        },
    });

    return advance(
        {
            runId,
            nodes: progress.nodes,
            edges: progress.edges,
            handlers,
            signal,
            shouldPause,
            emit,
        },
        {
            runInput: progress.state.input,
            results: progress.results,
            outputs: progress.outputs,
            failure: progress.failure,
            cursor: progress.cursor,
            inFlight: progress.inFlightNodeId !== undefined,
            decision: progress.decision,
        },
    );
}
