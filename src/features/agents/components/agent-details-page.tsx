"use client";

import Link from "next/link";
import { useState } from "react";
import {
    ArrowLeft,
    ArrowUpRight,
    Bot,
    Check,
    ChevronRight,
    Clock3,
    Workflow,
} from "lucide-react";
import { type Agent } from "@/features/agents/agents-data";
import { useAgents } from "@/features/agents/agents-context";
import { AgentStatusBadge } from "@/features/agents/components/agent-status-badge";

type AgentDetailsPageProps = {
    agentId: string;
};

type DetailTab = "Overview" | "Executions" | "Settings";

export function AgentDetailsPage({ agentId }: AgentDetailsPageProps) {
    const [activeTab, setActiveTab] = useState<DetailTab>("Overview");
    const { agents } = useAgents();
    const agent = agents.find((candidate) => candidate.id === agentId);

    if (!agent) {
        return (
            <div className="rounded-xl border border-border/80 bg-card p-5">
                <h1 className="text-lg font-semibold">Agent not available</h1>
                <p className="mt-2 text-sm text-muted-foreground">
                    This agent is not in the current session. Session-only
                    agents are cleared when the workspace is refreshed.
                </p>
                <Link
                    href="/agents"
                    className="mt-4 inline-flex text-xs font-medium text-primary hover:underline"
                >
                    Back to Agents
                </Link>
            </div>
        );
    }

    const Icon = agent.icon;
    const editHref = `/agents/${agent.id}/edit`;

    return (
        <div className="flex min-w-0 flex-col gap-7 pb-28 sm:gap-8 sm:pb-0">
            <nav
                aria-label="Breadcrumb"
                className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground"
            >
                <Link
                    href="/agents"
                    className="inline-flex shrink-0 items-center gap-1.5 transition hover:text-foreground"
                >
                    <ArrowLeft className="size-3.5" aria-hidden="true" />
                    Agents
                </Link>
                <ChevronRight className="size-3 shrink-0" aria-hidden="true" />
                <span className="truncate text-foreground">{agent.name}</span>
            </nav>

            <section className="flex flex-col gap-5 sm:flex-row sm:items-start sm:justify-between">
                <div className="flex min-w-0 items-start gap-4">
                    <span className="flex size-12 shrink-0 items-center justify-center rounded-xl border border-border/80 bg-card text-primary">
                        <Icon
                            className="size-5"
                            strokeWidth={1.8}
                            aria-hidden="true"
                        />
                    </span>
                    <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2.5">
                            <h1 className="text-balance text-[25px] font-semibold tracking-[-0.04em] sm:text-[30px]">
                                {agent.name}
                            </h1>
                            <AgentStatusBadge status={agent.status} />
                        </div>
                        <p className="mt-2 max-w-2xl text-sm leading-relaxed text-muted-foreground">
                            {agent.description}
                        </p>
                        <p className="mt-2 text-xs text-muted-foreground">
                            {agent.provider}
                            <span className="px-1.5 text-border">/</span>
                            {agent.model}
                        </p>
                    </div>
                </div>
                <Link
                    href={editHref}
                    className="hidden h-9 w-fit shrink-0 items-center gap-2 rounded-lg border border-border bg-card px-3 text-xs font-medium transition hover:bg-accent sm:inline-flex sm:mt-1"
                >
                    Edit agent
                    <ArrowUpRight className="size-3.5" aria-hidden="true" />
                </Link>
            </section>

            <section
                aria-label="Agent metrics"
                className="grid gap-3 sm:grid-cols-3"
            >
                <Metric
                    label="Tasks executed"
                    value={agent.tasks.toLocaleString()}
                    icon={Workflow}
                    note="All time"
                />
                <Metric
                    label="Success rate"
                    value={agent.successRate}
                    icon={Check}
                    note="Successful executions"
                />
                <Metric
                    label="Last active"
                    value={agent.lastActive}
                    icon={Clock3}
                    note={agent.updated}
                />
            </section>

            <section>
                <div
                    className="flex gap-5 border-b border-border/80"
                    role="tablist"
                    aria-label="Agent details"
                >
                    {(
                        ["Overview", "Executions", "Settings"] as const
                    ).map((tab) => (
                        <button
                            key={tab}
                            id={`agent-tab-${tab.toLowerCase()}`}
                            type="button"
                            role="tab"
                            aria-selected={activeTab === tab}
                            aria-controls="agent-tab-panel"
                            onClick={() => setActiveTab(tab)}
                            className={`relative -mb-px border-b-2 px-0.5 pb-3 text-xs font-medium transition ${
                                activeTab === tab
                                    ? "border-primary text-foreground"
                                    : "border-transparent text-muted-foreground hover:text-foreground"
                            }`}
                        >
                            {tab}
                        </button>
                    ))}
                </div>
                <div
                    id="agent-tab-panel"
                    role="tabpanel"
                    aria-labelledby={`agent-tab-${activeTab.toLowerCase()}`}
                    className="pt-5"
                >
                    {activeTab === "Overview" ? (
                        <Overview agent={agent} />
                    ) : activeTab === "Executions" ? (
                        <Executions agent={agent} />
                    ) : (
                        <Settings agent={agent} />
                    )}
                </div>
            </section>
            <div
                className="fixed inset-x-0 bottom-0 z-30 border-t border-border bg-background/95 px-4 pt-3 backdrop-blur sm:hidden"
                style={{
                    paddingBottom: "calc(0.75rem + env(safe-area-inset-bottom))",
                }}
            >
                <Link
                    href={editHref}
                    className="inline-flex h-12 w-full items-center justify-center gap-2 rounded-lg border border-border bg-card px-4 text-sm font-medium transition hover:bg-accent"
                >
                    Edit agent
                    <ArrowUpRight className="size-4" aria-hidden="true" />
                </Link>
            </div>
        </div>
    );
}

function Metric({
    label,
    value,
    icon: Icon,
    note,
}: {
    label: string;
    value: string;
    icon: typeof Bot;
    note: string;
}) {
    return (
        <article className="min-w-0 rounded-xl border border-border/80 bg-card p-4 sm:p-5">
            <div className="flex items-center justify-between gap-3">
                <p className="text-xs font-medium text-muted-foreground">
                    {label}
                </p>
                <Icon
                    className="size-4 shrink-0 text-muted-foreground"
                    aria-hidden="true"
                />
            </div>
            <p className="mt-4 truncate text-[24px] font-semibold tracking-[-0.04em]">
                {value}
            </p>
            <p className="mt-1.5 truncate text-[11px] text-muted-foreground">
                {note}
            </p>
        </article>
    );
}

function Overview({ agent }: { agent: Agent }) {
    return (
        <div className="grid min-w-0 gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)]">
            <section className="min-w-0 rounded-xl border border-border/80 bg-card p-4 sm:p-5">
                <div className="flex items-center justify-between gap-3">
                    <div>
                        <h2 className="text-sm font-semibold">Configuration</h2>
                        <p className="mt-1 text-xs text-muted-foreground">
                            Current agent setup summary
                        </p>
                    </div>
                    <Bot
                        className="size-4 shrink-0 text-muted-foreground"
                        aria-hidden="true"
                    />
                </div>
                <dl className="mt-5 divide-y divide-border/70">
                    <ConfigRow label="Model" value={agent.model} />
                    <ConfigRow label="Provider" value={agent.provider} />
                    <ConfigRow label="Status" value={agent.status} />
                    {agent.configuration && (
                        <ConfigRow
                            label="Category"
                            value={agent.configuration.category}
                        />
                    )}
                    <ConfigRow
                        label="Tasks completed"
                        value={agent.tasks.toLocaleString()}
                    />
                    <ConfigRow
                        label="Last modified"
                        value={agent.updated
                            .replace("Updated ", "")
                            .replace("Created ", "")}
                    />
                </dl>
                <p className="mt-4 rounded-lg bg-muted/60 px-3 py-2.5 text-[11px] leading-relaxed text-muted-foreground">
                    Configuration details are illustrative mock data.
                </p>
            </section>
            <section className="min-w-0 rounded-xl border border-border/80 bg-card p-4 sm:p-5">
                <div>
                    <h2 className="text-sm font-semibold">Recent activity</h2>
                    <p className="mt-1 text-xs text-muted-foreground">
                        Latest executions for this agent
                    </p>
                </div>
                {agent.history.length > 0 ? (
                    <div className="mt-4 flex flex-col divide-y divide-border/70">
                        {agent.history.slice(0, 3).map((execution) => (
                            <div
                                key={`${execution.title}-${execution.date}`}
                                className="flex min-w-0 items-start gap-3 py-3 first:pt-1"
                            >
                                <span
                                    className={`mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg ${
                                        execution.result === "Succeeded"
                                            ? "bg-primary/10 text-primary"
                                            : "bg-destructive/10 text-destructive"
                                    }`}
                                >
                                    {execution.result === "Succeeded" ? (
                                        <Check
                                            className="size-3.5"
                                            aria-hidden="true"
                                        />
                                    ) : (
                                        <span aria-hidden="true">!</span>
                                    )}
                                </span>
                                <div className="min-w-0 flex-1">
                                    <p className="truncate text-xs font-medium">
                                        {execution.title}
                                    </p>
                                    <p className="mt-1 text-[10px] text-muted-foreground">
                                        {execution.date}
                                        <span className="px-1 text-border">
                                            ·
                                        </span>
                                        {execution.duration}
                                    </p>
                                </div>
                                <span
                                    className={`shrink-0 text-[10px] ${
                                        execution.result === "Succeeded"
                                            ? "text-primary"
                                            : "text-destructive"
                                    }`}
                                >
                                    {execution.result}
                                </span>
                            </div>
                        ))}
                    </div>
                ) : (
                    <div className="flex min-h-40 flex-col items-center justify-center px-4 text-center">
                        <span className="flex size-9 items-center justify-center rounded-lg border border-border bg-background text-muted-foreground">
                            <Clock3
                                className="size-4"
                                aria-hidden="true"
                            />
                        </span>
                        <h3 className="mt-3 text-xs font-medium">
                            No executions yet
                        </h3>
                        <p className="mt-1 max-w-xs text-[11px] leading-relaxed text-muted-foreground">
                            When this agent runs a task, its recent activity
                            will appear here.
                        </p>
                    </div>
                )}
            </section>
        </div>
    );
}

function Executions({ agent }: { agent: Agent }) {
    return (
        <section className="rounded-xl border border-border/80 bg-card p-5">
            <h2 className="text-sm font-semibold">Executions</h2>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                Execution history and run-level details are a presentational
                placeholder.
            </p>
            <div className="mt-5 rounded-lg border border-dashed border-border bg-background/50 px-4 py-8 text-center">
                <Workflow
                    className="mx-auto size-5 text-muted-foreground"
                    aria-hidden="true"
                />
                <p className="mt-2 text-xs font-medium">
                    {agent.history.length
                        ? `${agent.history.length} sample executions`
                        : "No execution history"}
                </p>
                <p className="mt-1 text-[11px] text-muted-foreground">
                    Execution monitoring is not connected.
                </p>
            </div>
        </section>
    );
}

function Settings({ agent }: { agent: Agent }) {
    return (
        <section className="min-w-0 rounded-xl border border-border/80 bg-card p-5">
            <h2 className="text-sm font-semibold">Settings</h2>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                Agent configuration controls are a Day 5 placeholder and are
                not connected to a backend.
            </p>
            <dl className="mt-5 divide-y divide-border/70">
                <ConfigRow label="Agent name" value={agent.name} />
                <ConfigRow label="Description" value={agent.description} />
                <ConfigRow label="Model provider" value={agent.provider} />
                <ConfigRow label="Model" value={agent.model} />
            </dl>
        </section>
    );
}

function ConfigRow({ label, value }: { label: string; value: string }) {
    return (
        <div className="flex min-w-0 flex-col gap-1.5 py-3 first:pt-0 last:pb-0 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
            <dt className="shrink-0 text-xs text-muted-foreground">{label}</dt>
            <dd className="max-w-full break-words text-xs font-medium sm:max-w-[65%] sm:text-right">
                {value}
            </dd>
        </div>
    );
}
