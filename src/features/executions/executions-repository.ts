import "server-only";

import {
    isExecutionStatus,
    type Execution,
    type ExecutionCreateInput,
    type ExecutionUpdate,
} from "@/features/executions/executions-data";
import type { createSupabaseServerClient } from "@/lib/supabase/server";

/** The cookie-bound, RLS-scoped client created per request on the server. */
export type ExecutionsSupabaseClient = Awaited<
    ReturnType<typeof createSupabaseServerClient>
>;

const EXECUTION_COLUMNS =
    "id,agent_id,user_id,task_description,input,output,error_message,status,started_at,completed_at,duration_ms,input_tokens,output_tokens,total_tokens,created_at";

type ExecutionRow = {
    id: string;
    agent_id: string;
    user_id: string;
    task_description: string;
    input: string;
    output: string | null;
    error_message: string | null;
    status: string;
    started_at: string | null;
    completed_at: string | null;
    duration_ms: number | null;
    input_tokens: number | null;
    output_tokens: number | null;
    total_tokens: number | null;
    created_at: string;
};

type ExecutionPatch = Partial<
    Pick<
        ExecutionRow,
        | "status"
        | "output"
        | "error_message"
        | "completed_at"
        | "duration_ms"
        | "input_tokens"
        | "output_tokens"
        | "total_tokens"
    >
>;

export class ExecutionPersistenceError extends Error {
    constructor(
        readonly operation: "create" | "update",
        message: string,
    ) {
        super(message);
        this.name = "ExecutionPersistenceError";
    }
}

function mapExecutionRow(row: ExecutionRow): Execution {
    if (!isExecutionStatus(row.status)) {
        throw new Error(`Execution ${row.id} has an unsupported status.`);
    }

    return {
        id: row.id,
        agentId: row.agent_id,
        userId: row.user_id,
        taskDescription: row.task_description,
        input: row.input,
        output: row.output,
        errorMessage: row.error_message,
        status: row.status,
        startedAt: row.started_at,
        completedAt: row.completed_at,
        durationMs: row.duration_ms,
        inputTokens: row.input_tokens,
        outputTokens: row.output_tokens,
        totalTokens: row.total_tokens,
        createdAt: row.created_at,
    };
}

function mapExecutionUpdate(update: ExecutionUpdate): ExecutionPatch {
    const patch: ExecutionPatch = {};

    if (update.status !== undefined) patch.status = update.status;
    if (update.output !== undefined) patch.output = update.output;
    if (update.errorMessage !== undefined) {
        patch.error_message = update.errorMessage;
    }
    if (update.completedAt !== undefined) {
        patch.completed_at = update.completedAt;
    }
    if (update.durationMs !== undefined) patch.duration_ms = update.durationMs;
    if (update.usage !== undefined) {
        patch.input_tokens = update.usage?.inputTokens ?? null;
        patch.output_tokens = update.usage?.outputTokens ?? null;
        patch.total_tokens = update.usage?.totalTokens ?? null;
    }

    return patch;
}

function logPersistenceFailure(
    operation: "create" | "update",
    error: unknown,
) {
    // Log only a short, non-sensitive identifier; never prompts or outputs.
    const code =
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        typeof error.code === "string"
            ? error.code
            : "unknown";
    console.error(`Execution ${operation} failed (code: ${code}).`);
}

export async function createExecution(
    supabase: ExecutionsSupabaseClient,
    input: ExecutionCreateInput,
): Promise<Execution> {
    try {
        const { data, error } = await supabase
            .from("executions")
            .insert({
                user_id: input.userId,
                agent_id: input.agentId,
                task_description: input.taskDescription,
                input: input.input,
                status: input.status,
                started_at: input.startedAt,
            })
            .select(EXECUTION_COLUMNS)
            .single()
            .overrideTypes<ExecutionRow, { merge: false }>();

        if (error) {
            logPersistenceFailure("create", error);
            throw new ExecutionPersistenceError(
                "create",
                "The execution record could not be created.",
            );
        }

        return mapExecutionRow(data);
    } catch (error) {
        if (error instanceof ExecutionPersistenceError) throw error;
        logPersistenceFailure("create", error);
        throw new ExecutionPersistenceError(
            "create",
            "The execution record could not be created.",
        );
    }
}

export async function updateExecution(
    supabase: ExecutionsSupabaseClient,
    id: string,
    userId: string,
    update: ExecutionUpdate,
): Promise<Execution> {
    const patch = mapExecutionUpdate(update);
    if (Object.keys(patch).length === 0) {
        throw new ExecutionPersistenceError(
            "update",
            "The execution update did not contain any changes.",
        );
    }

    try {
        const { data, error } = await supabase
            .from("executions")
            .update(patch)
            .eq("id", id)
            .eq("user_id", userId)
            .select(EXECUTION_COLUMNS)
            .maybeSingle()
            .overrideTypes<ExecutionRow, { merge: false }>();

        if (error) {
            logPersistenceFailure("update", error);
            throw new ExecutionPersistenceError(
                "update",
                "The execution record could not be updated.",
            );
        }
        if (!data) {
            throw new ExecutionPersistenceError(
                "update",
                "The execution record is no longer available to update.",
            );
        }

        return mapExecutionRow(data);
    } catch (error) {
        if (error instanceof ExecutionPersistenceError) throw error;
        logPersistenceFailure("update", error);
        throw new ExecutionPersistenceError(
            "update",
            "The execution record could not be updated.",
        );
    }
}
