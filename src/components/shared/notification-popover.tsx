"use client";

import { useEffect, useRef, useState } from "react";
import { Bell } from "lucide-react";
import {
    loadNotificationsAction,
    markNotificationsSeenAction,
} from "@/features/activity/notifications-actions";
import {
    NOTIFICATIONS_ERROR_MESSAGE,
    type NotificationState,
} from "@/features/activity/notifications-data";
import { NotificationList } from "@/features/activity/components/notification-list";

type NotificationPopoverProps = {
    open: boolean;
    onToggle: () => void;
    onClose: () => void;
    /** Server-loaded state from the dashboard layout. */
    initialState: NotificationState;
};

export function NotificationPopover({
    open,
    onToggle,
    onClose,
    initialState,
}: NotificationPopoverProps) {
    const containerRef = useRef<HTMLDivElement>(null);
    const buttonRef = useRef<HTMLButtonElement>(null);
    const panelRef = useRef<HTMLDivElement>(null);
    const requestVersionRef = useRef(0);
    const [state, setState] = useState(initialState);
    const [refreshing, setRefreshing] = useState(false);
    const [marking, setMarking] = useState(false);
    const [markError, setMarkError] = useState("");
    const [syncedInitialState, setSyncedInitialState] =
        useState(initialState);

    // A fresh server load (for example after a route refresh) replaces state.
    if (syncedInitialState !== initialState) {
        setSyncedInitialState(initialState);
        setState(initialState);
    }

    useEffect(() => {
        if (!open) return;

        const closeOnOutsidePointer = (event: PointerEvent) => {
            if (
                event.target instanceof Node &&
                !containerRef.current?.contains(event.target)
            ) {
                onClose();
            }
        };

        document.addEventListener("pointerdown", closeOnOutsidePointer);
        return () =>
            document.removeEventListener(
                "pointerdown",
                closeOnOutsidePointer,
            );
    }, [onClose, open]);

    useEffect(() => {
        if (open) panelRef.current?.focus();
    }, [open]);

    const refresh = async () => {
        const version = ++requestVersionRef.current;
        setRefreshing(true);
        setMarkError("");
        try {
            const next = await loadNotificationsAction();
            if (version === requestVersionRef.current) setState(next);
        } catch {
            if (version === requestVersionRef.current) {
                setState({
                    status: "error",
                    message: NOTIFICATIONS_ERROR_MESSAGE,
                });
            }
        } finally {
            if (version === requestVersionRef.current) setRefreshing(false);
        }
    };

    const markAllRead = async () => {
        if (marking) return;
        const version = ++requestVersionRef.current;
        setMarking(true);
        setMarkError("");
        try {
            const result = await markNotificationsSeenAction();
            if (version !== requestVersionRef.current) return;
            if (result.ok) {
                setState(result.state);
            } else {
                // Unread state is left untouched on failure.
                setMarkError(result.message);
            }
        } catch {
            if (version === requestVersionRef.current) {
                setMarkError(
                    "Notifications could not be marked as read. Please try again.",
                );
            }
        } finally {
            setMarking(false);
        }
    };

    const handleToggle = () => {
        if (!open) void refresh();
        onToggle();
    };

    const hasUnread = state.status === "ready" && state.unreadCount > 0;

    return (
        <div
            ref={containerRef}
            className="relative"
            onKeyDown={(event) => {
                // The shell closes overlays on Escape; return focus to the bell.
                if (event.key === "Escape" && open) {
                    buttonRef.current?.focus();
                }
            }}
        >
            <button
                ref={buttonRef}
                type="button"
                onClick={handleToggle}
                className="relative rounded-lg p-2 text-muted-foreground hover:bg-accent hover:text-foreground"
                aria-label={
                    hasUnread
                        ? "Notifications, unread items"
                        : "Notifications"
                }
                aria-haspopup="dialog"
                aria-expanded={open}
                aria-controls="notification-popover"
            >
                <Bell className="size-4.25" />
                {hasUnread && (
                    <span
                        aria-hidden="true"
                        className="absolute right-1.5 top-1.5 size-1.5 rounded-full bg-primary"
                    />
                )}
            </button>
            {open && (
                <div
                    id="notification-popover"
                    ref={panelRef}
                    role="dialog"
                    aria-label="Notifications"
                    tabIndex={-1}
                    className="fixed right-4 top-17 z-50 w-[min(22rem,calc(100vw-2rem))] overflow-hidden rounded-xl border border-border bg-popover shadow-xl focus:outline-none sm:absolute sm:right-0 sm:top-11 sm:w-88"
                >
                    <NotificationList
                        state={state}
                        refreshing={refreshing}
                        marking={marking}
                        markError={markError}
                        onMarkAllRead={() => void markAllRead()}
                        onNavigate={onClose}
                    />
                </div>
            )}
        </div>
    );
}
