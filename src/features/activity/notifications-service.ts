import "server-only";

import {
    getActivityFeed,
    type ActivitySupabaseClient,
} from "@/features/activity/activity-repository";
import {
    NOTIFICATIONS_ERROR_MESSAGE,
    buildNotificationItems,
    buildNotificationState,
    type NotificationState,
} from "@/features/activity/notifications-data";

export type MarkSeenResult =
    | { ok: true; state: NotificationState }
    | { ok: false; message: string };

export const MARK_SEEN_ERROR_MESSAGE =
    "Notifications could not be marked as read. Please try again.";

function logFailure(stage: string, error: unknown) {
    // Only a short, non-sensitive code; never rows or user content.
    const code =
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        typeof error.code === "string"
            ? error.code
            : "unknown";
    console.error(`Notifications ${stage} failed (code: ${code}).`);
}

/** Never throws: failures become an explicit error state. */
export async function loadNotificationState(
    supabase: ActivitySupabaseClient,
): Promise<NotificationState> {
    try {
        const feed = await getActivityFeed(supabase);
        return buildNotificationState(feed.events, feed.notificationsSeenAt);
    } catch {
        // getActivityFeed has already logged a safe, coded message.
        return { status: "error", message: NOTIFICATIONS_ERROR_MESSAGE };
    }
}

/**
 * Marks the signed-in user's currently loaded notifications as seen.
 *
 * Takes no input: the user comes from the server-validated session, and the
 * timestamp is the newest finished-execution time in the feed re-loaded here,
 * so a run that finished after the user last looked stays unread. The stored
 * value only ever moves forward. The update is limited to the user's own
 * profile row (explicit filter plus RLS) and must affect exactly that row;
 * otherwise it is reported as a failure. No service role is involved.
 */
export async function markNotificationsSeen(
    supabase: ActivitySupabaseClient,
): Promise<MarkSeenResult> {
    const failure: MarkSeenResult = {
        ok: false,
        message: MARK_SEEN_ERROR_MESSAGE,
    };

    try {
        const {
            data: { user },
            error: authError,
        } = await supabase.auth.getUser();
        if (authError || !user) return failure;

        const feed = await getActivityFeed(supabase);
        const items = buildNotificationItems(
            feed.events,
            feed.notificationsSeenAt,
        );
        const newest = items[0];

        // Nothing finished, or everything already seen: nothing to write.
        if (!newest || !newest.unread) {
            return {
                ok: true,
                state: buildNotificationState(
                    feed.events,
                    feed.notificationsSeenAt,
                ),
            };
        }

        const { data, error } = await supabase
            .from("profiles")
            .update({ notifications_seen_at: newest.occurredAt })
            .eq("id", user.id)
            .select("notifications_seen_at")
            .maybeSingle()
            .overrideTypes<
                { notifications_seen_at: string | null },
                { merge: false }
            >();

        if (error) {
            logFailure("mark-as-seen", error);
            return failure;
        }
        // No row updated (for example a missing profile) is not success.
        if (!data) return failure;

        return {
            ok: true,
            state: buildNotificationState(feed.events, newest.occurredAt),
        };
    } catch (error) {
        logFailure("mark-as-seen", error);
        return failure;
    }
}
