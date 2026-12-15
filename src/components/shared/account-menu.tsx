"use client";

import { LogOut, Moon, Palette, Settings2, Sun } from "lucide-react";

type AccountMenuProps = {
    onSelect: (page: string) => void;
    placement?: "above" | "below";
    isDark: boolean;
    onThemeToggle: () => void;
};

export function AccountMenu({
    onSelect,
    placement = "above",
    isDark,
    onThemeToggle,
}: AccountMenuProps) {
    return (
        <div
            role="menu"
            aria-label="Account settings"
            className={`absolute right-0 z-30 w-56 rounded-xl border border-border bg-popover p-1.5 shadow-xl shadow-black/25 ${placement === "below" ? "top-full mt-2" : "bottom-full mb-2"}`}
        >
            <button
                role="menuitem"
                onClick={() => onSelect("Personalization")}
                className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-xs text-foreground transition hover:bg-accent"
            >
                <Palette className="size-4 text-muted-foreground" />{" "}
                Personalization
            </button>
            <button
                role="menuitem"
                onClick={() => onSelect("Settings")}
                className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-xs text-foreground transition hover:bg-accent"
            >
                <Settings2 className="size-4 text-muted-foreground" /> Settings
            </button>
            <button
                role="menuitem"
                onClick={onThemeToggle}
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
                role="menuitem"
                onClick={() => onSelect("Log out")}
                className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-xs text-destructive transition hover:bg-accent"
            >
                <LogOut className="size-4" /> Log out
            </button>
        </div>
    );
}
