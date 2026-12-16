"use client";

import { useEffect, useRef } from "react";
import { Bell } from "lucide-react";

type NotificationPopoverProps = {
    open: boolean;
    onToggle: () => void;
    onClose: () => void;
};

export function NotificationPopover({
    open,
    onToggle,
    onClose,
}: NotificationPopoverProps) {
    const containerRef = useRef<HTMLDivElement>(null);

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

    return (
        <div ref={containerRef} className="relative">
            <button
                type="button"
                onClick={onToggle}
                className="relative rounded-lg p-2 text-muted-foreground hover:bg-accent hover:text-foreground"
                aria-label="Notifications"
                aria-expanded={open}
                aria-controls="notification-popover"
            >
                <Bell className="size-4.25" />
                <span className="absolute right-1.5 top-1.5 size-1.5 rounded-full bg-primary" />
            </button>
            {open && (
                <div
                    id="notification-popover"
                    role="status"
                    className="fixed right-4 top-17 z-50 w-[min(16rem,calc(100vw-2rem))] rounded-xl border border-border bg-popover p-4 shadow-xl sm:absolute sm:right-0 sm:top-11 sm:w-64"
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
