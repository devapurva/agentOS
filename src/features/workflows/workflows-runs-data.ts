/**
 * Contracts of stored workflow runs. They mirror public.workflow_runs and
 * public.workflow_run_events, and are free of server-only code so that any
 * module may import them.
 */
import type {
    ApprovalDecision,
    NodeOutput,
    PauseReason,
} from "@/features/workflows/engine/events";

export const workflowRunStatuses = [
    "running",
    "paused",
    "succeeded",
    "failed",
    "cancelled",
] as const;

export type WorkflowRunStatus = (typeof workflowRunStatuses)[number];

export function isWorkflowRunStatus(
    value: unknown,
): value is WorkflowRunStatus {
    return workflowRunStatuses.some((status) => status === value);
}

/**
 * The most events one run can hold: 402 for 200 nodes, plus 4 for each of 5
 * approvals, 2 for each of 10 pauses and 2 for each of 3 recoveries.
 */
export const WORKFLOW_RUN_MAX_EVENTS = 448;

/** What start_workflow_run returned. */
export type StartedWorkflowRun = {
    runId: string;
    status: WorkflowRunStatus;
    /** Only the caller that gets true may execute the run. */
    created: boolean;
};

/** A run as listed or shown. The definition and the input are left out. */
export type WorkflowRun = {
    id: string;
    /** Null once the workflow has been deleted. */
    workflowId: string | null;
    workflowName: string;
    workflowRevision: number;
    status: WorkflowRunStatus;
    outputs: NodeOutput[] | null;
    errorCode: string | null;
    errorMessage: string | null;
    cancelRequestedAt: string | null;
    /** Why the run is paused. Null while it is running or has ended. */
    pauseReason: PauseReason | null;
    /** The approval node that is waiting, or whose decision is being applied. */
    waitingNodeId: string | null;
    /** The decision recorded for the waiting node, once there is one. */
    approvalDecision: ApprovalDecision | null;
    /** A pause the user asked for that the engine has not carried out yet. */
    pauseRequestedAt: string | null;
    heartbeatAt: string;
    lastSeq: number;
    createdAt: string;
    startedAt: string;
    completedAt: string | null;
};

/** Just enough of an active (running or paused) run to reconnect to it. */
export type ActiveWorkflowRun = {
    id: string;
    status: WorkflowRunStatus;
    workflowRevision: number;
    startedAt: string;
};

/** What an execution needs: the workflow exactly as the run started it. */
export type WorkflowRunSnapshot = {
    id: string;
    workflowId: string | null;
    workflowRevision: number;
    /** As stored. The engine validates it, so it is not parsed here. */
    definition: unknown;
    input: string;
    status: WorkflowRunStatus;
    lastSeq: number;
};

/** The two requests a user can make of a run that an executor has to see. */
export type WorkflowRunControlState = {
    status: WorkflowRunStatus;
    /** Null until the user asks for the run to stop. */
    cancelRequestedAt: string | null;
    /** Null until the user asks for a pause, and again once it is carried out. */
    pauseRequestedAt: string | null;
};

/**
 * The rights to execute a run, as the claim hands them out. The token is the
 * only thing that lets events be written, so it is kept out of every place a
 * value is copied to: serialising, inspecting and logging show a placeholder.
 * Only the repository reads it.
 */
export class WorkflowRunLease {
    readonly #token: string;
    /** When the lease expires unless it is renewed. */
    expiresAt: string;

    constructor(token: string, expiresAt: string) {
        this.#token = token;
        this.expiresAt = expiresAt;
    }

    /** For the repository's database calls and nothing else. */
    static tokenOf(lease: WorkflowRunLease): string {
        return lease.#token;
    }

    toJSON() {
        return { expiresAt: this.expiresAt };
    }

    toString() {
        return "[WorkflowRunLease]";
    }

    [Symbol.for("nodejs.util.inspect.custom")]() {
        return "WorkflowRunLease { [redacted] }";
    }
}

/** What the executor has to do with a run it asked to execute. */
export type WorkflowRunClaimMode = "start" | "paused" | "interrupted";

export type WorkflowRunClaim =
    | {
          outcome: "claimed";
          mode: WorkflowRunClaimMode;
          lease: WorkflowRunLease;
          /** The last event stored when the claim was made. */
          lastSeq: number;
      }
    /** An approval has no decision: nothing may run. */
    | { outcome: "approval_pending"; lastSeq: number }
    /** The user had asked for the run to stop and nobody was running it. */
    | { outcome: "cancelled"; lastSeq: number };

export type WorkflowRunErrorKind =
    | "unauthenticated"
    | "not_found"
    /** start: the workflow is not at the revision the caller checked. */
    | "stale_revision"
    /** start: the workflow already has an active (running or paused) run. */
    | "already_running"
    /** start: the user already has the most runs allowed at once. */
    | "too_many_runs"
    /** start: the user has created the most runs allowed in the window. */
    | "rate_limited"
    /** append: the run has already ended. */
    | "run_ended"
    | "out_of_sequence"
    | "invalid_event"
    | "limit_exceeded"
    /** claim: another executor holds a live lease on the run. */
    | "lease_held"
    /** append, renew: the token is not the run's current one. */
    | "stale_lease"
    /** decide: no approval is waiting for a decision at that node. */
    | "approval_not_waiting"
    /** decide: the approval already has a different decision. */
    | "approval_decided"
    /** claim, pause, append: the run used up its pauses, approvals or recoveries. */
    | "budget_exhausted"
    | "query_failed";
