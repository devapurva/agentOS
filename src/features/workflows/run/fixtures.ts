/** Builders for run events and runs, shared by the debugger's tests. */
import type { WorkflowEvent } from "@/features/workflows/engine/events";
import type { RunSummary } from "@/features/workflows/run/run-data";

export const RUN_ID = "a1111111-1111-4111-8111-111111111111";
export const WORKFLOW_ID = "e1111111-1111-4111-8111-111111111111";

const at = (seq: number) =>
    new Date(Date.UTC(2026, 0, 1, 0, 0, seq)).toISOString();

/** An event without the fields that events() fills in. */
type Draft = WorkflowEvent extends infer Event
    ? Event extends WorkflowEvent
        ? Omit<Event, "runId" | "seq" | "timestamp">
        : never
    : never;

/** Events numbered from 1, in the order given. */
export function events(...drafts: Draft[]): WorkflowEvent[] {
    return drafts.map(
        (draft, index) =>
            ({
                ...draft,
                runId: RUN_ID,
                seq: index + 1,
                timestamp: at(index + 1),
            }) as WorkflowEvent,
    );
}

export const runStarted = (...nodeIds: string[]): Draft => ({
    type: "run.started",
    payload: { input: "hi", nodeIds },
});
export const nodeStarted = (nodeId: string, input = "in"): Draft => ({
    type: "node.started",
    nodeId,
    payload: { input },
});
export const nodeCompleted = (
    nodeId: string,
    output = "out",
    extra: { branch?: "true" | "false" } = {},
): Draft => ({
    type: "node.completed",
    nodeId,
    payload: { output, ...extra },
});
export const nodeFailed = (nodeId: string, code = "BOOM", message = "It broke."): Draft => ({
    type: "node.failed",
    nodeId,
    payload: { error: { code, message } },
});
export const nodeSkipped = (
    nodeId: string,
    reason: "branch_not_taken" | "run_failed" = "run_failed",
): Draft => ({ type: "node.skipped", nodeId, payload: { reason } });
export const nodeWaiting = (nodeId: string): Draft => ({
    type: "node.waiting",
    nodeId,
    payload: {},
});
export const approvalDecided = (
    nodeId: string,
    decision: "approved" | "rejected",
): Draft => ({ type: "approval.decided", nodeId, payload: { decision } });
export const runPaused = (reason: "manual" | "approval" = "manual"): Draft => ({
    type: "run.paused",
    payload: { reason },
});
export const runResumed = (
    reason: "paused" | "interrupted" = "paused",
): Draft => ({ type: "run.resumed", payload: { reason } });
export const runSucceeded = (): Draft => ({
    type: "run.succeeded",
    payload: { outputs: [{ nodeId: "out", output: "done" }] },
});
export const runFailed = (nodeId: string, code = "BOOM", message = "It broke."): Draft => ({
    type: "run.failed",
    payload: { nodeId, error: { code, message } },
});

export function runSummary(override: Partial<RunSummary> = {}): RunSummary {
    return {
        id: RUN_ID,
        workflowId: WORKFLOW_ID,
        workflowName: "Flow",
        workflowRevision: 1,
        status: "running",
        outputs: null,
        errorCode: null,
        errorMessage: null,
        cancelRequestedAt: null,
        pauseReason: null,
        waitingNodeId: null,
        approvalDecision: null,
        pauseRequestedAt: null,
        heartbeatAt: at(1),
        lastSeq: 0,
        createdAt: at(0),
        startedAt: at(0),
        completedAt: null,
        ...override,
    };
}
