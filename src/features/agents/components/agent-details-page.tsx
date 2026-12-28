"use client";

import Link from "next/link";
import { createElement } from "react";
import { useState } from "react";
import { useRouter } from "next/navigation";
import {
    ArrowLeft,
    ArrowUpRight,
    Bot,
    Check,
    ChevronRight,
    Clock3,
    Play,
    Workflow,
    X,
} from "lucide-react";
import { type Agent } from "@/features/agents/agents-data";
import { getAgentIcon } from "@/features/agents/agent-icons";
import { useAgents } from "@/features/agents/agents-context";
import {
    AgentActionsMenu,
    type AgentAction,
} from "@/features/agents/components/agent-actions-menu";
import { DeleteAgentDialog } from "@/features/agents/components/delete-agent-dialog";
import { AgentStatusBadge } from "@/features/agents/components/agent-status-badge";

type AgentDetailsPageProps = {
    agentId: string;
};

type DetailTab = "Overview" | "Executions" | "Settings";

function getErrorMessage(error: unknown) {
    return error instanceof Error ? error.message : "An unexpected error occurred.";
}

export function AgentDetailsPage({ agentId }: AgentDetailsPageProps) {
    const router = useRouter();
    const [activeTab, setActiveTab] = useState<DetailTab>("Overview");
    const [agentToDelete, setAgentToDelete] = useState<Agent | null>(null);
    const [isDeleting, setIsDeleting] = useState(false);
    const [notice, setNotice] = useState("");
    const {
        agents,
        loadStatus,
        loadError,
        retryLoad,
        isHydrationReady,
        pendingAgentIds,
        agentNotice,
        clearAgentNotice,
        deleteAgent,
        duplicateAgent,
        toggleAgentStatus,
    } = useAgents();
    const agent = agents.find((candidate) => candidate.id === agentId);

    if (loadStatus === "loading") {
        return (
            <p className="text-sm text-muted-foreground">
                Loading agent details...
            </p>
        );
    }

    if (loadStatus === "error") {
        return (
            <div
                role="alert"
                className="rounded-xl border border-destructive/30 bg-card p-5"
            >
                <h1 className="text-lg font-semibold">
                    Agent details could not be loaded.
                </h1>
                <p className="mt-2 text-sm text-muted-foreground">{loadError}</p>
                <button
                    type="button"
                    onClick={retryLoad}
                    className="mt-4 rounded-lg border border-border bg-background px-3 py-2 text-xs font-medium transition hover:bg-accent"
                >
                    Try again
                </button>
            </div>
        );
    }

    if (!agent && isDeleting) {
        return (
            <p className="text-sm text-muted-foreground" role="status">
                Returning to Agents...
            </p>
        );
    }

    if (!agent) {
        return (
            <div className="rounded-xl border border-border/80 bg-card p-5">
                <h1 className="text-lg font-semibold">Agent not available</h1>
                <p className="mt-2 text-sm text-muted-foreground">
                    This agent is not available in your Supabase workspace.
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

    const handleAction = async (action: AgentAction) => {
        if (action === "view") return;
        if (action === "edit") {
            router.push(`/agents/${agent.id}/edit`);
        } else if (action === "duplicate") {
            try {
                const duplicate = await duplicateAgent(agent.id);
                router.push(`/agents/${duplicate.id}`);
            } catch (error) {
                setNotice(
                    `Could not duplicate agent: ${getErrorMessage(error)}`,
                );
            }
        } else if (action === "toggle-status") {
            try {
                await toggleAgentStatus(agent.id);
                setNotice("");
            } catch (error) {
                setNotice(
                    `Could not update agent status: ${getErrorMessage(error)}`,
                );
            }
        } else {
            setAgentToDelete(agent);
        }
    };

    const confirmDelete = async () => {
        if (!agentToDelete || isDeleting) return;
        setIsDeleting(true);
        try {
            await deleteAgent(agentToDelete.id);
            setAgentToDelete(null);
            router.replace("/agents");
        } catch (error) {
            setIsDeleting(false);
            setNotice(`Could not delete agent: ${getErrorMessage(error)}`);
        }
    };

    const editHref = `/agents/${agent.id}/edit`;

    return (
        <div className="flex min-w-0 flex-col gap-7 pb-28 sm:gap-8 sm:pb-0">
            {(agentNotice || notice) && (
                <div
                    role="status"
                    className="flex items-center justify-between gap-3 rounded-lg border border-border bg-card px-3.5 py-2.5 text-xs text-muted-foreground"
                >
                    <span>{agentNotice || notice}</span>
                    <button
                        type="button"
                        aria-label="Dismiss message"
                        onClick={() => {
                            setNotice("");
                            clearAgentNotice();
                        }}
                        className="rounded-md p-1 hover:bg-accent"
                    >
                        <X className="size-3.5" aria-hidden="true" />
                    </button>
                </div>
            )}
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
                        {createElement(getAgentIcon(agent.iconId), {
                            className: "size-5",
                            strokeWidth: 1.8,
                            "aria-hidden": true,
                        })}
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
                <div className="flex shrink-0 items-center gap-2 self-end sm:self-auto">
                    <AgentActionsMenu
                        agentName={agent.name}
                        status={agent.status}
                        disabled={
                            !isHydrationReady ||
                            pendingAgentIds.has(agent.id)
                        }
                        onAction={handleAction}
                    />
                    <Link
                        href={`/agents/${agent.id}/playground`}
                        className="hidden h-9 w-fit shrink-0 items-center gap-2 rounded-lg bg-primary px-3 text-xs font-medium text-primary-foreground transition hover:opacity-90 sm:mt-1 sm:inline-flex"
                    >
                        <Play className="size-3.5" aria-hidden="true" />
                        Playground
                    </Link>
                    <Link
                        href={editHref}
                        className="hidden h-9 w-fit shrink-0 items-center gap-2 rounded-lg border border-border bg-card px-3 text-xs font-medium transition hover:bg-accent sm:mt-1 sm:inline-flex"
                    >
                        Edit agent
                        <ArrowUpRight
                            className="size-3.5"
                            aria-hidden="true"
                        />
                    </Link>
                </div>
            </section>

            <section
                aria-label="Agent metrics"
                className="grid gap-3 sm:grid-cols-3"
            >
                <Metric
                    label="Tasks executed"
                    value={agent.tasks > 0 ? agent.tasks.toLocaleString() : "—"}
                    icon={Workflow}
                    note="Execution metrics are not connected"
                />
                <Metric
                    label="Success rate"
                    value={agent.successRate}
                    icon={Check}
                    note="Execution metrics are not connected"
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
                <div className="flex gap-2">
                    <Link
                        href={`/agents/${agent.id}/playground`}
                        className="inline-flex h-12 flex-1 items-center justify-center gap-2 rounded-lg bg-primary px-3 text-sm font-medium text-primary-foreground transition hover:opacity-90"
                    >
                        <Play className="size-4" aria-hidden="true" />
                        Playground
                    </Link>
                    <Link
                        href={editHref}
                        className="inline-flex h-12 flex-1 items-center justify-center gap-2 rounded-lg border border-border bg-card px-3 text-sm font-medium transition hover:bg-accent"
                    >
                        Edit agent
                        <ArrowUpRight className="size-4" aria-hidden="true" />
                    </Link>
                </div>
            </div>
            {agentToDelete && (
                <DeleteAgentDialog
                    agentName={agentToDelete.name}
                    isPending={
                        isDeleting || pendingAgentIds.has(agentToDelete.id)
                    }
                    onCancel={() => setAgentToDelete(null)}
                    onConfirm={confirmDelete}
                />
            )}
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
                        value={agent.tasks > 0 ? agent.tasks.toLocaleString() : "—"}
                    />
                    <ConfigRow
                        label="Last modified"
                        value={agent.updated
                            .replace("Updated ", "")
                            .replace("Created ", "")}
                    />
                </dl>
                <p className="mt-4 rounded-lg bg-muted/60 px-3 py-2.5 text-[11px] leading-relaxed text-muted-foreground">
                    Agent configuration is saved to Supabase. Execution
                    metrics are not connected yet.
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
                        ? `${agent.history.length} executions`
                        : "Execution history is not connected"}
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
                Agent configuration is saved to Supabase. Execution controls
                are not connected yet.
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
