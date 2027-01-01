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

export const isTerminalStatus = (status: WorkflowRunStatus) =>
    status !== "running";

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
