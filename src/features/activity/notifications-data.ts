import {
    getActivityAgentLabel,
    isTerminalActivityType,
    isUnreadCompletion,
    sortActivityEvents,
    type ActivityEvent,
} from "@/features/activity/activity-data";
import {
    buildExecutionDetailHref,
    isUuid,
} from "@/features/executions/executions-data";

export type NotificationOutcome = "succeeded" | "failed";

/** Serializable notification, safe to pass to client components. */
export type NotificationItem = {
    id: string;
    executionId: string;
    agentLabel: string;
    outcome: NotificationOutcome;
    /** ISO timestamp the execution finished. */
    occurredAt: string;
    unread: boolean;
    href: string;
};

export type NotificationState =
    | {
          status: "ready";
          items: NotificationItem[];
          /** Unread items within the loaded feed window, not all history. */
          unreadCount: number;
      }
    | { status: "error"; message: string };

export const NOTIFICATIONS_ERROR_MESSAGE =
    "Notifications could not be loaded.";

/**
 * Notifications are the finished (succeeded or failed) execution events of
 * the loaded feed, newest first. Started events and agent events are never
 * notifications. An event without a valid execution ID is dropped rather
 * than linked to an invented destination.
 */
export function buildNotificationItems(
    events: readonly ActivityEvent[],
    notificationsSeenAt: string | null,
): NotificationItem[] {
    return sortActivityEvents(events).flatMap((event) => {
        if (
            !isTerminalActivityType(event.type) ||
            !isUuid(event.executionId)
        ) {
            return [];
        }

        return [
            {
                id: event.id,
                executionId: event.executionId,
                agentLabel: getActivityAgentLabel(event),
                outcome:
                    event.type === "execution.succeeded"
                        ? ("succeeded" as const)
                        : ("failed" as const),
                occurredAt: event.occurredAt,
                unread: isUnreadCompletion(
                    event.occurredAt,
                    notificationsSeenAt,
                ),
                href: getNotificationHref(event.executionId),
            },
        ];
    });
}

export function buildNotificationState(
    events: readonly ActivityEvent[],
    notificationsSeenAt: string | null,
): NotificationState {
    const items = buildNotificationItems(events, notificationsSeenAt);
    return {
        status: "ready",
        items,
        unreadCount: items.filter((item) => item.unread).length,
    };
}

/** Execution detail URL, using the established executions convention. */
export function getNotificationHref(executionId: string) {
    return buildExecutionDetailHref(executionId, "/executions");
}

/** The same state with every item marked read. */
export function markStateRead(state: NotificationState): NotificationState {
    if (state.status !== "ready") return state;
    return {
        status: "ready",
        items: state.items.map((item) => ({ ...item, unread: false })),
        unreadCount: 0,
    };
}
