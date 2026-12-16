"use client";

import { useEffect, type RefObject } from "react";
import { LogOut, Moon, Palette, Settings2, Sun } from "lucide-react";

type AccountMenuProps = {
    containerRef: RefObject<HTMLDivElement | null>;
    onClose: () => void;
    onSelect: (page: string) => void;
    placement?: "above" | "below";
    isDark: boolean;
    onThemeToggle: () => void;
};

export function AccountMenu({
    containerRef,
    onClose,
    onSelect,
    placement = "above",
    isDark,
    onThemeToggle,
}: AccountMenuProps) {
    useEffect(() => {
        if (!containerRef.current?.getClientRects().length) return;

        const closeOnOutsidePointer = (event: PointerEvent) => {
            const container = containerRef.current;
            if (!container?.getClientRects().length) return;

            if (
                event.target instanceof Node &&
                !container.contains(event.target)
            ) {
                onClose();
            }
        };

        document.addEventListener("pointerdown", closeOnOutsidePointer);
        window.addEventListener("resize", onClose);
        return () => {
            document.removeEventListener("pointerdown", closeOnOutsidePointer);
            window.removeEventListener("resize", onClose);
        };
    }, [containerRef, onClose]);

    const selectItem = (page: string) => {
        onSelect(page);
        onClose();
    };

    return (
        <div
            role="menu"
            aria-label="Account settings"
            className={`absolute right-0 z-30 max-h-[calc(100dvh-5rem)] w-56 max-w-[calc(100vw-1rem)] overflow-y-auto rounded-xl border border-border bg-popover p-1.5 shadow-xl shadow-black/25 ${placement === "below" ? "top-full mt-2" : "bottom-full mb-2"}`}
        >
            <button
                type="button"
                role="menuitem"
                onClick={() => selectItem("Personalization")}
                className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-xs text-foreground transition hover:bg-accent"
            >
                <Palette className="size-4 text-muted-foreground" />{" "}
                Personalization
            </button>
            <button
                type="button"
                role="menuitem"
                onClick={() => selectItem("Settings")}
                className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-xs text-foreground transition hover:bg-accent"
            >
                <Settings2 className="size-4 text-muted-foreground" /> Settings
            </button>
            <button
                type="button"
                role="menuitem"
                onClick={() => {
                    onThemeToggle();
                    onClose();
                }}
                className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-xs text-foreground transition hover:bg-accent"
            >
                {isDark ? (
                    <Sun className="size-4 text-muted-foreground" />
                ) : (
                    <Moon className="size-4 text-muted-foreground" />
                )}
                Switch to {isDark ? "light" : "dark"} mode
            </button>
            <div className="my-1 border-t border-border/70" />
            <button
                type="button"
                role="menuitem"
                disabled
                title="Available when authentication is configured"
                className="flex w-full cursor-not-allowed items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-xs text-muted-foreground opacity-60"
            >
                <LogOut className="size-4" /> Log out
                <span className="sr-only">
                    Unavailable until authentication is configured
                </span>
            </button>
        </div>
    );
}
