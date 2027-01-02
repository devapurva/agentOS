/**
 * Starts, continues and recovers workflow runs, storing every event the engine
 * emits.
 *
 * Executing a run always begins with a claim: the database hands out a lease,
 * and every event is written with it. An executor whose lease has been taken
 * over gets stale_lease from the database, stops and writes nothing more.
 * startWorkflowExecution returns as soon as the run exists and
 * resumeWorkflowExecution as soon as the claim is answered, each with a
 * completion promise for the rest, so that a caller can answer with the run ID
 * and let the execution finish in the background. The promise never rejects.
 *
 * A run stops in one of three ways besides ending: it is paused at a node
 * boundary because the user asked, it waits for an approval, or its events
 * could not be stored. The first two are continued by resumeWorkflowExecution;
 * the third is left running and is recovered the same way once its lease has
 * expired, or failed by mark_workflow_run_interrupted once it has been silent
 * for 15 minutes. Nothing here retries an append.
 */
import "server-only";

import {
    checkRunInput,
    type ReadinessIssue,
} from "@/features/workflows/engine/readiness";
import {
    resumeWorkflow,
    runWorkflow,
} from "@/features/workflows/engine/run-workflow";
import type {
    NodeFailure,
    PauseReason,
    WorkflowEvent,
} from "@/features/workflows/engine/events";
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
    type CancellationWatch,
} from "@/features/workflows/workflows-run-cancel-watch";
import { createStubHandlers } from "@/features/workflows/workflows-run-handlers";
import {
    preflightWorkflowRun,
    type AgentIssue,
} from "@/features/workflows/workflows-run-preflight";
import {
    type WorkflowRunClaimMode,
    type WorkflowRunErrorKind,
    type WorkflowRunLease,
    type WorkflowRunStatus,
} from "@/features/workflows/workflows-runs-data";
import {
    WorkflowRunRepositoryError,
    appendWorkflowRunEvent,
    claimWorkflowRunExecution,
    getWorkflowRunControlState,
    getWorkflowRunSnapshot,
    listWorkflowRunEvents,
    renewWorkflowRunLease,
    startWorkflowRun,
} from "@/features/workflows/workflows-runs-repository";

/**
 * The function limit of the hosting platform, in milliseconds. It must match
 * `maxDuration` in src/app/api/workflows/[id]/runs/route.ts (a test checks).
 */
export const WORKFLOW_RUN_FUNCTION_LIMIT_MS = 300 * 1000;
/**
 * How long an execution may take by default: 240 seconds, which leaves 60 of
 * the 300 for the request that starts the run, writing the terminal state
 * and cleanup. Far below the 15 minutes of silence after which
 * mark_workflow_run_interrupted fails a run.
 */
export const WORKFLOW_RUN_TIMEOUT_MS = 240 * 1000;
/**
 * The longest a caller may ask for: 270 seconds, which still leaves 30 of the
 * function's 300 to record the outcome before the platform stops it.
 */
export const WORKFLOW_RUN_MAX_TIMEOUT_MS = 270 * 1000;
/** The cancellation check may not be slower than a run may be long. */
export const WORKFLOW_RUN_MAX_POLL_INTERVAL_MS = 60 * 1000;

/**
 * How often an executor that holds a lease renews it while it works. The
 * database's lease is six minutes and every stored event renews it as well, so
 * this only matters for a node that stays silent for a long time. It also is
 * how an executor that has been replaced finds out while it is waiting.
 */
export const WORKFLOW_RUN_LEASE_RENEW_INTERVAL_MS = 60 * 1000;

/** A usable duration: a finite whole number of milliseconds in (0, max]. */
function isDuration(value: unknown, max: number): value is number {
    return (
        typeof value === "number" &&
        Number.isSafeInteger(value) &&
        value > 0 &&
        value <= max
    );
}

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
    /**
     * Handlers, or a function that makes them once the user is authenticated,
     * which is how handlers that act for the user get the ID the execution
     * authenticated instead of one the caller supplies. Defaults to the
     * simulated handlers: real agents are opted into with
     * createAgentWorkflowHandlers.
     */
    handlers?:
        | NodeHandlers
        | ((context: {
              supabase: WorkflowsSupabaseClient;
              userId: string;
          }) => NodeHandlers);
    /**
     * A whole number of milliseconds, at most WORKFLOW_RUN_MAX_TIMEOUT_MS.
     * Anything else makes startWorkflowExecution refuse before a run exists.
     */
    timeoutMs?: number;
    /** A whole number of milliseconds, at most one minute. */
    cancelPollIntervalMs?: number;
    /** A whole number of milliseconds, at most one minute. */
    leaseRenewIntervalMs?: number;
    now?: () => Date;
};

/** How an execution of a run ended. */
export type WorkflowRunCompletion =
    | { status: "succeeded"; runId: string }
    /** A node failed, or the run was stopped without a request from the user. */
    | { status: "failed"; runId: string; failure: NodeFailure }
    /** The user asked for the run to stop, and the database recorded it. */
    | { status: "cancelled"; runId: string; failure: NodeFailure }
    | { status: "timed_out"; runId: string; failure: NodeFailure }
    /**
     * The run stopped at a node boundary or at an approval, and the database
     * recorded the pause. It is continued by resumeWorkflowExecution: at once
     * for a manual pause, after a decision for an approval.
     */
    | {
          status: "paused";
          runId: string;
          reason: PauseReason;
          nodeId: string;
      }
    /**
     * Another executor took the run over, or it ended while this one worked.
     * Nothing more was written, and the run is not this executor's to finish.
     */
    | { status: "lease_lost"; runId: string; lastConfirmedSeq: number }
    /**
     * Events could not be stored, so the run did not reach an end. It is left
     * running. lastConfirmedSeq is the last event the database acknowledged;
     * after an ambiguous failure the next one may also have been stored.
     */
    | {
          status: "persistence_failed";
          runId: string;
          stage: "claim" | "snapshot" | "history" | "append" | "engine";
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
    /** The user already has the most runs the database allows at once. */
    | { status: "too_many_runs"; message: string }
    /** The workflow has more approval nodes than one run has room for. */
    | { status: "too_many_approvals"; message: string }
    /** The user has created the most runs allowed in the recent window. */
    | { status: "rate_limited"; message: string }
    | {
          status: "conflict" | "not_found" | "unauthenticated" | "error";
          message: string;
      };

const messages = {
    rate_limited:
        "You have started too many workflows recently. Wait a few minutes and try again.",
    conflict: "This workflow has changed. Reload it and try again.",
    not_found: "This workflow is no longer available.",
    unauthenticated: "Your session has expired. Sign in again to continue.",
    error: "The workflow could not be started. Please try again.",
    already_running: "This workflow is already running.",
    too_many_runs:
        "You have too many workflows running. Wait for one to finish and try again.",
    too_many_approvals:
        "This workflow has more human approval nodes than a single run supports.",
};

const failure = (
    status: "conflict" | "not_found" | "unauthenticated" | "error",
): StartWorkflowExecutionResult => ({ status, message: messages[status] });

const persistenceFailure = (
    runId: string,
    stage: "claim" | "snapshot" | "history" | "append" | "engine",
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
 * Asks for the lease on a run. An answer that did not arrive is asked again
 * once with the same key, which the database answers with the lease it may
 * already have granted; a new attempt always gets a new key.
 */
async function claimRun(supabase: WorkflowsSupabaseClient, runId: string) {
    const claimKey = crypto.randomUUID();
    try {
        return await claimWorkflowRunExecution(supabase, runId, claimKey);
    } catch (error) {
        if (errorKind(error) !== "query_failed") throw error;
        return claimWorkflowRunExecution(supabase, runId, claimKey);
    }
}

/**
 * Executes a run this caller holds the lease on: from its snapshot for a run
 * that has not begun, and from its stored history for one that is paused or
 * is being recovered. Resolves with how the execution ended; never throws.
 */
async function executeClaimedRun(
    runId: string,
    userId: string,
    claim: { mode: WorkflowRunClaimMode; lease: WorkflowRunLease; lastSeq: number },
    {
        supabase,
        signal: callerSignal,
        handlers = createStubHandlers(),
        timeoutMs = WORKFLOW_RUN_TIMEOUT_MS,
        cancelPollIntervalMs = CANCEL_POLL_INTERVAL_MS,
        leaseRenewIntervalMs = WORKFLOW_RUN_LEASE_RENEW_INTERVAL_MS,
        now = () => new Date(),
    }: WorkflowExecutionOptions,
): Promise<WorkflowRunCompletion> {
    const { lease, mode } = claim;
    let lastSeq = claim.lastSeq;
    let lastStatus = "running" as WorkflowRunStatus;
    let appendFailure: WorkflowRunErrorKind | "unexpected" | undefined;
    // Set once the database has said the lease is not ours, or the run is over.
    // From then on nothing is written, whatever the engine still emits.
    let leaseLost = false;

    let snapshot;
    try {
        snapshot = await getWorkflowRunSnapshot(supabase, userId, runId);
    } catch (error) {
        return persistenceFailure(runId, "snapshot", errorKind(error), lastSeq);
    }
    if (!snapshot) return persistenceFailure(runId, "snapshot", "not_found", lastSeq);
    // The claim has just made the run running, and nobody else may write.
    if (snapshot.status !== "running") {
        return persistenceFailure(runId, "snapshot", "run_ended", lastSeq);
    }
    if (snapshot.lastSeq !== lastSeq) {
        return persistenceFailure(runId, "snapshot", "out_of_sequence", lastSeq);
    }
    if ((mode === "start") !== (lastSeq === 0)) {
        return persistenceFailure(runId, "snapshot", "out_of_sequence", lastSeq);
    }

    // The engine rebuilds the run from this, so it must be all of it.
    let history: Awaited<ReturnType<typeof listWorkflowRunEvents>> = [];
    if (mode !== "start") {
        try {
            history = await listWorkflowRunEvents(supabase, userId, runId);
        } catch (error) {
            return persistenceFailure(runId, "history", errorKind(error), lastSeq);
        }
        if (
            history.length !== lastSeq ||
            history.some((event, index) => event.seq !== index + 1)
        ) {
            return persistenceFailure(runId, "history", "out_of_sequence", lastSeq);
        }
    }

    // Everything below that holds a resource is released in the finally
    // block, including when a later step of the setup throws.
    let watch: CancellationWatch | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let renewTimer: ReturnType<typeof setTimeout> | undefined;
    let forwardCallerAbort: (() => void) | undefined;
    let finished = false;
    const cancelController = new AbortController();
    const timeoutController = new AbortController();
    const leaseController = new AbortController();
    // The engine reads a reason named TimeoutError as RUN_TIMEOUT, so the
    // caller's own reason is never passed on: only this executor's timer may
    // produce one.
    const callerController = new AbortController();

    const loseLease = () => {
        if (leaseLost) return;
        leaseLost = true;
        // Stops work that is under way. What the engine then reports is never
        // written, because nothing is after this point.
        leaseController.abort(
            new DOMException("The run is no longer held.", "AbortError"),
        );
    };
    const scheduleRenewal = () => {
        renewTimer = setTimeout(() => void renew(), leaseRenewIntervalMs);
    };
    const renew = async () => {
        renewTimer = undefined;
        if (finished || leaseLost) return;
        try {
            await renewWorkflowRunLease(supabase, runId, lease);
        } catch (error) {
            const kind = errorKind(error);
            if (
                kind === "stale_lease" ||
                kind === "run_ended" ||
                kind === "not_found"
            ) {
                loseLease();
                return;
            }
            // Transient: the next interval tries again, well within the lease.
        }
        if (!finished && !leaseLost) scheduleRenewal();
    };

    try {
        // The first abort decides: the caller's, the user's cancel request, the
        // timer's or a lost lease, whichever fires first. A caller that has
        // already aborted is forwarded before anything else is started.
        forwardCallerAbort = () =>
            callerController.abort(
                new DOMException("The run was cancelled.", "AbortError"),
            );
        if (callerSignal?.aborted) forwardCallerAbort();
        else callerSignal?.addEventListener("abort", forwardCallerAbort);
        const resolvedHandlers =
            typeof handlers === "function"
                ? handlers({ supabase, userId })
                : handlers;
        watch = watchRunCancellation({
            supabase,
            userId,
            runId,
            controller: cancelController,
            intervalMs: cancelPollIntervalMs,
        });
        // Not AbortSignal.timeout(), whose timer fake timers cannot control.
        timer = setTimeout(
            () =>
                timeoutController.abort(
                    new DOMException("The run took too long.", "TimeoutError"),
                ),
            timeoutMs,
        );
        scheduleRenewal();

        const common = {
            runId,
            // What the database stored, never what the caller sent.
            definition: snapshot.definition,
            handlers: resolvedHandlers,
            signal: AbortSignal.any([
                callerController.signal,
                cancelController.signal,
                timeoutController.signal,
                leaseController.signal,
            ]),
            now,
            allowApprovals: true,
            // Asked at a node boundary only. A check that cannot be answered
            // lets the run go on: the request stays, and is seen at the next.
            shouldPause: async () => {
                try {
                    const state = await getWorkflowRunControlState(
                        supabase,
                        userId,
                        runId,
                    );
                    return state?.pauseRequestedAt != null;
                } catch {
                    return false;
                }
            },
            // Awaited by the engine, so events are stored one at a time, in
            // order, and a failure stops the run before it goes on.
            onEvent: async (event: WorkflowEvent) => {
                if (leaseLost) {
                    throw new WorkflowRunRepositoryError(
                        "stale_lease",
                        "The run is no longer held by this executor.",
                    );
                }
                try {
                    lastStatus = await appendWorkflowRunEvent(
                        supabase,
                        runId,
                        event,
                        lease,
                    );
                    lastSeq = event.seq;
                } catch (error) {
                    appendFailure = errorKind(error);
                    if (appendFailure === "stale_lease") loseLease();
                    throw error;
                }
            },
        };
        const result =
            mode === "start"
                ? await runWorkflow({ ...common, input: snapshot.input })
                : await resumeWorkflow({ ...common, events: history });

        if (result.status === "rejected" || result.status === "not_resumable") {
            // Validation should have prevented this. No event was stored, and
            // none is invented: the run stays until its lease expires.
            return persistenceFailure(runId, "engine", "engine_rejected", lastSeq);
        }
        if (result.status === "paused") {
            return lastStatus === "paused"
                ? {
                      status: "paused",
                      runId,
                      reason: result.reason,
                      nodeId: result.nodeId,
                  }
                : persistenceFailure(runId, "append", "unexpected", lastSeq);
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
        if (leaseLost) {
            console.error("Workflow run execution stopped (lease lost).");
            return { status: "lease_lost", runId, lastConfirmedSeq: lastSeq };
        }
        return appendFailure
            ? persistenceFailure(runId, "append", appendFailure, lastSeq)
            : persistenceFailure(
                  runId,
                  "engine",
                  errorKind(error),
                  lastSeq,
              );
    } finally {
        finished = true;
        watch?.dispose();
        clearTimeout(timer);
        clearTimeout(renewTimer);
        if (forwardCallerAbort) {
            callerSignal?.removeEventListener("abort", forwardCallerAbort);
        }
    }
}

/**
 * Claims a run this caller has just created and executes it. The claim is
 * part of the completion, so a run whose claim fails is left as created, which
 * resumeWorkflowExecution claims again.
 */
async function claimAndExecuteCreatedRun(
    runId: string,
    userId: string,
    options: WorkflowExecutionOptions,
): Promise<WorkflowRunCompletion> {
    let claim;
    try {
        claim = await claimRun(options.supabase, runId);
    } catch (error) {
        return persistenceFailure(runId, "claim", errorKind(error), 0);
    }
    // A run nobody has touched can only be claimed to start it.
    if (claim.outcome !== "claimed" || claim.mode !== "start") {
        return persistenceFailure(runId, "claim", "out_of_sequence", 0);
    }
    return executeClaimedRun(runId, userId, claim, options);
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
    // Checked before anything is created: a run that could never be given a
    // sensible deadline must not exist.
    if (
        (options.timeoutMs !== undefined &&
            !isDuration(options.timeoutMs, WORKFLOW_RUN_MAX_TIMEOUT_MS)) ||
        (options.cancelPollIntervalMs !== undefined &&
            !isDuration(
                options.cancelPollIntervalMs,
                WORKFLOW_RUN_MAX_POLL_INTERVAL_MS,
            )) ||
        (options.leaseRenewIntervalMs !== undefined &&
            !isDuration(
                options.leaseRenewIntervalMs,
                WORKFLOW_RUN_MAX_POLL_INTERVAL_MS,
            ))
    ) {
        return failure("error");
    }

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
            completion: claimAndExecuteCreatedRun(
                started.runId,
                userId,
                options,
            ),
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
                case "too_many_runs":
                    return {
                        status: "too_many_runs",
                        message: messages.too_many_runs,
                    };
                case "rate_limited":
                    return {
                        status: "rate_limited",
                        message: messages.rate_limited,
                    };
                case "limit_exceeded":
                    return {
                        status: "too_many_approvals",
                        message: messages.too_many_approvals,
                    };
            }
        } else {
            console.error("Workflow run start failed (code: unexpected).");
        }
        return failure("error");
    }
}

export type ResumeWorkflowExecutionResult =
    | {
          status: "resumed";
          runId: string;
          /** What the claim decided: a pause is continued, a lost run recovered. */
          mode: WorkflowRunClaimMode;
          /** Never rejects. */
          completion: Promise<WorkflowRunCompletion>;
      }
    /** An approval has no decision, so nothing ran. */
    | { status: "approval_pending"; runId: string }
    /** The user had asked for the run to stop, and it is now cancelled. */
    | { status: "cancelled"; runId: string }
    /** Another executor holds a live lease on the run. */
    | { status: "being_executed"; message: string }
    | { status: "run_ended"; message: string }
    /** The run used up its pauses or recoveries. */
    | { status: "budget_exhausted"; message: string }
    | { status: "limit_exceeded"; message: string }
    | {
          status: "not_found" | "unauthenticated" | "error";
          message: string;
      };

const resumeMessages = {
    being_executed: "This run is still being executed.",
    run_ended: "This run has already ended.",
    budget_exhausted: "This run has used all its pauses or recoveries.",
    limit_exceeded: "This run has too much event data to continue.",
    not_found: "This run is no longer available.",
    unauthenticated: messages.unauthenticated,
    error: "The run could not be continued. Please try again.",
};

/**
 * Takes the right to execute an existing run and carries it on: a paused run
 * is continued, and one whose executor stopped is recovered, from its stored
 * history. A run with an approval that has no decision is not run, and one the
 * user asked to cancel while nobody was running it is cancelled instead; both
 * answer without a completion. Only a "resumed" result has anything executing.
 */
export async function resumeWorkflowExecution(
    params: { runId: string },
    options: WorkflowExecutionOptions,
): Promise<ResumeWorkflowExecutionResult> {
    const { runId } = params;
    const { supabase } = options;
    if (!isUuid(runId)) return { status: "not_found", message: resumeMessages.not_found };
    if (options.signal?.aborted) {
        return { status: "error", message: resumeMessages.error };
    }
    if (
        (options.timeoutMs !== undefined &&
            !isDuration(options.timeoutMs, WORKFLOW_RUN_MAX_TIMEOUT_MS)) ||
        (options.cancelPollIntervalMs !== undefined &&
            !isDuration(
                options.cancelPollIntervalMs,
                WORKFLOW_RUN_MAX_POLL_INTERVAL_MS,
            )) ||
        (options.leaseRenewIntervalMs !== undefined &&
            !isDuration(
                options.leaseRenewIntervalMs,
                WORKFLOW_RUN_MAX_POLL_INTERVAL_MS,
            ))
    ) {
        return { status: "error", message: resumeMessages.error };
    }

    try {
        const userId = await getAuthenticatedUserId(supabase);
        const claim = await claimRun(supabase, runId);
        switch (claim.outcome) {
            case "approval_pending":
                return { status: "approval_pending", runId };
            case "cancelled":
                return { status: "cancelled", runId };
            case "claimed":
                return {
                    status: "resumed",
                    runId,
                    mode: claim.mode,
                    completion: executeClaimedRun(runId, userId, claim, options),
                };
        }
    } catch (error) {
        if (error instanceof WorkflowRepositoryError) {
            const status =
                error.kind === "unauthenticated" ? "unauthenticated" : "error";
            return { status, message: resumeMessages[status] };
        }
        if (error instanceof WorkflowRunRepositoryError) {
            switch (error.kind) {
                case "unauthenticated":
                case "not_found":
                    return { status: error.kind, message: resumeMessages[error.kind] };
                case "lease_held":
                    return {
                        status: "being_executed",
                        message: resumeMessages.being_executed,
                    };
                case "run_ended":
                    return { status: "run_ended", message: resumeMessages.run_ended };
                case "budget_exhausted":
                    return {
                        status: "budget_exhausted",
                        message: resumeMessages.budget_exhausted,
                    };
                case "limit_exceeded":
                    return {
                        status: "limit_exceeded",
                        message: resumeMessages.limit_exceeded,
                    };
            }
        } else {
            console.error("Workflow run resume failed (code: unexpected).");
        }
        return { status: "error", message: resumeMessages.error };
    }
}
