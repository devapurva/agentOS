/**
 * The browser's only way to the run API. Each call answers with a value and
 * never throws: a response is "ok" or a "problem" the server gave, and a
 * request that got no response is "network". Bodies are checked just enough to
 * trust their shape; the server has already validated the events themselves.
 */
import {
    NETWORK_MESSAGE,
    type RunProblem,
    type RunSummary,
    type StartRequest,
    type WorkflowEvent,
    type WorkflowRunStatus,
} from "@/features/workflows/run/run-data";
import type { ApprovalDecision } from "@/features/workflows/engine/events";
import { isWorkflowRunStatus } from "@/features/workflows/workflows-runs-data";

export type ApiResult<T> =
    | { kind: "ok"; httpStatus: number; value: T }
    | { kind: "problem"; problem: RunProblem }
    | { kind: "network"; message: string };

export type StartedRun = { runId: string; status: WorkflowRunStatus };
export type RunSnapshot = { run: RunSummary; events: WorkflowEvent[] };
export type CancelOutcome = {
    status: WorkflowRunStatus;
    cancelRequested: boolean;
};
export type RecoverOutcome = { status: WorkflowRunStatus; recovered: boolean };
export type PauseOutcome = {
    status: WorkflowRunStatus;
    pauseRequested: boolean;
};
export type DecisionOutcome = { nodeId: string; decision: ApprovalDecision };
/** approvalPending: nothing ran, because an approval has no decision. */
export type ResumeOutcome = {
    status: WorkflowRunStatus;
    approvalPending: boolean;
};

/** Just enough of a running run to reconnect to it. */
export type ActiveRun = {
    runId: string;
    status: WorkflowRunStatus;
    workflowRevision: number;
    startedAt: string;
};

export type RunApi = {
    /** The workflow's running run, or null. Read only. */
    active: (
        workflowId: string,
        signal?: AbortSignal,
    ) => Promise<ApiResult<{ run: ActiveRun | null }>>;
    start: (
        workflowId: string,
        request: StartRequest,
        signal?: AbortSignal,
    ) => Promise<ApiResult<StartedRun>>;
    get: (
        workflowId: string,
        runId: string,
        afterSeq: number,
        signal?: AbortSignal,
    ) => Promise<ApiResult<RunSnapshot>>;
    cancel: (
        workflowId: string,
        runId: string,
    ) => Promise<ApiResult<CancelOutcome>>;
    recover: (
        workflowId: string,
        runId: string,
    ) => Promise<ApiResult<RecoverOutcome>>;
    /** Asks a running run to pause at its next node boundary. */
    pause: (
        workflowId: string,
        runId: string,
    ) => Promise<ApiResult<PauseOutcome>>;
    /** Records a decision. The run stays paused until it is resumed. */
    decide: (
        workflowId: string,
        runId: string,
        nodeId: string,
        decision: ApprovalDecision,
    ) => Promise<ApiResult<DecisionOutcome>>;
    /** Continues a paused run, or recovers one whose executor stopped. */
    resume: (
        workflowId: string,
        runId: string,
    ) => Promise<ApiResult<ResumeOutcome>>;
};

type Fetch = typeof fetch;

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);

const isStatus = (value: unknown): value is WorkflowRunStatus =>
    isWorkflowRunStatus(value);

function isEvent(value: unknown): value is WorkflowEvent {
    return (
        isRecord(value) &&
        typeof value.runId === "string" &&
        typeof value.type === "string" &&
        typeof value.timestamp === "string" &&
        typeof value.seq === "number" &&
        Number.isSafeInteger(value.seq) &&
        value.seq >= 1 &&
        isRecord(value.payload)
    );
}

function isRun(value: unknown): value is RunSummary {
    return (
        isRecord(value) &&
        typeof value.id === "string" &&
        isStatus(value.status) &&
        typeof value.lastSeq === "number" &&
        typeof value.workflowRevision === "number" &&
        typeof value.heartbeatAt === "string" &&
        (value.pauseReason === null ||
            value.pauseReason === "manual" ||
            value.pauseReason === "approval") &&
        (value.waitingNodeId === null ||
            typeof value.waitingNodeId === "string") &&
        (value.approvalDecision === null ||
            value.approvalDecision === "approved" ||
            value.approvalDecision === "rejected") &&
        (value.pauseRequestedAt === null ||
            typeof value.pauseRequestedAt === "string")
    );
}

function toProblem(httpStatus: number, body: unknown): RunProblem {
    const error = isRecord(body) && isRecord(body.error) ? body.error : null;
    const issues =
        error && Array.isArray(error.issues)
            ? error.issues.flatMap((issue) =>
                  isRecord(issue) && typeof issue.message === "string"
                      ? [issue.message]
                      : [],
              )
            : [];
    return {
        httpStatus,
        code:
            error && typeof error.code === "string" ? error.code : "BAD_RESPONSE",
        issues,
    };
}

export function createRunApi(fetchImpl: Fetch = (...args) => fetch(...args)): RunApi {
    async function request<T>(
        url: string,
        init: RequestInit,
        parse: (data: Record<string, unknown>) => T | null,
    ): Promise<ApiResult<T>> {
        let response: Response;
        try {
            response = await fetchImpl(url, {
                ...init,
                credentials: "same-origin",
                cache: "no-store",
            });
        } catch {
            return { kind: "network", message: NETWORK_MESSAGE };
        }

        let body: unknown = null;
        try {
            body = await response.json();
        } catch {
            // A proxy's error page, for instance. Handled below.
        }
        if (!response.ok) {
            return { kind: "problem", problem: toProblem(response.status, body) };
        }
        const data = isRecord(body) && isRecord(body.data) ? body.data : null;
        const value = data && parse(data);
        return value
            ? { kind: "ok", httpStatus: response.status, value }
            : { kind: "problem", problem: toProblem(response.status, null) };
    }

    const base = (workflowId: string) =>
        `/api/workflows/${encodeURIComponent(workflowId)}/runs`;
    const runUrl = (workflowId: string, runId: string) =>
        `${base(workflowId)}/${encodeURIComponent(runId)}`;

    return {
        active: (workflowId, signal) =>
            request(base(workflowId), { method: "GET", signal }, (data) => {
                if (data.run === null) return { run: null };
                const run = data.run;
                return isRecord(run) &&
                    typeof run.runId === "string" &&
                    isStatus(run.status) &&
                    typeof run.workflowRevision === "number" &&
                    typeof run.startedAt === "string"
                    ? {
                          run: {
                              runId: run.runId,
                              status: run.status,
                              workflowRevision: run.workflowRevision,
                              startedAt: run.startedAt,
                          },
                      }
                    : null;
            }),
        start: (workflowId, startRequest, signal) =>
            request(
                base(workflowId),
                {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify(startRequest),
                    signal,
                },
                (data) =>
                    typeof data.runId === "string" && isStatus(data.status)
                        ? { runId: data.runId, status: data.status }
                        : null,
            ),
        get: (workflowId, runId, afterSeq, signal) =>
            request(
                `${runUrl(workflowId, runId)}?afterSeq=${afterSeq}`,
                { method: "GET", signal },
                (data) =>
                    isRun(data.run) &&
                    Array.isArray(data.events) &&
                    data.events.every(isEvent)
                        ? { run: data.run, events: data.events }
                        : null,
            ),
        cancel: (workflowId, runId) =>
            request(
                `${runUrl(workflowId, runId)}/cancel`,
                { method: "POST" },
                (data) =>
                    isStatus(data.status) &&
                    typeof data.cancelRequested === "boolean"
                        ? {
                              status: data.status,
                              cancelRequested: data.cancelRequested,
                          }
                        : null,
            ),
        recover: (workflowId, runId) =>
            request(
                `${runUrl(workflowId, runId)}/recover`,
                { method: "POST" },
                (data) =>
                    isStatus(data.status) && typeof data.recovered === "boolean"
                        ? { status: data.status, recovered: data.recovered }
                        : null,
            ),
        pause: (workflowId, runId) =>
            request(
                `${runUrl(workflowId, runId)}/pause`,
                { method: "POST" },
                (data) =>
                    isStatus(data.status) &&
                    typeof data.pauseRequested === "boolean"
                        ? {
                              status: data.status,
                              pauseRequested: data.pauseRequested,
                          }
                        : null,
            ),
        decide: (workflowId, runId, nodeId, decision) =>
            request(
                `${runUrl(workflowId, runId)}/approval`,
                {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ nodeId, decision }),
                },
                (data) =>
                    typeof data.nodeId === "string" &&
                    (data.decision === "approved" || data.decision === "rejected")
                        ? { nodeId: data.nodeId, decision: data.decision }
                        : null,
            ),
        resume: (workflowId, runId) =>
            request(
                `${runUrl(workflowId, runId)}/resume`,
                { method: "POST" },
                (data) =>
                    isStatus(data.status)
                        ? {
                              status: data.status,
                              approvalPending: data.approvalPending === true,
                          }
                        : null,
            ),
    };
}
