/**
 * Activity domain: pure types and mapping helpers.
 *
 * Agent lifecycle events come from persisted public.activity_events rows.
 * Execution events are derived from public.executions and never stored.
 * Events deliberately carry no execution input, output or error text.
 */

export const agentActivityTypes = ["agent.created", "agent.updated"] as const;
export const executionActivityTypes = [
    "execution.started",
    "execution.succeeded",
    "execution.failed",
] as const;

export type AgentActivityType = (typeof agentActivityTypes)[number];
export type ExecutionActivityType = (typeof executionActivityTypes)[number];
export type ActivityEventType = AgentActivityType | ExecutionActivityType;

export type ActivityEvent = {
    /** Stable across reloads; safe to use as a React key. */
    id: string;
    type: ActivityEventType;
    /** ISO timestamp the event is ordered by. */
    occurredAt: string;
    userId: string;
    agentId: string | null;
    /** Snapshot for agent events; may be null for execution events. */
    agentName: string | null;
    executionId: string | null;
};

export const DELETED_AGENT_LABEL = "Deleted agent";

/** Persisted agent lifecycle row, as selected from activity_events. */
export type ActivityEventRow = {
    id: string;
    user_id: string;
    event_type: string;
    agent_id: string;
    agent_name: string;
    created_at: string;
};

/** The execution fields needed for mapping. Content columns are excluded. */
export type ExecutionActivityInput = {
    id: string;
    userId: string;
    agentId: string | null;
    agentName: string | null;
    status: string;
    createdAt: string;
    startedAt: string | null;
    completedAt: string | null;
};

export function isAgentActivityType(
    value: unknown,
): value is AgentActivityType {
    return agentActivityTypes.some((type) => type === value);
}

function isValidTimestamp(value: string | null | undefined): value is string {
    return typeof value === "string" && !Number.isNaN(Date.parse(value));
}

/** First candidate that parses as a date, or null. */
function firstValidTimestamp(
    ...candidates: (string | null | undefined)[]
): string | null {
    return candidates.find(isValidTimestamp) ?? null;
}

/** Returns null for unsupported types or unusable timestamps. */
export function mapAgentActivityRow(
    row: ActivityEventRow,
): ActivityEvent | null {
    if (!isAgentActivityType(row.event_type)) return null;
    if (!isValidTimestamp(row.created_at)) return null;

    return {
        id: `activity:${row.id}`,
        type: row.event_type,
        occurredAt: row.created_at,
        userId: row.user_id,
        agentId: row.agent_id,
        agentName: row.agent_name.trim() || null,
        executionId: null,
    };
}

/**
 * Maps one execution to its lifecycle events: a started event for every
 * running, succeeded or failed execution, plus a terminal event once it has
 * finished. pending and cancelled are never produced by the app and yield no
 * events. Events are returned oldest first.
 */
export function mapExecutionActivity(
    execution: ExecutionActivityInput,
): ActivityEvent[] {
    let terminalType: ExecutionActivityType | null;

    switch (execution.status) {
        case "running":
            terminalType = null;
            break;
        case "succeeded":
            terminalType = "execution.succeeded";
            break;
        case "failed":
            terminalType = "execution.failed";
            break;
        default:
            return [];
    }

    const build = (
        type: ExecutionActivityType,
        occurredAt: string,
    ): ActivityEvent => ({
        id: `execution:${execution.id}:${type}`,
        type,
        occurredAt,
        userId: execution.userId,
        agentId: execution.agentId,
        agentName: execution.agentName?.trim() || null,
        executionId: execution.id,
    });

    const events: ActivityEvent[] = [];
    const startedAt = firstValidTimestamp(
        execution.startedAt,
        execution.createdAt,
    );
    if (startedAt) events.push(build("execution.started", startedAt));

    if (terminalType) {
        const completedAt = firstValidTimestamp(
            execution.completedAt,
            execution.startedAt,
            execution.createdAt,
        );
        if (completedAt) events.push(build(terminalType, completedAt));
    }

    return events;
}

/** True for succeeded/failed events, the ones notifications are based on. */
export function isTerminalActivityType(type: ActivityEventType) {
    return type === "execution.succeeded" || type === "execution.failed";
}

/** Newest first; ties break on lifecycle order, then ID, deterministically. */
export function compareActivityEvents(a: ActivityEvent, b: ActivityEvent) {
    const difference = Date.parse(b.occurredAt) - Date.parse(a.occurredAt);
    if (difference !== 0) return difference;
    // Same instant within one execution: the terminal event is the later one.
    if (a.executionId !== null && a.executionId === b.executionId) {
        const terminalDifference =
            Number(isTerminalActivityType(b.type)) -
            Number(isTerminalActivityType(a.type));
        if (terminalDifference !== 0) return terminalDifference;
    }
    if (a.id === b.id) return 0;
    return a.id < b.id ? 1 : -1;
}

export function sortActivityEvents(events: readonly ActivityEvent[]) {
    return [...events].sort(compareActivityEvents);
}

/** Label for display; falls back when the agent snapshot is unavailable. */
export function getActivityAgentLabel(event: ActivityEvent) {
    return event.agentName ?? DELETED_AGENT_LABEL;
}

// ---------------------------------------------------------------------------
// Notification read state
// ---------------------------------------------------------------------------

/** Normalises profiles.notifications_seen_at; invalid values mean "never". */
export function mapNotificationsSeenAt(value: unknown): string | null {
    return typeof value === "string" && isValidTimestamp(value) ? value : null;
}

/**
 * A completion is unread when it happened strictly after the last-seen
 * instant. With no last-seen value, every completion is unread. A missing
 * completion time (still running) is never unread.
 */
export function isUnreadCompletion(
    completedAt: string | null,
    notificationsSeenAt: string | null,
) {
    if (!isValidTimestamp(completedAt)) return false;
    if (!isValidTimestamp(notificationsSeenAt)) return true;
    return Date.parse(completedAt) > Date.parse(notificationsSeenAt);
}
