"use client";

import { Bell } from "lucide-react";

type NotificationPopoverProps = {
    open: boolean;
    onToggle: () => void;
};

export function NotificationPopover({
    open,
    onToggle,
}: NotificationPopoverProps) {
    return (
        <div className="relative">
            <button
                onClick={onToggle}
                className="relative rounded-lg p-2 text-muted-foreground hover:bg-accent hover:text-foreground"
                aria-label="Notifications"
                aria-expanded={open}
            >
                <Bell className="size-4.25" />
                <span className="absolute right-1.5 top-1.5 size-1.5 rounded-full bg-primary" />
            </button>
            {open && (
                <div
                    role="status"
                    className="absolute right-0 top-11 z-20 w-64 rounded-xl border border-border bg-popover p-4 shadow-xl"
                >
                    <p className="text-sm font-medium">
                        You&apos;re all caught up
                    </p>
                    <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                        Agent activity and workspace updates will show up here.
                    </p>
                </div>
            )}
        </div>
    );
}
