/**
 * Starts a workflow run and executes it, storing every event the engine emits.
 *
 * startWorkflowExecution returns as soon as the run exists, with a completion
 * promise for the rest, so that a caller can answer with the run ID and let the
 * execution finish in the background. The promise never rejects.
 *
 * Nothing here retries, and nothing resumes. A run whose events could not all
 * be stored is left as it is: the database has no way to end it other than
 * mark_workflow_run_interrupted, which refuses until it has been silent for 15
 * minutes and which only the caller's recovery path may invoke.
 */
import "server-only";

import {
    checkRunInput,
    type ReadinessIssue,
} from "@/features/workflows/engine/readiness";
import { runWorkflow } from "@/features/workflows/engine/run-workflow";
import type { NodeFailure } from "@/features/workflows/engine/events";
import type { NodeHandlers } from "@/features/workflows/engine/types";
import { isUuid } from "@/features/executions/executions-data";
import {
    WorkflowRepositoryError,
    getAuthenticatedUserId,
    type WorkflowsSupabaseClient,
} from "@/features/workflows/workflows-repository";
import {
    CANCEL_POLL_INTERVAL_MS,
    watchRunCancellation,
} from "@/features/workflows/workflows-run-cancel-watch";
import { createStubHandlers } from "@/features/workflows/workflows-run-handlers";
import {
    preflightWorkflowRun,
    type AgentIssue,
} from "@/features/workflows/workflows-run-preflight";
import {
    type WorkflowRunErrorKind,
    type WorkflowRunStatus,
} from "@/features/workflows/workflows-runs-data";
import {
    WorkflowRunRepositoryError,
    appendWorkflowRunEvent,
    getWorkflowRunSnapshot,
    startWorkflowRun,
} from "@/features/workflows/workflows-runs-repository";

/**
 * How long an execution may take. It stays well under the 15 minutes of
 * silence after which mark_workflow_run_interrupted fails a run, because a
 * handler that is still working records nothing.
 */
export const WORKFLOW_RUN_TIMEOUT_MS = 5 * 60 * 1000;

export type StartWorkflowExecutionParams = {
    workflowId: string;
    /** The revision the caller has seen. The run starts only at this one. */
    expectedRevision: number;
    /** Untrusted. */
    input: unknown;
    /** Chosen by the caller for this attempt. A repeat returns the same run. */
    idempotencyKey: string;
};

export type WorkflowExecutionOptions = {
    supabase: WorkflowsSupabaseClient;
    /**
     * Aborting it stops the run as RUN_CANCELLED, whatever the reason. It is
     * not a user cancel.
     */
    signal?: AbortSignal;
    /** Replaced by real handlers in a later stage. */
    handlers?: NodeHandlers;
    timeoutMs?: number;
    cancelPollIntervalMs?: number;
    now?: () => Date;
};

/** How a run that this call executed ended. */
export type WorkflowRunCompletion =
    | { status: "succeeded"; runId: string }
    /** A node failed, or the run was stopped without a request from the user. */
    | { status: "failed"; runId: string; failure: NodeFailure }
    /** The user asked for the run to stop, and the database recorded it. */
    | { status: "cancelled"; runId: string; failure: NodeFailure }
    | { status: "timed_out"; runId: string; failure: NodeFailure }
    /**
     * Events could not be stored, so the run did not reach an end. It is left
     * running. lastConfirmedSeq is the last event the database acknowledged;
     * after an ambiguous failure the next one may also have been stored.
     */
    | {
          status: "persistence_failed";
          runId: string;
          stage: "snapshot" | "append" | "engine";
          cause: WorkflowRunErrorKind | "engine_rejected" | "unexpected";
          lastConfirmedSeq: number;
          message: string;
      };

export type StartWorkflowExecutionResult =
    | {
          status: "started";
          runId: string;
          /** Never rejects. */
          completion: Promise<WorkflowRunCompletion>;
      }
    /** The key belongs to a run that already exists. Nothing was executed. */
    | { status: "existing"; runId: string; runStatus: WorkflowRunStatus }
    | { status: "not_ready"; issues: (ReadinessIssue | AgentIssue)[] }
    | { status: "invalid_input"; issues: ReadinessIssue[] }
    | { status: "already_running"; message: string }
    | {
          status: "conflict" | "not_found" | "unauthenticated" | "error";
          message: string;
      };

const messages = {
    conflict: "This workflow has changed. Reload it and try again.",
    not_found: "This workflow is no longer available.",
    unauthenticated: "Your session has expired. Sign in again to continue.",
    error: "The workflow could not be started. Please try again.",
    already_running: "This workflow is already running.",
};

const failure = (
    status: "conflict" | "not_found" | "unauthenticated" | "error",
): StartWorkflowExecutionResult => ({ status, message: messages[status] });

const persistenceFailure = (
    runId: string,
    stage: "snapshot" | "append" | "engine",
    cause: WorkflowRunErrorKind | "engine_rejected" | "unexpected",
    lastConfirmedSeq: number,
): WorkflowRunCompletion => {
    // Kinds only: never definitions, input, output or database messages.
    console.error(
        `Workflow run execution failed (stage: ${stage}, cause: ${cause}).`,
    );
    return {
        status: "persistence_failed",
        runId,
        stage,
        cause,
        lastConfirmedSeq,
        message:
            "The run could not be recorded completely and was left unfinished.",
    };
};

const errorKind = (error: unknown): WorkflowRunErrorKind | "unexpected" =>
    error instanceof WorkflowRunRepositoryError ? error.kind : "unexpected";

/**
 * Executes a run that this caller has just created, from the snapshot the
 * database stored with it. Resolves with how it ended; never throws.
 */
async function executeCreatedRun(
    runId: string,
    userId: string,
    {
        supabase,
        signal: callerSignal,
        handlers = createStubHandlers(),
        timeoutMs = WORKFLOW_RUN_TIMEOUT_MS,
        cancelPollIntervalMs = CANCEL_POLL_INTERVAL_MS,
        now = () => new Date(),
    }: WorkflowExecutionOptions,
): Promise<WorkflowRunCompletion> {
    let lastSeq = 0;
    let lastStatus = "running" as WorkflowRunStatus;
    let appendFailure: WorkflowRunErrorKind | "unexpected" | undefined;

    let snapshot;
    try {
        snapshot = await getWorkflowRunSnapshot(supabase, userId, runId);
    } catch (error) {
        return persistenceFailure(runId, "snapshot", errorKind(error), 0);
    }
    if (!snapshot) return persistenceFailure(runId, "snapshot", "not_found", 0);
    // Nothing may have happened to a run that was only just created.
    if (snapshot.status !== "running") {
        return persistenceFailure(runId, "snapshot", "run_ended", 0);
    }
    if (snapshot.lastSeq !== 0) {
        return persistenceFailure(runId, "snapshot", "out_of_sequence", 0);
    }

    const cancelController = new AbortController();
    const timeoutController = new AbortController();
    // The engine reads a reason named TimeoutError as RUN_TIMEOUT, so the
    // caller's own reason is never passed on: only this executor's timer may
    // produce one.
    const callerController = new AbortController();
    const forwardCallerAbort = () =>
        callerController.abort(
            new DOMException("The run was cancelled.", "AbortError"),
        );
    if (callerSignal?.aborted) forwardCallerAbort();
    else callerSignal?.addEventListener("abort", forwardCallerAbort);
    const watch = watchRunCancellation({
        supabase,
        userId,
        runId,
        controller: cancelController,
        intervalMs: cancelPollIntervalMs,
    });
    // Not AbortSignal.timeout(), whose timer fake timers cannot control.
    const timer = setTimeout(
        () =>
            timeoutController.abort(
                new DOMException("The run took too long.", "TimeoutError"),
            ),
        timeoutMs,
    );

    try {
        const result = await runWorkflow({
            runId,
            // What the database stored, never what the caller sent.
            definition: snapshot.definition,
            input: snapshot.input,
            handlers,
            signal: AbortSignal.any([
                callerController.signal,
                cancelController.signal,
                timeoutController.signal,
            ]),
            now,
            // Awaited by the engine, so events are stored one at a time, in
            // order, and a failure stops the run before it goes on.
            onEvent: async (event) => {
                try {
                    lastStatus = await appendWorkflowRunEvent(
                        supabase,
                        runId,
                        event,
                    );
                    lastSeq = event.seq;
                } catch (error) {
                    appendFailure = errorKind(error);
                    throw error;
                }
            },
        });

        if (result.status === "rejected") {
            // Validation should have prevented this. No event was stored, and
            // none is invented: the run stays until it is recovered.
            return persistenceFailure(runId, "engine", "engine_rejected", 0);
        }
        // The database's word on how the run ended, not the engine's.
        if (result.status === "succeeded" && lastStatus === "succeeded") {
            return { status: "succeeded", runId };
        }
        if (result.status === "failed") {
            if (lastStatus === "cancelled") {
                return { status: "cancelled", runId, failure: result.failure };
            }
            if (lastStatus === "failed") {
                return {
                    status:
                        result.failure.error.code === "RUN_TIMEOUT"
                            ? "timed_out"
                            : "failed",
                    runId,
                    failure: result.failure,
                };
            }
        }
        return persistenceFailure(runId, "append", "unexpected", lastSeq);
    } catch (error) {
        return appendFailure
            ? persistenceFailure(runId, "append", appendFailure, lastSeq)
            : persistenceFailure(
                  runId,
                  "engine",
                  errorKind(error),
                  lastSeq,
              );
    } finally {
        watch.dispose();
        clearTimeout(timer);
        callerSignal?.removeEventListener("abort", forwardCallerAbort);
    }
}

/**
 * Checks the request, creates the run and starts executing it. Only the call
 * that creates the run executes it: a repeated key returns the existing run.
 *
 * The workflow is checked before anything is created, so that a workflow or
 * agent that cannot run leaves no run behind. When the check says the workflow
 * changed or is gone, the start is still attempted, because the database
 * answers a known key with its original run before looking at the workflow,
 * and refuses any new key for such a workflow without creating anything.
 */
export async function startWorkflowExecution(
    params: StartWorkflowExecutionParams,
    options: WorkflowExecutionOptions,
): Promise<StartWorkflowExecutionResult> {
    const { workflowId, expectedRevision, input, idempotencyKey } = params;
    const { supabase } = options;

    // Nothing is read or written for a request that cannot be run.
    const inputIssue = checkRunInput(input);
    if (inputIssue) return { status: "invalid_input", issues: [inputIssue] };
    if (!isUuid(workflowId)) return failure("not_found");
    if (
        !isUuid(idempotencyKey) ||
        !Number.isSafeInteger(expectedRevision) ||
        expectedRevision < 1
    ) {
        return failure("error");
    }
    if (options.signal?.aborted) return failure("error");

    try {
        // The one authentication of this execution.
        const userId = await getAuthenticatedUserId(supabase);

        const preflight = await preflightWorkflowRun(
            supabase,
            workflowId,
            expectedRevision,
        );
        switch (preflight.status) {
            case "ready":
            case "conflict":
            case "not_found":
                break;
            case "not_ready":
                return preflight;
            default:
                return failure(preflight.status);
        }

        const started = await startWorkflowRun(supabase, {
            workflowId,
            expectedRevision,
            input: input as string,
            idempotencyKey,
        });
        if (!started.created) {
            return {
                status: "existing",
                runId: started.runId,
                runStatus: started.status,
            };
        }

        // A new key can only create a run for the workflow and revision that
        // were just checked: otherwise the database refuses.
        return {
            status: "started",
            runId: started.runId,
            completion: executeCreatedRun(started.runId, userId, options),
        };
    } catch (error) {
        if (error instanceof WorkflowRepositoryError) {
            return failure(
                error.kind === "unauthenticated" ? "unauthenticated" : "error",
            );
        }
        if (error instanceof WorkflowRunRepositoryError) {
            switch (error.kind) {
                case "unauthenticated":
                    return failure("unauthenticated");
                case "not_found":
                    return failure("not_found");
                case "stale_revision":
                    return failure("conflict");
                case "already_running":
                    return {
                        status: "already_running",
                        message: messages.already_running,
                    };
            }
        } else {
            console.error("Workflow run start failed (code: unexpected).");
        }
        return failure("error");
    }
}
