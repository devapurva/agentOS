import "server-only";

import {
    EXECUTIONS_PAGE_SIZE,
    isExecutionStatus,
    isUuid,
    type Execution,
    type ExecutionDetail,
    type ExecutionCreateInput,
    type ExecutionListItem,
    type ExecutionListParams,
    type ExecutionListResult,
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

// ---------------------------------------------------------------------------
// Listing
// ---------------------------------------------------------------------------

export type ExecutionQueryErrorKind =
    | "unauthenticated"
    | "search_too_broad"
    | "query_failed";

export class ExecutionQueryError extends Error {
    constructor(
        readonly kind: ExecutionQueryErrorKind,
        message: string,
    ) {
        super(message);
        this.name = "ExecutionQueryError";
    }
}

/**
 * Only the columns the listing displays. `input` and `output` are never
 * selected. The agent is embedded through the composite foreign key that
 * ties an execution to an agent owned by the same user.
 */
const EXECUTION_LIST_COLUMNS =
    "id,agent_id,task_description,status,duration_ms,created_at,agent:agents!executions_agent_user_fkey(name,icon_id)";

const MAX_MATCHED_AGENTS = 100;
const UUID_PATTERN =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type ExecutionListAgent = { name: string; icon_id: string };

type ExecutionListRow = {
    id: string;
    agent_id: string;
    task_description: string;
    status: string;
    duration_ms: number | null;
    created_at: string;
    agent: ExecutionListAgent | ExecutionListAgent[] | null;
};

/** Escapes LIKE/ILIKE wildcards so user text always matches literally. */
function escapeLikePattern(value: string) {
    return value.replace(/[\\%_]/g, "\\$&");
}

/**
 * Wraps a value in a PostgREST double-quoted string for use inside a logical
 * `or()` expression, escaping the quote and backslash characters so the value
 * can never terminate the string or add filter syntax.
 */
function quotePostgrestValue(value: string) {
    return `"${value.replace(/[\\"]/g, "\\$&")}"`;
}

function mapExecutionListRow(row: ExecutionListRow): ExecutionListItem {
    if (!isExecutionStatus(row.status)) {
        throw new Error(`Execution ${row.id} has an unsupported status.`);
    }

    const agent = Array.isArray(row.agent) ? row.agent[0] : row.agent;

    return {
        id: row.id,
        agentId: row.agent_id,
        agentName: agent?.name ?? null,
        agentIconId: agent?.icon_id ?? null,
        taskDescription: row.task_description,
        status: row.status,
        durationMs: row.duration_ms,
        createdAt: row.created_at,
    };
}

function logQueryFailure(error: unknown) {
    // Log only a short, non-sensitive identifier; never search text or rows.
    const code =
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        typeof error.code === "string"
            ? error.code
            : "unknown";
    console.error(`Execution list query failed (code: ${code}).`);
}

async function getAuthenticatedUserId(supabase: ExecutionsSupabaseClient) {
    let result;
    try {
        result = await supabase.auth.getUser();
    } catch {
        throw new ExecutionQueryError(
            "query_failed",
            "Authentication is temporarily unavailable.",
        );
    }

    if (result.error) {
        const status = result.error.status;
        throw new ExecutionQueryError(
            status === 400 || status === 401 || status === 403
                ? "unauthenticated"
                : "query_failed",
            "Your session could not be verified.",
        );
    }
    if (!result.data.user) {
        throw new ExecutionQueryError(
            "unauthenticated",
            "You must be signed in to view executions.",
        );
    }

    return result.data.user.id;
}

/**
 * Lists the signed-in user's executions, newest first.
 *
 * Ownership: the user ID comes from the server-validated session, never from
 * request input, and every query is explicitly filtered by it in addition to
 * RLS.
 *
 * Search: matches task_description OR the name of one of the user's agents.
 * Agent matches are resolved in a separate user-scoped query, so the final
 * filter only contains server-generated UUIDs and a quoted, escaped pattern.
 */
export async function listExecutions(
    supabase: ExecutionsSupabaseClient,
    params: ExecutionListParams,
): Promise<ExecutionListResult> {
    try {
        const userId = await getAuthenticatedUserId(supabase);
        const pattern = params.query
            ? `%${escapeLikePattern(params.query)}%`
            : null;

        let matchedAgentIds: string[] = [];
        if (pattern) {
            const agentsResult = await supabase
                .from("agents")
                .select("id")
                .eq("user_id", userId)
                .ilike("name", pattern)
                .limit(MAX_MATCHED_AGENTS + 1)
                .overrideTypes<{ id: string }[], { merge: false }>();

            if (agentsResult.error) {
                logQueryFailure(agentsResult.error);
                throw new ExecutionQueryError(
                    "query_failed",
                    "Executions could not be searched.",
                );
            }
            // Truncating silently would return incomplete results.
            if (agentsResult.data.length > MAX_MATCHED_AGENTS) {
                throw new ExecutionQueryError(
                    "search_too_broad",
                    "The search matches too many agents.",
                );
            }
            matchedAgentIds = agentsResult.data
                .map(({ id }) => id)
                .filter((id) => UUID_PATTERN.test(id));
        }

        const runQuery = (from: number, to: number) => {
            let query = supabase
                .from("executions")
                .select(EXECUTION_LIST_COLUMNS, { count: "exact" })
                .eq("user_id", userId);

            if (params.status) query = query.eq("status", params.status);
            if (pattern) {
                query =
                    matchedAgentIds.length > 0
                        ? query.or(
                              `task_description.ilike.${quotePostgrestValue(pattern)},agent_id.in.(${matchedAgentIds.join(",")})`,
                          )
                        : query.ilike("task_description", pattern);
            }

            return query
                .order("created_at", { ascending: false })
                .order("id", { ascending: false })
                .range(from, to)
                .overrideTypes<ExecutionListRow[], { merge: false }>();
        };

        const from = (params.page - 1) * EXECUTIONS_PAGE_SIZE;
        let result = await runQuery(from, from + EXECUTIONS_PAGE_SIZE - 1);
        let isOutOfRange = false;

        // PostgREST rejects an offset beyond the total with PGRST103. Re-query
        // a single row to learn the real total so the page can redirect.
        if (result.error?.code === "PGRST103") {
            isOutOfRange = true;
            result = await runQuery(0, 0);
        }

        if (result.error) {
            logQueryFailure(result.error);
            throw new ExecutionQueryError(
                "query_failed",
                "Executions could not be loaded.",
            );
        }
        if (result.count === null) {
            throw new ExecutionQueryError(
                "query_failed",
                "Executions could not be counted.",
            );
        }

        const totalCount = result.count;
        return {
            items: isOutOfRange ? [] : result.data.map(mapExecutionListRow),
            totalCount,
            page: params.page,
            pageSize: EXECUTIONS_PAGE_SIZE,
            totalPages: Math.max(
                1,
                Math.ceil(totalCount / EXECUTIONS_PAGE_SIZE),
            ),
        };
    } catch (error) {
        if (error instanceof ExecutionQueryError) throw error;
        logQueryFailure(error);
        throw new ExecutionQueryError(
            "query_failed",
            "Executions could not be loaded.",
        );
    }
}

// ---------------------------------------------------------------------------
// Details
// ---------------------------------------------------------------------------

const EXECUTION_DETAIL_COLUMNS =
    "id,agent_id,task_description,input,output,error_message,status,started_at,completed_at,duration_ms,input_tokens,output_tokens,total_tokens,created_at,agent:agents!executions_agent_user_fkey(name,icon_id)";

type ExecutionDetailRow = Omit<
    ExecutionRow,
    "user_id"
> & {
    agent: ExecutionListAgent | ExecutionListAgent[] | null;
};

function mapExecutionDetailRow(row: ExecutionDetailRow): ExecutionDetail {
    if (!isExecutionStatus(row.status)) {
        throw new Error(`Execution ${row.id} has an unsupported status.`);
    }

    const agent = Array.isArray(row.agent) ? row.agent[0] : row.agent;

    return {
        id: row.id,
        agentId: row.agent_id,
        agentName: agent?.name ?? null,
        agentIconId: agent?.icon_id ?? null,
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

/**
 * Loads one execution owned by the signed-in user.
 *
 * Returns null for malformed IDs and for executions that do not exist or
 * belong to someone else, so callers cannot tell those cases apart. The user
 * ID comes from the server-validated session and is applied in the query in
 * addition to RLS. Real failures throw an ExecutionQueryError.
 */
export async function getExecutionDetail(
    supabase: ExecutionsSupabaseClient,
    id: string,
): Promise<ExecutionDetail | null> {
    if (!isUuid(id)) return null;

    try {
        const userId = await getAuthenticatedUserId(supabase);

        const { data, error } = await supabase
            .from("executions")
            .select(EXECUTION_DETAIL_COLUMNS)
            .eq("id", id)
            .eq("user_id", userId)
            .maybeSingle()
            .overrideTypes<ExecutionDetailRow, { merge: false }>();

        if (error) {
            logQueryFailure(error);
            throw new ExecutionQueryError(
                "query_failed",
                "The execution could not be loaded.",
            );
        }

        return data ? mapExecutionDetailRow(data) : null;
    } catch (error) {
        if (error instanceof ExecutionQueryError) throw error;
        logQueryFailure(error);
        throw new ExecutionQueryError(
            "query_failed",
            "The execution could not be loaded.",
        );
    }
}
