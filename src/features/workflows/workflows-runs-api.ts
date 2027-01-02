/**
 * The HTTP side of workflow runs: what each route handler does, kept out of
 * the route files so that they stay thin. Every handler authenticates through
 * the request's own Supabase session, takes the owner from it and never from
 * the request, and answers with fixed messages: database, provider and
 * session errors are never passed on.
 *
 * Nothing here reads a request's abort signal: a client that disconnects must
 * not stop a run, and only the user's cancel request may.
 */
import "server-only";

import { after, NextResponse } from "next/server";
import { z } from "zod";
import { isUuid } from "@/features/executions/executions-data";
import {
    WorkflowRepositoryError,
    getAuthenticatedUserId,
    type WorkflowsSupabaseClient,
} from "@/features/workflows/workflows-repository";
import { createAgentWorkflowHandlers } from "@/features/workflows/workflows-run-agent-handler";
import {
    resumeWorkflowExecution,
    startWorkflowExecution,
    type ResumeWorkflowExecutionResult,
    type StartWorkflowExecutionResult,
} from "@/features/workflows/workflows-run-executor";
import {
    WORKFLOW_RUN_MAX_EVENTS,
    type WorkflowRunErrorKind,
    type WorkflowRunStatus,
} from "@/features/workflows/workflows-runs-data";
import {
    WorkflowRunRepositoryError,
    getActiveWorkflowRun,
    decideWorkflowRunApproval,
    getWorkflowRun,
    getWorkflowRunControlState,
    listWorkflowRunEvents,
    markWorkflowRunInterrupted,
    requestWorkflowRunCancel,
    requestWorkflowRunPause,
} from "@/features/workflows/workflows-runs-repository";
import { createSupabaseServerClient } from "@/lib/supabase/server";

/** Room for a full-length input of three-byte characters, and the rest. */
const MAX_BODY_LENGTH = 64 * 1024;

/**
 * Starting runs is off unless this is "true". It is the switch for the
 * deployment steps in the report: the concurrency migration must be applied
 * and recovery verified before real agents may run.
 */
export const EXECUTION_ENABLED_VARIABLE = "WORKFLOW_EXECUTION_ENABLED";

type Params<T> = { params: Promise<T> };

const startBodySchema = z.strictObject({
    expectedRevision: z.int().min(1),
    idempotencyKey: z.string().refine(isUuid),
    // Length and characters are checked by the engine's own input rule, which
    // names the problem for the user.
    input: z.string(),
});

const decisionBodySchema = z.strictObject({
    nodeId: z.string().min(1).max(64),
    decision: z.enum(["approved", "rejected"]),
});

const afterSeqSchema = z
    .string()
    .regex(/^\d{1,9}$/)
    .transform(Number)
    .pipe(z.int().max(WORKFLOW_RUN_MAX_EVENTS));

function respond(status: number, data: unknown) {
    return NextResponse.json(
        { data, error: null },
        { status, headers: { "Cache-Control": "no-store" } },
    );
}

function problem(
    status: number,
    code: string,
    message: string,
    extra: Record<string, unknown> = {},
) {
    return NextResponse.json(
        { data: null, error: { code, message, ...extra } },
        { status, headers: { "Cache-Control": "no-store" } },
    );
}

const authUnavailable = () =>
    problem(
        503,
        "AUTH_UNAVAILABLE",
        "Authentication is temporarily unavailable.",
    );
const unauthenticated = () =>
    problem(
        401,
        "UNAUTHENTICATED",
        "Your session has expired. Sign in again to continue.",
    );
const notFound = () =>
    problem(404, "RUN_NOT_FOUND", "This run is not available.");
const internal = () =>
    problem(500, "INTERNAL_ERROR", "The request could not be completed.");

/** A client for this request, and its user. Or the response to send. */
async function authenticate(): Promise<
    | { supabase: WorkflowsSupabaseClient; userId: string }
    | { response: NextResponse }
> {
    let supabase: WorkflowsSupabaseClient;
    try {
        supabase = await createSupabaseServerClient();
    } catch {
        return { response: authUnavailable() };
    }
    try {
        return { supabase, userId: await getAuthenticatedUserId(supabase) };
    } catch (error) {
        return {
            response:
                error instanceof WorkflowRepositoryError &&
                error.kind === "unauthenticated"
                    ? unauthenticated()
                    : authUnavailable(),
        };
    }
}

/** Refusals that the user can understand and that a retry will not change. */
const conflicts: Partial<
    Record<WorkflowRunErrorKind, { code: string; message: string }>
> = {
    run_ended: { code: "RUN_ENDED", message: "This run has already ended." },
    lease_held: {
        code: "RUN_BEING_EXECUTED",
        message: "This run is still being executed.",
    },
    budget_exhausted: {
        code: "RUN_BUDGET_EXHAUSTED",
        message: "This run has used all its pauses or recoveries.",
    },
    limit_exceeded: {
        code: "RUN_LIMIT_EXCEEDED",
        message: "This run has too much event data to do that.",
    },
    approval_not_waiting: {
        code: "APPROVAL_NOT_WAITING",
        message: "No approval is waiting at that step.",
    },
    approval_decided: {
        code: "APPROVAL_ALREADY_DECIDED",
        message: "That approval has already been decided differently.",
    },
};

/** Kinds only are logged: never messages, which may carry names or input. */
function failed(operation: string, error: unknown) {
    if (error instanceof WorkflowRunRepositoryError) {
        console.error(
            `Workflow run ${operation} failed (kind: ${error.kind}).`,
        );
        if (error.kind === "unauthenticated") return unauthenticated();
        if (error.kind === "not_found") return notFound();
        const conflict = conflicts[error.kind];
        if (conflict) return problem(409, conflict.code, conflict.message);
    } else {
        console.error(`Workflow run ${operation} failed (kind: unexpected).`);
    }
    return internal();
}

/**
 * The run, only if the user owns it and it belongs to the workflow in the URL.
 * Anything else, including a malformed ID, is the same "not found".
 */
async function loadOwnedRun(
    supabase: WorkflowsSupabaseClient,
    userId: string,
    workflowId: string,
    runId: string,
) {
    if (!isUuid(workflowId) || !isUuid(runId)) return null;
    const run = await getWorkflowRun(supabase, userId, runId);
    return run && run.workflowId === workflowId ? run : null;
}

function describeStart(result: StartWorkflowExecutionResult) {
    switch (result.status) {
        case "started":
            return respond(202, { runId: result.runId, status: "running" });
        case "existing":
            return respond(200, {
                runId: result.runId,
                status: result.runStatus,
            });
        case "invalid_input":
            return problem(
                400,
                "INVALID_INPUT",
                "The run input can't be used.",
                { issues: result.issues },
            );
        case "not_ready":
            return problem(
                422,
                "WORKFLOW_NOT_READY",
                "This workflow can't run yet.",
                { issues: result.issues },
            );
        case "conflict":
            return problem(409, "WORKFLOW_CHANGED", result.message);
        case "already_running":
            return problem(409, "ALREADY_RUNNING", result.message);
        case "too_many_runs":
            return problem(409, "TOO_MANY_RUNS", result.message);
        case "rate_limited":
            return problem(429, "RATE_LIMITED", result.message);
        case "too_many_approvals":
            return problem(422, "TOO_MANY_APPROVALS", result.message);
        case "not_found":
            return problem(404, "WORKFLOW_NOT_FOUND", result.message);
        case "unauthenticated":
            return unauthenticated();
        case "error":
            return internal();
    }
}

export async function startRunHandler(
    request: Request,
    { params }: Params<{ id: string }>,
) {
    if (process.env[EXECUTION_ENABLED_VARIABLE] !== "true") {
        return problem(
            503,
            "EXECUTION_DISABLED",
            "Running workflows is not available yet.",
        );
    }

    let body: unknown;
    try {
        const text = await request.text();
        if (text.length > MAX_BODY_LENGTH) {
            return problem(413, "REQUEST_TOO_LARGE", "The request is too large.");
        }
        body = JSON.parse(text);
    } catch {
        return problem(
            400,
            "INVALID_REQUEST",
            "Provide a valid JSON request body.",
        );
    }
    const parsed = startBodySchema.safeParse(body);
    if (!parsed.success) {
        return problem(
            400,
            "INVALID_REQUEST",
            "The request must have expectedRevision, idempotencyKey and input only.",
        );
    }

    const { id } = await params;
    if (!isUuid(id)) {
        return problem(404, "WORKFLOW_NOT_FOUND", "This workflow isn't available.");
    }

    const auth = await authenticate();
    if ("response" in auth) return auth.response;

    try {
        const result = await startWorkflowExecution(
            { workflowId: id, ...parsed.data },
            {
                supabase: auth.supabase,
                // The executor passes the user it authenticated. The request's
                // own signal is deliberately not passed on.
                handlers: ({ supabase, userId }) =>
                    createAgentWorkflowHandlers({ supabase, userId }),
            },
        );
        if (result.status === "started") {
            // The promise never rejects. after() keeps the invocation alive
            // for it, within the route's maximum duration.
            after(() => result.completion);
        }
        return describeStart(result);
    } catch {
        console.error("Workflow run start failed (kind: unexpected).");
        return internal();
    }
}

/**
 * The run of this workflow that is active (running or paused), or null, with
 * only what is needed to reconnect to it. Read only: a run that looks stale is reported like any
 * other, and is recovered only by an explicit request.
 */
export async function activeRunHandler(
    _request: Request,
    { params }: Params<{ id: string }>,
) {
    const { id } = await params;
    if (!isUuid(id)) {
        return problem(404, "WORKFLOW_NOT_FOUND", "This workflow isn't available.");
    }
    const auth = await authenticate();
    if ("response" in auth) return auth.response;

    try {
        const run = await getActiveWorkflowRun(auth.supabase, auth.userId, id);
        return respond(200, {
            run: run && {
                runId: run.id,
                status: run.status,
                workflowRevision: run.workflowRevision,
                startedAt: run.startedAt,
            },
        });
    } catch (error) {
        if (
            error instanceof WorkflowRunRepositoryError &&
            error.kind === "not_found"
        ) {
            return problem(
                404,
                "WORKFLOW_NOT_FOUND",
                "This workflow isn't available.",
            );
        }
        return failed("discover", error);
    }
}

export async function getRunHandler(
    request: Request,
    { params }: Params<{ id: string; runId: string }>,
) {
    const query = new URL(request.url).searchParams.get("afterSeq");
    const afterSeq = afterSeqSchema.safeParse(query ?? "0");
    if (!afterSeq.success) {
        return problem(
            400,
            "INVALID_REQUEST",
            `afterSeq must be a whole number from 0 to ${WORKFLOW_RUN_MAX_EVENTS}.`,
        );
    }

    const { id, runId } = await params;
    const auth = await authenticate();
    if ("response" in auth) return auth.response;

    try {
        const run = await loadOwnedRun(auth.supabase, auth.userId, id, runId);
        if (!run) return notFound();
        const events = await listWorkflowRunEvents(
            auth.supabase,
            auth.userId,
            runId,
            { afterSeq: afterSeq.data },
        );
        return respond(200, {
            // The stored status, which the database decided. Events are
            // cut at the run's own count, so that a poll never shows an event
            // that is newer than the status next to it.
            run,
            events: events.filter(({ seq }) => seq <= run.lastSeq),
        });
    } catch (error) {
        return failed("read", error);
    }
}

export async function cancelRunHandler(
    _request: Request,
    { params }: Params<{ id: string; runId: string }>,
) {
    const { id, runId } = await params;
    const auth = await authenticate();
    if ("response" in auth) return auth.response;

    try {
        const run = await loadOwnedRun(auth.supabase, auth.userId, id, runId);
        if (!run) return notFound();
        const status = await requestWorkflowRunCancel(auth.supabase, runId);
        // A running run stops when its executor next looks, so this is a
        // request that has been accepted and not yet carried out.
        return status === "running"
            ? respond(202, { runId, status, cancelRequested: true })
            : respond(200, { runId, status, cancelRequested: false });
    } catch (error) {
        return failed("cancel", error);
    }
}

export async function recoverRunHandler(
    _request: Request,
    { params }: Params<{ id: string; runId: string }>,
) {
    const { id, runId } = await params;
    const auth = await authenticate();
    if ("response" in auth) return auth.response;

    try {
        const run = await loadOwnedRun(auth.supabase, auth.userId, id, runId);
        if (!run) return notFound();
        // Only a run that was running can be recovered by this call. The
        // database decides whether it has been silent long enough: a fresh
        // run is left alone and stays running.
        const status: WorkflowRunStatus =
            run.status === "running"
                ? await markWorkflowRunInterrupted(auth.supabase, runId)
                : run.status;
        return respond(200, {
            runId,
            status,
            recovered: run.status === "running" && status === "failed",
        });
    } catch (error) {
        return failed("recover", error);
    }
}

/**
 * Asks a running run to pause at its next node boundary. Like a cancel, it is
 * a request that has been accepted and not yet carried out. A run that is not
 * running is left as it is, and so is one whose stop has been requested: the
 * database records no pause for it. Whether a request is on record is read
 * back, so 202 and pauseRequested: true are only ever sent for one that is.
 */
export async function pauseRunHandler(
    _request: Request,
    { params }: Params<{ id: string; runId: string }>,
) {
    const { id, runId } = await params;
    const auth = await authenticate();
    if ("response" in auth) return auth.response;

    try {
        const run = await loadOwnedRun(auth.supabase, auth.userId, id, runId);
        if (!run) return notFound();
        const status = await requestWorkflowRunPause(auth.supabase, runId);
        if (status !== "running") {
            return respond(200, { runId, status, pauseRequested: false });
        }
        const state = await getWorkflowRunControlState(
            auth.supabase,
            auth.userId,
            runId,
        );
        // Not recorded: a stop was already requested, or the run has moved on.
        const recorded =
            state !== null &&
            state.status === "running" &&
            state.cancelRequestedAt === null &&
            state.pauseRequestedAt !== null;
        return recorded
            ? respond(202, { runId, status, pauseRequested: true })
            : respond(200, {
                  runId,
                  status: state?.status ?? status,
                  pauseRequested: false,
              });
    } catch (error) {
        return failed("pause", error);
    }
}

/**
 * Records the decision on the approval a paused run waits at. It does not
 * continue the run, so a decision can be made and the run resumed later; the
 * same decision again is answered the same way.
 */
export async function decideApprovalHandler(
    request: Request,
    { params }: Params<{ id: string; runId: string }>,
) {
    let body: unknown;
    try {
        const text = await request.text();
        if (text.length > MAX_BODY_LENGTH) {
            return problem(413, "REQUEST_TOO_LARGE", "The request is too large.");
        }
        body = JSON.parse(text);
    } catch {
        return problem(
            400,
            "INVALID_REQUEST",
            "Provide a valid JSON request body.",
        );
    }
    const parsed = decisionBodySchema.safeParse(body);
    if (!parsed.success) {
        return problem(
            400,
            "INVALID_REQUEST",
            "The request must have nodeId and a decision of approved or rejected only.",
        );
    }

    const { id, runId } = await params;
    const auth = await authenticate();
    if ("response" in auth) return auth.response;

    try {
        const run = await loadOwnedRun(auth.supabase, auth.userId, id, runId);
        if (!run) return notFound();
        const decision = await decideWorkflowRunApproval(
            auth.supabase,
            runId,
            parsed.data.nodeId,
            parsed.data.decision,
        );
        return respond(200, { runId, nodeId: parsed.data.nodeId, decision });
    } catch (error) {
        if (
            error instanceof WorkflowRunRepositoryError &&
            error.kind === "invalid_event"
        ) {
            console.error("Workflow run decide failed (kind: invalid_event).");
            return problem(400, "INVALID_REQUEST", "The decision was refused.");
        }
        return failed("decide", error);
    }
}

function describeResume(result: ResumeWorkflowExecutionResult, runId: string) {
    switch (result.status) {
        case "resumed":
            return respond(202, { runId, status: "running", mode: result.mode });
        case "approval_pending":
            return respond(200, {
                runId,
                status: "paused",
                approvalPending: true,
            });
        case "cancelled":
            return respond(200, {
                runId,
                status: "cancelled",
                approvalPending: false,
            });
        case "being_executed":
            return problem(409, "RUN_BEING_EXECUTED", result.message);
        case "run_ended":
            return problem(409, "RUN_ENDED", result.message);
        case "budget_exhausted":
            return problem(409, "RUN_BUDGET_EXHAUSTED", result.message);
        case "limit_exceeded":
            return problem(409, "RUN_LIMIT_EXCEEDED", result.message);
        case "not_found":
            return notFound();
        case "unauthenticated":
            return unauthenticated();
        case "error":
            return internal();
    }
}

/**
 * Continues a paused run, or recovers one whose executor stopped, from its
 * stored history, in the background like a start. A run waiting for an
 * approval that has no decision is not run.
 */
export async function resumeRunHandler(
    _request: Request,
    { params }: Params<{ id: string; runId: string }>,
) {
    if (process.env[EXECUTION_ENABLED_VARIABLE] !== "true") {
        return problem(
            503,
            "EXECUTION_DISABLED",
            "Running workflows is not available yet.",
        );
    }
    const { id, runId } = await params;
    const auth = await authenticate();
    if ("response" in auth) return auth.response;

    try {
        const run = await loadOwnedRun(auth.supabase, auth.userId, id, runId);
        if (!run) return notFound();
        const result = await resumeWorkflowExecution(
            { runId },
            {
                supabase: auth.supabase,
                handlers: ({ supabase, userId }) =>
                    createAgentWorkflowHandlers({ supabase, userId }),
            },
        );
        if (result.status === "resumed") {
            // The promise never rejects. after() keeps the invocation alive
            // for it, within the route's maximum duration.
            after(() => result.completion);
        }
        return describeResume(result, runId);
    } catch (error) {
        return failed("resume", error);
    }
}
