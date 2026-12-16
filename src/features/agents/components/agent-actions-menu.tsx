"use client";

import { useEffect, useRef, useState } from "react";
import {
    ArrowUpRight,
    Bot,
    Copy,
    Ellipsis,
    Trash2,
    type LucideIcon,
} from "lucide-react";

export type AgentAction = "view" | "edit" | "duplicate" | "delete";

type AgentActionsMenuProps = {
    agentName: string;
    onAction: (action: AgentAction) => void;
};

const menuActions: {
    action: AgentAction;
    label: string;
    icon: LucideIcon;
    destructive?: boolean;
}[] = [
    { action: "view", label: "View details", icon: ArrowUpRight },
    { action: "edit", label: "Edit agent", icon: Bot },
    { action: "duplicate", label: "Duplicate", icon: Copy },
    { action: "delete", label: "Delete", icon: Trash2, destructive: true },
];

export function AgentActionsMenu({
    agentName,
    onAction,
}: AgentActionsMenuProps) {
    const [open, setOpen] = useState(false);
    const containerRef = useRef<HTMLDivElement>(null);
    const triggerRef = useRef<HTMLButtonElement>(null);

    useEffect(() => {
        if (!open) return;

        const closeOnOutsidePointer = (event: PointerEvent) => {
            if (!containerRef.current?.contains(event.target as Node)) {
                setOpen(false);
            }
        };
        const closeOnEscape = (event: KeyboardEvent) => {
            if (event.key === "Escape") {
                setOpen(false);
                triggerRef.current?.focus();
            }
        };

        document.addEventListener("pointerdown", closeOnOutsidePointer);
        document.addEventListener("keydown", closeOnEscape);
        return () => {
            document.removeEventListener("pointerdown", closeOnOutsidePointer);
            document.removeEventListener("keydown", closeOnEscape);
        };
    }, [open]);

    return (
        <div ref={containerRef} className="relative shrink-0">
            <button
                ref={triggerRef}
                type="button"
                aria-label={`Actions for ${agentName}`}
                aria-haspopup="menu"
                aria-expanded={open}
                onClick={() => setOpen((current) => !current)}
                className="flex size-8 items-center justify-center rounded-md text-muted-foreground transition hover:bg-accent hover:text-foreground"
            >
                <Ellipsis className="size-4" aria-hidden="true" />
            </button>
            {open && (
                <div
                    role="menu"
                    aria-label={`${agentName} actions`}
                    className="absolute right-0 top-9 z-30 w-44 rounded-lg border border-border bg-popover p-1 shadow-xl shadow-black/15"
                >
                    {menuActions.map(
                        ({ action, label, icon: Icon, destructive }, index) => (
                            <div key={action}>
                                {index === 3 && (
                                    <div className="my-1 border-t border-border/70" />
                                )}
                                <button
                                    type="button"
                                    role="menuitem"
                                    onClick={() => {
                                        setOpen(false);
                                        onAction(action);
                                    }}
                                    className={`flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-xs transition hover:bg-accent ${
                                        destructive
                                            ? "text-destructive"
                                            : "text-foreground"
                                    }`}
                                >
                                    <Icon
                                        className="size-3.5"
                                        aria-hidden="true"
                                    />
                                    {label}
                                </button>
                            </div>
                        ),
                    )}
                </div>
            )}
        </div>
    );
}
