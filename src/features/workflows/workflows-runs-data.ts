/**
 * Contracts of stored workflow runs. They mirror public.workflow_runs and
 * public.workflow_run_events, and are free of server-only code so that any
 * module may import them.
 */
import type { NodeOutput } from "@/features/workflows/engine/events";

export const workflowRunStatuses = [
    "running",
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

/** The most events one run can hold: 1 + 2 * WORKFLOW_MAX_NODES + 1. */
export const WORKFLOW_RUN_MAX_EVENTS = 402;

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
    heartbeatAt: string;
    lastSeq: number;
    createdAt: string;
    startedAt: string;
    completedAt: string | null;
};

/** Just enough of a running run to reconnect to it. */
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

export type WorkflowRunCancelState = {
    status: WorkflowRunStatus;
    /** Null until the user asks for the run to stop. */
    cancelRequestedAt: string | null;
};

export type WorkflowRunErrorKind =
    | "unauthenticated"
    | "not_found"
    /** start: the workflow is not at the revision the caller checked. */
    | "stale_revision"
    /** start: the workflow already has a running run. */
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
    | "query_failed";
