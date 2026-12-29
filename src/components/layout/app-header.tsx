"use client";

import { useRef } from "react";
import { Menu, Search } from "lucide-react";
import { AccountMenu } from "@/components/shared/account-menu";
import { NotificationPopover } from "@/components/shared/notification-popover";
import type { NotificationState } from "@/features/activity/notifications-data";
import type { AccountIdentity } from "@/types/auth";

type AppHeaderProps = {
    activePage: string;
    identity: AccountIdentity;
    notifications: NotificationState;
    mobileNavigationOpen: boolean;
    onOpenMobileNavigation: () => void;
    searchOpen: boolean;
    onToggleSearch: () => void;
    noticeOpen: boolean;
    onToggleNotice: () => void;
    onCloseNotice: () => void;
    accountOpen: boolean;
    onToggleAccount: () => void;
    onCloseAccount: () => void;
    onAccountSelect: (page: string) => void;
    isDark: boolean;
    onThemeToggle: () => void;
    isLoggingOut: boolean;
    logoutError: string;
    onLogout: () => Promise<void>;
};

export function AppHeader({
    activePage,
    identity,
    notifications,
    mobileNavigationOpen,
    onOpenMobileNavigation,
    searchOpen,
    onToggleSearch,
    noticeOpen,
    onToggleNotice,
    onCloseNotice,
    accountOpen,
    onToggleAccount,
    onCloseAccount,
    onAccountSelect,
    isDark,
    onThemeToggle,
    isLoggingOut,
    logoutError,
    onLogout,
}: AppHeaderProps) {
    const accountContainerRef = useRef<HTMLDivElement>(null);
    const accountInitials = identity.displayName
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 2)
        .map((part) => part[0])
        .join("")
        .toUpperCase();

    return (
        <header className="flex h-17 items-center justify-between border-b border-border/70 px-4 sm:px-7 lg:px-10">
            <div className="flex items-center gap-3">
                <button
                    type="button"
                    className="rounded-md p-2 text-muted-foreground hover:bg-accent md:hidden"
                    onClick={onOpenMobileNavigation}
                    aria-label="Open navigation"
                    aria-expanded={mobileNavigationOpen}
                >
                    <Menu className="size-5" />
                </button>
                <div className="flex items-center gap-2 text-xs text-muted-foreground">
                    <span className="hidden sm:inline">Workspace</span>
                    <span className="hidden text-border sm:inline">/</span>
                    <span className="font-medium text-foreground">
                        {activePage}
                    </span>
                </div>
            </div>
            <div className="flex items-center gap-2 sm:gap-3">
                <button
                    type="button"
                    onClick={onToggleSearch}
                    className="flex h-8 items-center gap-2 rounded-lg border border-border/80 bg-card/50 px-2.5 text-xs text-muted-foreground transition hover:border-border hover:text-foreground"
                    aria-label="Search"
                    aria-expanded={searchOpen}
                >
                    <Search className="size-3.5" />
                    <span className="hidden sm:inline">Search</span>
                    <kbd className="hidden rounded border border-border px-1 py-0.5 font-mono text-[9px] sm:inline">
                        ⌘ K
                    </kbd>
                </button>
                <NotificationPopover
                    key={identity.userId ?? "signed-out"}
                    initialState={notifications}
                    open={noticeOpen}
                    onToggle={onToggleNotice}
                    onClose={onCloseNotice}
                />
                <div ref={accountContainerRef} className="relative">
                    {accountOpen && (
                        <AccountMenu
                            placement="below"
                            containerRef={accountContainerRef}
                            onClose={onCloseAccount}
                            onSelect={onAccountSelect}
                            isDark={isDark}
                            onThemeToggle={onThemeToggle}
                            identity={identity}
                            isLoggingOut={isLoggingOut}
                            logoutError={logoutError}
                            onLogout={onLogout}
                        />
                    )}
                    <button
                        type="button"
                        onClick={onToggleAccount}
                        aria-haspopup="menu"
                        aria-expanded={accountOpen}
                        aria-label="Open account settings"
                        className="flex size-8 items-center justify-center rounded-full bg-[#302d46] text-[11px] font-semibold text-[#c8c2ff] transition hover:ring-2 hover:ring-primary/40"
                    >
                        {accountInitials || "AS"}
                    </button>
                </div>
            </div>
        </header>
    );
}
