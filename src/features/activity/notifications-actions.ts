"use server";

import {
    loadNotificationState,
    markNotificationsSeen,
    type MarkSeenResult,
} from "@/features/activity/notifications-service";
import {
    NOTIFICATIONS_ERROR_MESSAGE,
    type NotificationState,
} from "@/features/activity/notifications-data";
import { createSupabaseServerClient } from "@/lib/supabase/server";

// Server Functions are reachable by direct POST, so neither takes any
// argument: identity and timestamps are decided entirely on the server.

export async function loadNotificationsAction(): Promise<NotificationState> {
    try {
        return await loadNotificationState(
            await createSupabaseServerClient(),
        );
    } catch {
        return { status: "error", message: NOTIFICATIONS_ERROR_MESSAGE };
    }
}

export async function markNotificationsSeenAction(): Promise<MarkSeenResult> {
    try {
        return await markNotificationsSeen(
            await createSupabaseServerClient(),
        );
    } catch {
        return {
            ok: false,
            message: "Notifications could not be marked as read. Please try again.",
        };
    }
}
