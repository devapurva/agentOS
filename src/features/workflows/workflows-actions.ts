"use server";

import { refresh } from "next/cache";
import type {
    CreateWorkflowResult,
    DeleteWorkflowResult,
    SaveWorkflowResult,
} from "@/features/workflows/workflows-data";
import {
    WorkflowRepositoryError,
    createWorkflow,
    deleteWorkflow,
    updateWorkflow,
} from "@/features/workflows/workflows-repository";
import {
    UNSUPPORTED_TEXT_MESSAGE,
    createWorkflowSchema,
    saveWorkflowSchema,
    workflowIdSchema,
} from "@/features/workflows/workflows-schema";
import { createSupabaseServerClient } from "@/lib/supabase/server";

// Server Functions are reachable by direct POST, so every argument is treated
// as unknown and validated. The owner always comes from the session.

const SIGNED_OUT_MESSAGE =
    "Your session has expired. Sign in again to continue.";

const ACTIVE_RUNS_MESSAGE =
    "This workflow can't be deleted while a run is in progress or paused. Open the workflow, stop or finish the run, then delete it.";

function getFailureMessage(error: unknown, fallback: string) {
    return error instanceof WorkflowRepositoryError &&
        error.kind === "unauthenticated"
        ? SIGNED_OUT_MESSAGE
        : fallback;
}

/** Names unsupported characters, which the user can fix; else the fallback. */
function getInvalidInputMessage(
    issues: readonly { message: string }[],
    fallback: string,
) {
    return issues.some(({ message }) => message === UNSUPPORTED_TEXT_MESSAGE)
        ? UNSUPPORTED_TEXT_MESSAGE
        : fallback;
}

export async function createWorkflowAction(
    input: unknown,
): Promise<CreateWorkflowResult> {
    const parsed = createWorkflowSchema.safeParse(input);
    if (!parsed.success) {
        return {
            status: "error",
            message: getInvalidInputMessage(
                parsed.error.issues,
                "Enter a valid name and description.",
            ),
        };
    }

    try {
        const supabase = await createSupabaseServerClient();
        return {
            status: "created",
            id: await createWorkflow(supabase, parsed.data),
        };
    } catch (error) {
        return {
            status: "error",
            message: getFailureMessage(
                error,
                "The workflow could not be created. Please try again.",
            ),
        };
    }
}

export async function saveWorkflowAction(
    input: unknown,
): Promise<SaveWorkflowResult> {
    const parsed = saveWorkflowSchema.safeParse(input);
    if (!parsed.success) {
        return {
            status: "error",
            message: getInvalidInputMessage(
                parsed.error.issues,
                "This workflow contains invalid data and was not saved.",
            ),
        };
    }

    try {
        const outcome = await updateWorkflow(
            await createSupabaseServerClient(),
            parsed.data,
        );
        switch (outcome.status) {
            case "updated":
                return { status: "saved", revision: outcome.revision };
            case "conflict":
                return { status: "conflict" };
            case "not_found":
                return {
                    status: "error",
                    message: "This workflow is no longer available.",
                };
        }
    } catch (error) {
        return {
            status: "error",
            message: getFailureMessage(
                error,
                "The workflow could not be saved. Please try again.",
            ),
        };
    }
}

export async function deleteWorkflowAction(
    id: unknown,
): Promise<DeleteWorkflowResult> {
    const parsed = workflowIdSchema.safeParse(id);
    if (!parsed.success) {
        return {
            status: "error",
            message: "This workflow is no longer available.",
        };
    }

    try {
        // Already gone is the outcome the user asked for, so it is a success.
        await deleteWorkflow(await createSupabaseServerClient(), parsed.data);
    } catch (error) {
        if (
            error instanceof WorkflowRepositoryError &&
            error.kind === "has_active_runs"
        ) {
            return { status: "error", message: ACTIVE_RUNS_MESSAGE };
        }
        return {
            status: "error",
            message: getFailureMessage(
                error,
                "The workflow could not be deleted. Please try again.",
            ),
        };
    }

    refresh();
    return { status: "deleted" };
}
