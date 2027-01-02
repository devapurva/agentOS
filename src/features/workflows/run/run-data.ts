/**
 * Contracts and rules of the run debugger that both the store and the
 * components share. Free of server-only code: it runs in the browser, which
 * talks to the run API and never to the engine or the database. The engine's
 * types are imported as types only, so none of its code is bundled.
 */
import type { WorkflowEvent } from "@/features/workflows/engine/events";
import type {
    WorkflowRun,
    WorkflowRunStatus,
} from "@/features/workflows/workflows-runs-data";
import {
    UNSUPPORTED_TEXT_MESSAGE,
    isStorableText,
} from "@/features/workflows/workflows-schema";

/**
 * The engine's limit on a run input, in UTF-16 units. Repeated because the
 * engine is not imported here; a test keeps the two equal.
 */
export const RUN_INPUT_MAX_LENGTH = 16_000;

export type { WorkflowEvent, WorkflowRun, WorkflowRunStatus };

/** A run that has ended. A paused run has not: it can be resumed. */
export const isTerminalStatus = (status: WorkflowRunStatus) =>
    status !== "running" && status !== "paused";

/**
 * What a person can do with the run, and so what is shown. Every state is the
 * database's: the run's stored status and the pause and approval columns.
 * - running: an executor has it. pauseRequested: a pause is asked for and
 *   will be carried out at the next node boundary.
 * - paused: stopped on request. It continues when the user resumes it.
 * - awaiting_approval: paused with an approval that has no decision.
 * - approval_decided: paused with a decision that the run has yet to apply;
 *   resuming applies it.
 */
export type RunStage =
    | { kind: "running"; pauseRequested: boolean }
    | { kind: "paused" }
    | { kind: "awaiting_approval"; nodeId: string }
    | { kind: "approval_decided"; nodeId: string; decision: "approved" | "rejected" }
    | { kind: "ended" };

export function getRunStage(
    run: Pick<
        WorkflowRun,
        | "status"
        | "pauseReason"
        | "waitingNodeId"
        | "approvalDecision"
        | "pauseRequestedAt"
    >,
): RunStage {
    if (run.status === "running") {
        return { kind: "running", pauseRequested: run.pauseRequestedAt !== null };
    }
    if (run.status !== "paused") return { kind: "ended" };
    if (run.pauseReason === "approval" && run.waitingNodeId !== null) {
        return run.approvalDecision === null
            ? { kind: "awaiting_approval", nodeId: run.waitingNodeId }
            : {
                  kind: "approval_decided",
                  nodeId: run.waitingNodeId,
                  decision: run.approvalDecision,
              };
    }
    return { kind: "paused" };
}

/** The rules of the engine's checkRunInput, as a message for the user. */
export function validateRunInput(input: string): string | null {
    if (input.length > RUN_INPUT_MAX_LENGTH) {
        return `The input must be ${RUN_INPUT_MAX_LENGTH.toLocaleString("en-US")} characters or fewer.`;
    }
    if (!isStorableText(input)) return UNSUPPORTED_TEXT_MESSAGE;
    return null;
}

export type StartRequest = {
    expectedRevision: number;
    idempotencyKey: string;
    input: string;
};

export function buildStartRequest(
    input: string,
    revision: number,
    idempotencyKey: string,
): StartRequest {
    return { expectedRevision: revision, idempotencyKey, input };
}

/** What the API said when it refused or failed, without anything internal. */
export type RunProblem = {
    httpStatus: number;
    code: string;
    /** Messages of the issues that explain a refusal, if the API gave any. */
    issues: string[];
};

const problemMessages: Record<string, string> = {
    EXECUTION_DISABLED:
        "Running workflows isn't available yet. Your workflow is saved and unchanged.",
    UNAUTHENTICATED: "Your session has expired. Sign in again to continue.",
    AUTH_UNAVAILABLE:
        "Sign-in could not be checked right now. Please try again.",
    WORKFLOW_CHANGED:
        "This workflow has changed. Reload it to run the latest version.",
    ALREADY_RUNNING:
        "This workflow already has a run in progress. Wait for it to finish, or stop it first.",
    RATE_LIMITED:
        "You have started too many workflows recently. Wait a few minutes and try again.",
    TOO_MANY_APPROVALS:
        "This workflow has more human approval nodes than a single run supports. Remove some and save it.",
    RUN_BEING_EXECUTED:
        "The run is still being worked on. Try again in a moment.",
    RUN_ENDED: "The run has already ended.",
    RUN_BUDGET_EXHAUSTED:
        "The run has used all the pauses or recoveries it is allowed.",
    RUN_LIMIT_EXCEEDED: "The run has too much recorded data to do that.",
    APPROVAL_NOT_WAITING: "No approval is waiting at that step any more.",
    APPROVAL_ALREADY_DECIDED:
        "That approval was already decided differently, and a decision can't be changed.",
    TOO_MANY_RUNS:
        "You have too many workflows running. Wait for one to finish and try again.",
    WORKFLOW_NOT_FOUND: "This workflow is no longer available.",
    WORKFLOW_NOT_READY: "This workflow can't run yet.",
    INVALID_INPUT: "The run input can't be used.",
    REQUEST_TOO_LARGE: "The input is too large.",
    RUN_NOT_FOUND: "This run is no longer available.",
    INTERNAL_ERROR: "Something went wrong on the server. Please try again.",
};

/** A message for a problem, from the code and never from a server message. */
export function describeProblem(problem: RunProblem): string {
    const known = problemMessages[problem.code];
    if (known) return known;
    return problem.httpStatus >= 500
        ? problemMessages.INTERNAL_ERROR
        : "The request could not be completed.";
}

export const NETWORK_MESSAGE =
    "The server could not be reached. Check your connection.";

/** A run as the debugger holds it: the API's run, without the events. */
export type RunSummary = WorkflowRun;
