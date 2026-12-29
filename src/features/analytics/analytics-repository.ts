import "server-only";

import {
    isAgentIconId,
    type AgentIconId,
} from "@/features/agents/agents-data";
import { aggregateExecutions } from "@/features/analytics/analytics-aggregate";
import {
    ANALYTICS_MAX_ROWS,
    getAnalyticsWindow,
    type AnalyticsExecutionRow,
    type AnalyticsParams,
    type AnalyticsSummary,
} from "@/features/analytics/analytics-data";
import { isExecutionStatus } from "@/features/executions/executions-data";
import type { ExecutionsSupabaseClient } from "@/features/executions/executions-repository";

/** The cookie-bound, RLS-scoped client created per request on the server. */
export type AnalyticsSupabaseClient = ExecutionsSupabaseClient;

/**
 * Rows requested per round trip. This matches Supabase's default maximum of
 * 1,000 rows per request, so a short page reliably means "no more rows".
 */
export const ANALYTICS_PAGE_SIZE = 1_000;

/** One extra row beyond the cap lets us tell "exactly 10,000" from "more". */
const FETCH_LIMIT = ANALYTICS_MAX_ROWS + 1;

/** Agent IDs per `in()` filter, keeping request URLs short. */
const AGENT_ID_CHUNK_SIZE = 100;

/** PostgREST: the requested offset is beyond the available rows. */
const RANGE_NOT_SATISFIABLE = "PGRST103";

const EXECUTION_ANALYTICS_COLUMNS =
    "agent_id,status,duration_ms,total_tokens,created_at";
const AGENT_DISPLAY_COLUMNS = "id,name,icon_id";

export type AnalyticsQueryErrorKind = "unauthenticated" | "query_failed";

export class AnalyticsQueryError extends Error {
    constructor(
        readonly kind: AnalyticsQueryErrorKind,
        message: string,
    ) {
        super(message);
        this.name = "AnalyticsQueryError";
    }
}

export type AnalyticsAgentDetails = {
    name: string;
    iconId: AgentIconId | null;
};

export type AnalyticsResult = {
    summary: AnalyticsSummary;
    /**
     * Display metadata keyed by agent ID, for the agents in `summary.agents`.
     * An agent missing here (for example deleted mid-request) still has its
     * metrics in the summary; callers should show a fallback label.
     */
    agentDetails: Record<string, AnalyticsAgentDetails>;
};

type ExecutionAnalyticsRow = {
    agent_id: string;
    status: string;
    duration_ms: number | null;
    total_tokens: number | null;
    created_at: string;
};

type AgentDisplayRow = {
    id: string;
    name: string;
    icon_id: string;
};

type PostgrestFailure = { code?: unknown };

function logQueryFailure(stage: string, error: unknown) {
    // Log only a short, non-sensitive identifier; never rows or user content.
    const code =
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        typeof error.code === "string"
            ? error.code
            : "unknown";
    console.error(`Analytics ${stage} query failed (code: ${code}).`);
}

async function getAuthenticatedUserId(supabase: AnalyticsSupabaseClient) {
    let result;
    try {
        result = await supabase.auth.getUser();
    } catch {
        throw new AnalyticsQueryError(
            "query_failed",
            "Authentication is temporarily unavailable.",
        );
    }

    if (result.error) {
        const status = result.error.status;
        throw new AnalyticsQueryError(
            status === 400 || status === 401 || status === 403
                ? "unauthenticated"
                : "query_failed",
            "Your session could not be verified.",
        );
    }
    if (!result.data.user) {
        throw new AnalyticsQueryError(
            "unauthenticated",
            "You must be signed in to view analytics.",
        );
    }

    return result.data.user.id;
}

function mapExecutionRow(row: ExecutionAnalyticsRow): AnalyticsExecutionRow {
    if (!isExecutionStatus(row.status)) {
        throw new Error("An execution has an unsupported status.");
    }

    return {
        agentId: row.agent_id,
        status: row.status,
        durationMs: row.duration_ms,
        totalTokens: row.total_tokens,
        createdAt: row.created_at,
    };
}

/**
 * Fetches at most ANALYTICS_MAX_ROWS + 1 of the user's executions, newest
 * first, in pages of ANALYTICS_PAGE_SIZE.
 *
 * Offset pagination is safe here because
 *  - the order is total (`created_at desc, id desc`), so rows sharing a
 *    timestamp are never duplicated or skipped between pages, and
 *  - the upper bound `created_at < now` excludes executions created while
 *    paging, so concurrent inserts cannot shift the offsets.
 */
async function fetchExecutionRows(
    supabase: AnalyticsSupabaseClient,
    userId: string,
    params: AnalyticsParams,
    now: Date,
): Promise<AnalyticsExecutionRow[]> {
    const window = getAnalyticsWindow(params.range, now);
    const rows: AnalyticsExecutionRow[] = [];

    while (rows.length < FETCH_LIMIT) {
        const requested = Math.min(
            ANALYTICS_PAGE_SIZE,
            FETCH_LIMIT - rows.length,
        );
        const from = rows.length;

        let query = supabase
            .from("executions")
            .select(EXECUTION_ANALYTICS_COLUMNS)
            .eq("user_id", userId)
            .lt("created_at", window.end.toISOString());

        if (window.start) {
            query = query.gte("created_at", window.start.toISOString());
        }
        if (params.agentId) query = query.eq("agent_id", params.agentId);

        const { data, error } = await query
            .order("created_at", { ascending: false })
            .order("id", { ascending: false })
            .range(from, from + requested - 1)
            .overrideTypes<ExecutionAnalyticsRow[], { merge: false }>();

        if (error) {
            // An offset past the end (the previous page was full and nothing
            // follows) is the normal end of data, not a failure.
            if (
                from > 0 &&
                (error as PostgrestFailure).code === RANGE_NOT_SATISFIABLE
            ) {
                break;
            }
            logQueryFailure("executions", error);
            throw new AnalyticsQueryError(
                "query_failed",
                "Analytics could not be loaded.",
            );
        }

        for (const row of data) rows.push(mapExecutionRow(row));
        if (data.length < requested) break;
    }

    return rows;
}

async function fetchAgentDetails(
    supabase: AnalyticsSupabaseClient,
    userId: string,
    agentIds: string[],
): Promise<Record<string, AnalyticsAgentDetails>> {
    const details: Record<string, AnalyticsAgentDetails> = {};

    const chunks: string[][] = [];
    for (let i = 0; i < agentIds.length; i += AGENT_ID_CHUNK_SIZE) {
        chunks.push(agentIds.slice(i, i + AGENT_ID_CHUNK_SIZE));
    }

    const results = await Promise.all(
        chunks.map((chunk) =>
            supabase
                .from("agents")
                .select(AGENT_DISPLAY_COLUMNS)
                .eq("user_id", userId)
                .in("id", chunk)
                .overrideTypes<AgentDisplayRow[], { merge: false }>(),
        ),
    );

    for (const { data, error } of results) {
        if (error) {
            logQueryFailure("agents", error);
            throw new AnalyticsQueryError(
                "query_failed",
                "Agent details could not be loaded.",
            );
        }
        for (const agent of data) {
            details[agent.id.toLowerCase()] = {
                name: agent.name,
                iconId: isAgentIconId(agent.icon_id) ? agent.icon_id : null,
            };
        }
    }

    return details;
}

/**
 * Loads and aggregates the signed-in user's execution analytics.
 *
 * Ownership: the user ID comes from the server-validated session
 * (`auth.getUser()`), never from request input, and is applied to every query
 * in addition to RLS. No service-role client is involved.
 *
 * `now` is read once and used for both the query bounds and the aggregation,
 * so the two can never disagree. Callers normally omit it.
 */
export async function getAnalytics(
    supabase: AnalyticsSupabaseClient,
    params: AnalyticsParams,
    now: Date = new Date(),
): Promise<AnalyticsResult> {
    try {
        const userId = await getAuthenticatedUserId(supabase);
        const rows = await fetchExecutionRows(supabase, userId, params, now);
        const summary = aggregateExecutions(rows, params, now);
        const agentDetails =
            summary.agents.length === 0
                ? {}
                : await fetchAgentDetails(
                      supabase,
                      userId,
                      summary.agents.map((agent) => agent.agentId),
                  );

        return { summary, agentDetails };
    } catch (error) {
        if (error instanceof AnalyticsQueryError) throw error;
        logQueryFailure("unexpected", error);
        throw new AnalyticsQueryError(
            "query_failed",
            "Analytics could not be loaded.",
        );
    }
}
