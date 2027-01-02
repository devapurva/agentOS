import "server-only";

import { isUuid } from "@/features/executions/executions-data";
import {
    createEmptyDefinition,
    type Workflow,
    type WorkflowSummary,
} from "@/features/workflows/workflows-data";
import {
    workflowDefinitionSchema,
    type CreateWorkflowInput,
    type SaveWorkflowInput,
} from "@/features/workflows/workflows-schema";
import type { createSupabaseServerClient } from "@/lib/supabase/server";

/** The cookie-bound, RLS-scoped client created per request on the server. */
export type WorkflowsSupabaseClient = Awaited<
    ReturnType<typeof createSupabaseServerClient>
>;

const WORKFLOW_SUMMARY_COLUMNS = "id,name,description,updated_at";
const WORKFLOW_COLUMNS =
    "id,name,description,definition,revision,updated_at";

type WorkflowSummaryRow = {
    id: string;
    name: string;
    description: string;
    updated_at: string;
};

type WorkflowRow = WorkflowSummaryRow & {
    definition: unknown;
    revision: number;
};

export type WorkflowErrorKind =
    | "unauthenticated"
    | "invalid_definition"
    /** delete: the workflow has a run that is running or paused. */
    | "has_active_runs"
    | "query_failed";

export class WorkflowRepositoryError extends Error {
    constructor(
        readonly kind: WorkflowErrorKind,
        message: string,
    ) {
        super(message);
        this.name = "WorkflowRepositoryError";
    }
}

export type UpdateWorkflowOutcome =
    | { status: "updated"; revision: number }
    | { status: "conflict" }
    | { status: "not_found" };

function logQueryFailure(operation: string, error: unknown) {
    // Log only a short, non-sensitive identifier; never names or definitions.
    const code =
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        typeof error.code === "string"
            ? error.code
            : "unknown";
    console.error(`Workflow ${operation} failed (code: ${code}).`);
}

/** The server-validated session user. Throws WorkflowRepositoryError. */
export async function getAuthenticatedUserId(
    supabase: WorkflowsSupabaseClient,
) {
    let result;
    try {
        result = await supabase.auth.getUser();
    } catch {
        throw new WorkflowRepositoryError(
            "query_failed",
            "Authentication is temporarily unavailable.",
        );
    }

    if (result.error) {
        const status = result.error.status;
        throw new WorkflowRepositoryError(
            status === 400 || status === 401 || status === 403
                ? "unauthenticated"
                : "query_failed",
            "Your session could not be verified.",
        );
    }
    if (!result.data.user) {
        throw new WorkflowRepositoryError(
            "unauthenticated",
            "You must be signed in to manage workflows.",
        );
    }

    return result.data.user.id;
}

/**
 * Resolves the owner from the server-validated session, runs one operation
 * and turns every unexpected failure into a safe WorkflowRepositoryError.
 * Operations filter by this user ID in addition to RLS.
 */
async function withOwner<T>(
    supabase: WorkflowsSupabaseClient,
    operation: string,
    run: (userId: string) => Promise<T>,
): Promise<T> {
    try {
        return await run(await getAuthenticatedUserId(supabase));
    } catch (error) {
        if (error instanceof WorkflowRepositoryError) throw error;
        logQueryFailure(operation, error);
        throw new WorkflowRepositoryError(
            "query_failed",
            `The workflow ${operation} could not be completed.`,
        );
    }
}

function mapSummaryRow(row: WorkflowSummaryRow): WorkflowSummary {
    return {
        id: row.id,
        name: row.name,
        description: row.description,
        updatedAt: row.updated_at,
    };
}

function mapWorkflowRow(row: WorkflowRow): Workflow {
    const definition = workflowDefinitionSchema.safeParse(row.definition);
    if (!definition.success) {
        console.error("Workflow load failed (code: invalid_definition).");
        throw new WorkflowRepositoryError(
            "invalid_definition",
            "The saved workflow definition is not valid.",
        );
    }

    return {
        ...mapSummaryRow(row),
        definition: definition.data,
        revision: row.revision,
    };
}

/** Lists the signed-in user's workflows, most recently updated first. */
export async function listWorkflows(
    supabase: WorkflowsSupabaseClient,
): Promise<WorkflowSummary[]> {
    return withOwner(supabase, "list", async (userId) => {
        const { data, error } = await supabase
            .from("workflows")
            .select(WORKFLOW_SUMMARY_COLUMNS)
            .eq("user_id", userId)
            .order("updated_at", { ascending: false })
            .order("id", { ascending: false })
            .overrideTypes<WorkflowSummaryRow[], { merge: false }>();

        if (error) throw error;
        return data.map(mapSummaryRow);
    });
}

/**
 * Loads one workflow. Returns null for malformed IDs and for workflows that
 * do not exist or belong to someone else, so callers cannot tell them apart.
 */
export async function getWorkflow(
    supabase: WorkflowsSupabaseClient,
    id: string,
): Promise<Workflow | null> {
    if (!isUuid(id)) return null;

    return withOwner(supabase, "load", async (userId) => {
        const { data, error } = await supabase
            .from("workflows")
            .select(WORKFLOW_COLUMNS)
            .eq("id", id)
            .eq("user_id", userId)
            .maybeSingle()
            .overrideTypes<WorkflowRow, { merge: false }>();

        if (error) throw error;
        return data ? mapWorkflowRow(data) : null;
    });
}

/** Creates an empty workflow and returns its ID. */
export async function createWorkflow(
    supabase: WorkflowsSupabaseClient,
    input: CreateWorkflowInput,
): Promise<string> {
    return withOwner(supabase, "create", async (userId) => {
        const { data, error } = await supabase
            .from("workflows")
            .insert({
                user_id: userId,
                name: input.name,
                description: input.description,
                definition: createEmptyDefinition(),
            })
            .select("id")
            .single()
            .overrideTypes<{ id: string }, { merge: false }>();

        if (error) throw error;
        return data.id;
    });
}

/**
 * Saves a definition only if the stored revision is still the one the caller
 * loaded. The comparison is part of the UPDATE itself, so two concurrent
 * saves can never both succeed.
 */
export async function updateWorkflow(
    supabase: WorkflowsSupabaseClient,
    { id, revision, definition }: SaveWorkflowInput,
): Promise<UpdateWorkflowOutcome> {
    return withOwner(supabase, "update", async (userId) => {
        const { data, error } = await supabase
            .from("workflows")
            .update({ definition, revision: revision + 1 })
            .eq("id", id)
            .eq("user_id", userId)
            .eq("revision", revision)
            .select("revision")
            .maybeSingle()
            .overrideTypes<{ revision: number }, { merge: false }>();

        if (error) throw error;
        if (data) return { status: "updated", revision: data.revision };

        // Nothing matched: either the revision moved on or the row is gone.
        const existing = await supabase
            .from("workflows")
            .select("id")
            .eq("id", id)
            .eq("user_id", userId)
            .maybeSingle()
            .overrideTypes<{ id: string }, { merge: false }>();

        if (existing.error) throw existing.error;
        return { status: existing.data ? "conflict" : "not_found" };
    });
}

/** Returns false when there was no such workflow for this user. */
export async function deleteWorkflow(
    supabase: WorkflowsSupabaseClient,
    id: string,
): Promise<boolean> {
    return withOwner(supabase, "delete", async (userId) => {
        const { data, error } = await supabase
            .from("workflows")
            .delete()
            .eq("id", id)
            .eq("user_id", userId)
            .select("id")
            .maybeSingle()
            .overrideTypes<{ id: string }, { merge: false }>();

        if (error) {
            // The database refuses with this SQLSTATE while a run of the
            // workflow is running or paused. Other foreign key violations are
            // something else, so the message is checked as well.
            if (
                error.code === "23503" &&
                error.message.includes("runs that have not ended")
            ) {
                throw new WorkflowRepositoryError(
                    "has_active_runs",
                    "The workflow has runs that have not ended.",
                );
            }
            throw error;
        }
        return data !== null;
    });
}
