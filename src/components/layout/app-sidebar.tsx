"use client";

import {
    Activity,
    ArrowUpRight,
    Bot,
    ChevronDown,
    CircleHelp,
    Command,
    LayoutDashboard,
    Network,
    Settings2,
    Sparkles,
    Workflow,
    X,
} from "lucide-react";
import { useRef } from "react";
import { AccountMenu } from "@/components/shared/account-menu";
import type { AccountIdentity } from "@/types/auth";

type NavItem = {
    label: string;
    icon: typeof LayoutDashboard;
};

const primaryNav: NavItem[] = [
    { label: "Overview", icon: LayoutDashboard },
    { label: "Agents", icon: Bot },
    { label: "Workflows", icon: Network },
    { label: "Executions", icon: Workflow },
    { label: "Analytics", icon: Activity },
];

const manageNav: NavItem[] = [
    { label: "Templates", icon: Sparkles },
    { label: "Settings", icon: Settings2 },
];

type AppSidebarProps = {
    activePage: string;
    agentCount: number | null;
    identity: AccountIdentity;
    onNavigate: (page: string) => void;
    onClose?: () => void;
    accountOpen: boolean;
    onAccountToggle: () => void;
    onAccountClose: () => void;
    onAccountSelect: (page: string) => void;
    isDark: boolean;
    onThemeToggle: () => void;
    isLoggingOut: boolean;
    logoutError: string;
    onLogout: () => Promise<void>;
};

function BrandMark() {
    return (
        <div className="flex size-8 items-center justify-center rounded-[10px] bg-primary text-primary-foreground shadow-[0_2px_12px_rgba(120,101,245,0.25)]">
            <Command className="size-4.25" strokeWidth={2.4} />
        </div>
    );
}

export function AppSidebar({
    activePage,
    agentCount,
    identity,
    onNavigate,
    onClose,
    accountOpen,
    onAccountToggle,
    onAccountClose,
    onAccountSelect,
    isDark,
    onThemeToggle,
    isLoggingOut,
    logoutError,
    onLogout,
}: AppSidebarProps) {
    const accountContainerRef = useRef<HTMLDivElement>(null);
    const accountInitials = identity.displayName
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 2)
        .map((part) => part[0])
        .join("")
        .toUpperCase();

    const renderNavGroup = (label: string, items: NavItem[]) => (
        <section className="mb-7" aria-label={label} key={label}>
            <p className="mb-2 px-3 text-[10px] font-semibold uppercase tracking-[0.14em] text-muted-foreground/70">
                {label}
            </p>
            <div className="flex flex-col gap-1">
                {items.map(({ label: item, icon: Icon }) => {
                    const active = activePage === item;
                    return (
                        <button
                            key={item}
                            onClick={() => {
                                onNavigate(item);
                                onClose?.();
                            }}
                            aria-current={active ? "page" : undefined}
                            className={`group flex h-9 items-center gap-3 rounded-lg px-3 text-[13px] transition-colors ${active ? "bg-primary/12 font-medium text-foreground" : "text-muted-foreground hover:bg-accent hover:text-foreground"}`}
                        >
                            <Icon
                                className={`size-4.25 ${active ? "text-primary" : "text-muted-foreground group-hover:text-foreground"}`}
                                strokeWidth={1.8}
                            />
                            <span>{item}</span>
                            {item === "Agents" && agentCount !== null && (
                                <span className="ml-auto rounded-md border border-border/80 px-1.5 py-0.5 text-[10px] text-muted-foreground">
                                    {agentCount}
                                </span>
                            )}
                        </button>
                    );
                })}
            </div>
        </section>
    );

    return (
        <aside className="flex h-full min-h-0 w-62 shrink-0 flex-col overflow-y-auto border-r border-border/70 bg-sidebar px-4">
            <div className="flex h-17 items-center justify-between border-b border-border/60 px-1">
                <button
                    className="flex items-center gap-2.5"
                    onClick={() => onNavigate("Overview")}
                    aria-label="AgentOS home"
                >
                    <BrandMark />
                    <span className="text-[15px] font-semibold tracking-[-0.04em]">
                        Agent<span className="text-primary">OS</span>
                    </span>
                </button>
                {onClose && (
                    <button
                        className="rounded-md p-1.5 text-muted-foreground hover:bg-accent"
                        onClick={onClose}
                        aria-label="Close navigation"
                    >
                        <X className="size-4" />
                    </button>
                )}
            </div>
            <div className="mb-7 mt-5 flex items-center gap-2.5 rounded-lg border border-border/70 bg-card/60 px-2.5 py-2">
                <div className="flex size-7 items-center justify-center rounded-md bg-primary/15 text-[11px] font-semibold text-primary">
                    S
                </div>
                <div className="min-w-0 flex-1 text-left">
                    <p className="truncate text-xs font-medium">
                        Studio workspace
                    </p>
                    <p className="mt-0.5 text-[10px] text-muted-foreground">
                        Pro plan
                    </p>
                </div>
                <ChevronDown className="size-3.5 text-muted-foreground" />
            </div>
            {renderNavGroup("Workspace", primaryNav)}
            {renderNavGroup("Manage", manageNav)}
            <div className="mt-auto pb-4">
                <button className="mb-3 flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs text-muted-foreground transition hover:bg-accent hover:text-foreground">
                    <CircleHelp className="size-4" /> Help center
                    <ArrowUpRight className="ml-auto size-3.5" />
                </button>
                <div
                    ref={accountContainerRef}
                    className="relative border-t border-border/60 pt-3"
                >
                    {accountOpen && (
                        <AccountMenu
                            containerRef={accountContainerRef}
                            onSelect={(page) => {
                                onAccountSelect(page);
                                onClose?.();
                            }}
                            onClose={onAccountClose}
                            isDark={isDark}
                            onThemeToggle={onThemeToggle}
                            identity={identity}
                            isLoggingOut={isLoggingOut}
                            logoutError={logoutError}
                            onLogout={onLogout}
                        />
                    )}
                    <button
                        onClick={onAccountToggle}
                        aria-haspopup="menu"
                        aria-expanded={accountOpen}
                        aria-label="Open account settings"
                        className="flex w-full items-center gap-2.5 rounded-lg text-left transition hover:bg-accent/60"
                    >
                        <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-[#302d46] text-[11px] font-semibold text-[#c8c2ff]">
                            {accountInitials || "AS"}
                        </span>
                        <span className="min-w-0 flex-1">
                            <span className="block truncate text-xs font-medium">
                                {identity.displayName}
                            </span>
                            <span className="mt-0.5 block truncate text-[10px] text-muted-foreground">
                                {identity.email ?? "Signed in"}
                            </span>
                        </span>
                        <ChevronDown
                            className={`size-4 text-muted-foreground transition-transform ${accountOpen ? "rotate-180" : ""}`}
                        />
                    </button>
                </div>
            </div>
        </aside>
    );
}
