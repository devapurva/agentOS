import "server-only";

import {
    mapAgentActivityRow,
    mapExecutionActivity,
    mapNotificationsSeenAt,
    sortActivityEvents,
    type ActivityEvent,
    type ActivityEventRow,
} from "@/features/activity/activity-data";
import type { ExecutionsSupabaseClient } from "@/features/executions/executions-repository";

/** The cookie-bound, RLS-scoped client created per request on the server. */
export type ActivitySupabaseClient = ExecutionsSupabaseClient;

/**
 * Maximum events in a feed. Each source is queried for at most this many rows
 * (newest first) and the merged, sorted result is cut to this length, so
 * the work per request is bounded no matter how much history exists.
 *
 * Executions are selected by `created_at`, while their events are timed by
 * `started_at` / `completed_at`. A run created before, but finished after,
 * the newest runs can therefore be missed at the very edge of the window.
 */
export const ACTIVITY_FEED_LIMIT = 50;

/** Only statuses the application produces; others yield no events. */
const FEED_EXECUTION_STATUSES = ["running", "succeeded", "failed"];

// Content columns (input, output, error_message) are intentionally absent.
const ACTIVITY_EVENT_COLUMNS = "id,user_id,event_type,agent_id,agent_name,created_at";
const EXECUTION_ACTIVITY_COLUMNS =
    "id,agent_id,status,created_at,started_at,completed_at,agent:agents!executions_agent_user_fkey(name)";
const PROFILE_COLUMNS = "notifications_seen_at";

export type ActivityQueryErrorKind = "unauthenticated" | "query_failed";

export class ActivityQueryError extends Error {
    constructor(
        readonly kind: ActivityQueryErrorKind,
        message: string,
    ) {
        super(message);
        this.name = "ActivityQueryError";
    }
}

export type ActivityFeed = {
    /** Newest first, at most ACTIVITY_FEED_LIMIT events. */
    events: ActivityEvent[];
    /** profiles.notifications_seen_at; null when never marked as seen. */
    notificationsSeenAt: string | null;
};

type ExecutionActivityRow = {
    id: string;
    agent_id: string;
    status: string;
    created_at: string;
    started_at: string | null;
    completed_at: string | null;
    agent: { name: string } | { name: string }[] | null;
};

function logQueryFailure(stage: string, error: unknown) {
    // Log only a short, non-sensitive identifier; never rows or user content.
    const code =
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        typeof error.code === "string"
            ? error.code
            : "unknown";
    console.error(`Activity ${stage} query failed (code: ${code}).`);
}

async function getAuthenticatedUserId(supabase: ActivitySupabaseClient) {
    let result;
    try {
        result = await supabase.auth.getUser();
    } catch {
        throw new ActivityQueryError(
            "query_failed",
            "Authentication is temporarily unavailable.",
        );
    }

    if (result.error) {
        const status = result.error.status;
        throw new ActivityQueryError(
            status === 400 || status === 401 || status === 403
                ? "unauthenticated"
                : "query_failed",
            "Your session could not be verified.",
        );
    }
    if (!result.data.user) {
        throw new ActivityQueryError(
            "unauthenticated",
            "You must be signed in to view activity.",
        );
    }

    return result.data.user.id;
}

async function fetchAgentEvents(
    supabase: ActivitySupabaseClient,
    userId: string,
    limit: number,
): Promise<ActivityEvent[]> {
    const { data, error } = await supabase
        .from("activity_events")
        .select(ACTIVITY_EVENT_COLUMNS)
        .eq("user_id", userId)
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .limit(limit)
        .overrideTypes<ActivityEventRow[], { merge: false }>();

    if (error) {
        logQueryFailure("agent events", error);
        throw new ActivityQueryError(
            "query_failed",
            "Agent activity could not be loaded.",
        );
    }

    return data.flatMap((row) => mapAgentActivityRow(row) ?? []);
}

async function fetchExecutionEvents(
    supabase: ActivitySupabaseClient,
    userId: string,
    limit: number,
): Promise<ActivityEvent[]> {
    const { data, error } = await supabase
        .from("executions")
        .select(EXECUTION_ACTIVITY_COLUMNS)
        .eq("user_id", userId)
        .in("status", FEED_EXECUTION_STATUSES)
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .limit(limit)
        .overrideTypes<ExecutionActivityRow[], { merge: false }>();

    if (error) {
        logQueryFailure("executions", error);
        throw new ActivityQueryError(
            "query_failed",
            "Execution activity could not be loaded.",
        );
    }

    return data.flatMap((row) => {
        const agent = Array.isArray(row.agent) ? row.agent[0] : row.agent;
        return mapExecutionActivity({
            id: row.id,
            userId,
            agentId: row.agent_id,
            agentName: agent?.name ?? null,
            status: row.status,
            createdAt: row.created_at,
            startedAt: row.started_at,
            completedAt: row.completed_at,
        });
    });
}

async function fetchNotificationsSeenAt(
    supabase: ActivitySupabaseClient,
    userId: string,
): Promise<string | null> {
    const { data, error } = await supabase
        .from("profiles")
        .select(PROFILE_COLUMNS)
        .eq("id", userId)
        .maybeSingle()
        .overrideTypes<
            { notifications_seen_at: string | null },
            { merge: false }
        >();

    if (error) {
        logQueryFailure("profile", error);
        throw new ActivityQueryError(
            "query_failed",
            "Notification state could not be loaded.",
        );
    }

    return mapNotificationsSeenAt(data?.notifications_seen_at);
}

/**
 * Loads the signed-in user's activity feed and notification read state.
 *
 * Ownership: the user ID comes from the server-validated session
 * (`auth.getUser()`), never from request input, and is applied to every query
 * in addition to RLS. No service-role client is involved.
 *
 * Agent events are read from `activity_events`; execution events are derived
 * from `executions` and never stored. A failure in any source throws rather
 * than returning a partial or empty feed.
 */
export async function getActivityFeed(
    supabase: ActivitySupabaseClient,
    limit: number = ACTIVITY_FEED_LIMIT,
): Promise<ActivityFeed> {
    const boundedLimit = Math.min(
        ACTIVITY_FEED_LIMIT,
        Math.max(1, Math.floor(limit) || ACTIVITY_FEED_LIMIT),
    );

    try {
        const userId = await getAuthenticatedUserId(supabase);
        const [agentEvents, executionEvents, notificationsSeenAt] =
            await Promise.all([
                fetchAgentEvents(supabase, userId, boundedLimit),
                fetchExecutionEvents(supabase, userId, boundedLimit),
                fetchNotificationsSeenAt(supabase, userId),
            ]);

        const unique = new Map<string, ActivityEvent>();
        for (const event of [...agentEvents, ...executionEvents]) {
            unique.set(event.id, event);
        }

        return {
            events: sortActivityEvents([...unique.values()]).slice(
                0,
                boundedLimit,
            ),
            notificationsSeenAt,
        };
    } catch (error) {
        if (error instanceof ActivityQueryError) throw error;
        logQueryFailure("unexpected", error);
        throw new ActivityQueryError(
            "query_failed",
            "Activity could not be loaded.",
        );
    }
}
