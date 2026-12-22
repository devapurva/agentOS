"use client";

import { useEffect, type RefObject } from "react";
import { LogOut, Moon, Palette, Settings2, Sun } from "lucide-react";
import type { AccountIdentity } from "@/types/auth";

type AccountMenuProps = {
    identity: AccountIdentity;
    containerRef: RefObject<HTMLDivElement | null>;
    onClose: () => void;
    onSelect: (page: string) => void;
    placement?: "above" | "below";
    isDark: boolean;
    onThemeToggle: () => void;
    isLoggingOut: boolean;
    logoutError: string;
    onLogout: () => Promise<void>;
};

export function AccountMenu({
    identity,
    containerRef,
    onClose,
    onSelect,
    placement = "above",
    isDark,
    onThemeToggle,
    isLoggingOut,
    logoutError,
    onLogout,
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
            <div className="border-b border-border/70 px-2.5 pb-2.5 pt-1.5">
                <p className="truncate text-xs font-medium text-foreground">
                    {identity.displayName}
                </p>
                <p className="mt-1 truncate text-[10px] text-muted-foreground">
                    {identity.email ?? "Signed in"}
                </p>
            </div>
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
            {logoutError && (
                <p
                    role="alert"
                    className="mx-1.5 mb-1 rounded-md bg-destructive/10 px-2 py-1.5 text-[11px] leading-relaxed text-destructive"
                >
                    {logoutError}
                </p>
            )}
            <button
                type="button"
                role="menuitem"
                onClick={() => void onLogout()}
                disabled={isLoggingOut}
                className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-xs text-foreground transition hover:bg-accent disabled:cursor-not-allowed disabled:opacity-60"
            >
                <LogOut className="size-4 text-muted-foreground" />
                {isLoggingOut ? "Logging out..." : "Log out"}
            </button>
        </div>
    );
}
