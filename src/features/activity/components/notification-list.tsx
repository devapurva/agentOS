import Link from "next/link";
import { AlertCircle, Check } from "lucide-react";
import { ExecutionDate } from "@/features/executions/components/execution-date";
import type {
    NotificationItem,
    NotificationState,
} from "@/features/activity/notifications-data";

type NotificationListProps = {
    state: NotificationState;
    refreshing: boolean;
    marking: boolean;
    markError: string;
    onMarkAllRead: () => void;
    onNavigate: () => void;
};

/** Presentational body of the notification popover (no state or effects). */
export function NotificationList({
    state,
    refreshing,
    marking,
    markError,
    onMarkAllRead,
    onNavigate,
}: NotificationListProps) {
    const unreadCount = state.status === "ready" ? state.unreadCount : 0;

    return (
        <div aria-busy={refreshing}>
            <div className="flex items-center justify-between gap-3 border-b border-border/70 px-4 py-3">
                <div className="min-w-0">
                    <h2 className="text-sm font-medium">Notifications</h2>
                    {state.status === "ready" && unreadCount > 0 && (
                        <p className="text-[11px] text-muted-foreground">
                            {unreadCount} unread in recent activity
                        </p>
                    )}
                </div>
                {unreadCount > 0 && (
                    <button
                        type="button"
                        onClick={onMarkAllRead}
                        disabled={marking}
                        className="shrink-0 rounded-md px-2 py-1 text-xs font-medium text-primary transition hover:bg-accent disabled:opacity-60"
                    >
                        {marking ? "Marking…" : "Mark all as read"}
                    </button>
                )}
            </div>
            {markError && (
                <p
                    role="alert"
                    className="border-b border-border/70 px-4 py-2 text-xs text-destructive"
                >
                    {markError}
                </p>
            )}
            {state.status === "error" ? (
                <div role="alert" className="px-4 py-4">
                    <p className="text-sm font-medium">
                        Couldn&apos;t load notifications
                    </p>
                    <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                        {state.message} Try opening this panel again.
                    </p>
                </div>
            ) : state.items.length === 0 ? (
                <div className="px-4 py-4">
                    <p className="text-sm font-medium">
                        You&apos;re all caught up
                    </p>
                    <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                        Finished agent runs will show up here.
                    </p>
                </div>
            ) : (
                <ul className="max-h-[min(24rem,60dvh)] divide-y divide-border/70 overflow-y-auto">
                    {state.items.map((item) => (
                        <NotificationRow
                            key={item.id}
                            item={item}
                            onNavigate={onNavigate}
                        />
                    ))}
                </ul>
            )}
            {refreshing && (
                <p className="border-t border-border/70 px-4 py-2 text-[11px] text-muted-foreground">
                    Refreshing…
                </p>
            )}
        </div>
    );
}

function NotificationRow({
    item,
    onNavigate,
}: {
    item: NotificationItem;
    onNavigate: () => void;
}) {
    const failed = item.outcome === "failed";
    const Icon = failed ? AlertCircle : Check;

    return (
        <li>
            <Link
                href={item.href}
                onClick={onNavigate}
                className="flex items-start gap-3 px-4 py-3 transition hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
            >
                <span
                    className={`mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full ${
                        failed
                            ? "bg-destructive/10 text-destructive"
                            : "bg-accent text-foreground"
                    }`}
                >
                    <Icon className="size-3.5" aria-hidden="true" />
                </span>
                <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-2">
                        <span className="truncate text-xs font-medium">
                            {item.agentLabel}{" "}
                            {failed ? "failed" : "succeeded"}
                        </span>
                        {item.unread && (
                            <span className="inline-flex shrink-0 items-center">
                                <span
                                    aria-hidden="true"
                                    className="size-1.5 rounded-full bg-primary"
                                />
                                <span className="sr-only">Unread</span>
                            </span>
                        )}
                    </span>
                    <span className="mt-0.5 block text-[11px] text-muted-foreground">
                        <ExecutionDate isoDate={item.occurredAt} />
                    </span>
                </span>
            </Link>
        </li>
    );
}
