"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Filter, Plus, X } from "lucide-react";
import {
    type Agent,
    type AgentStatusFilter,
} from "@/features/agents/agents-data";
import { useAgents } from "@/features/agents/agents-context";
import { AgentCard } from "@/features/agents/components/agent-card";
import { type AgentAction } from "@/features/agents/components/agent-actions-menu";
import { AgentEmptyState } from "@/features/agents/components/agent-empty-state";
import { AgentFilters } from "@/features/agents/components/agent-filters";
import { DeleteAgentDialog } from "@/features/agents/components/delete-agent-dialog";

export function AgentsPage() {
    const router = useRouter();
    const {
        agents,
        loadStatus,
        loadError,
        retryLoad,
        isHydrationReady,
        isCreating,
        pendingAgentIds,
        agentNotice,
        clearAgentNotice,
        deleteAgent,
        duplicateAgent,
        toggleAgentStatus,
    } = useAgents();
    const [query, setQuery] = useState("");
    const [status, setStatus] = useState<AgentStatusFilter>("All");
    const [notice, setNotice] = useState("");
    const [agentToDelete, setAgentToDelete] = useState<Agent | null>(null);
    const [isDeleting, setIsDeleting] = useState(false);

    const filteredAgents = useMemo(() => {
        const normalizedQuery = query.trim().toLowerCase();
        return agents.filter((agent) => {
            const matchesStatus =
                status === "All" || agent.status === status;
            const matchesQuery =
                normalizedQuery.length === 0 ||
                `${agent.name} ${agent.description}`
                    .toLowerCase()
                    .includes(normalizedQuery);
            return matchesStatus && matchesQuery;
        });
    }, [agents, query, status]);

    const clearFilters = () => {
        setQuery("");
        setStatus("All");
    };

    const handleAction = async (action: AgentAction, agent: Agent) => {
        if (action === "view") {
            router.push(`/agents/${agent.id}`);
        } else if (action === "edit") {
            router.push(`/agents/${agent.id}/edit`);
        } else if (action === "duplicate") {
            try {
                const duplicate = await duplicateAgent(agent.id);
                setNotice("");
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
            setNotice("");
        } catch (error) {
            setNotice(`Could not delete agent: ${getErrorMessage(error)}`);
        } finally {
            setIsDeleting(false);
        }
    };

    return (
        <div className="flex min-w-0 flex-col gap-5 sm:gap-8">
            <section className="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-x-3 gap-y-1 sm:gap-x-4 sm:gap-y-2">
                <p className="col-span-2 row-start-1 mb-1.5 text-xs font-medium text-primary sm:mb-2">
                    Workspace / Agents
                </p>
                <h1 className="col-start-1 row-start-2 text-balance text-[26px] font-semibold tracking-[-0.045em] sm:text-[32px]">
                    Agents
                </h1>
                <p className="col-span-2 row-start-3 mt-1 text-[13px] leading-snug text-muted-foreground sm:col-span-1 sm:mt-2 sm:text-sm sm:leading-relaxed">
                    Create, organize, and monitor your AI agents.
                </p>
                <CreateAgentButton
                    onClick={() => router.push("/agents/new")}
                    disabled={!isHydrationReady || isCreating}
                    className="col-start-2 row-start-2 sm:row-start-3"
                />
            </section>

            {loadStatus !== "signed-out" && (notice || agentNotice) && (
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

            {loadStatus !== "signed-out" && (
                <AgentFilters
                    query={query}
                    status={status}
                    onQueryChange={setQuery}
                    onStatusChange={setStatus}
                    onClear={clearFilters}
                />
            )}

            <section aria-label="Agent list" aria-live="polite">
                {loadStatus === "signed-out" && (
                    <div
                        role="status"
                        className="rounded-xl border border-border/80 bg-card p-5"
                    >
                        <p className="text-sm font-medium">
                            Your session is unavailable.
                        </p>
                        <p className="mt-1 text-xs text-muted-foreground">
                            Sign in again to view your agents.
                        </p>
                        <Link
                            href="/login"
                            className="mt-4 inline-flex rounded-lg border border-border bg-background px-3 py-2 text-xs font-medium transition hover:bg-accent"
                        >
                            Go to sign in
                        </Link>
                    </div>
                )}
                {loadStatus === "loading" && (
                    <p className="py-8 text-sm text-muted-foreground" role="status">
                        Loading your agents...
                    </p>
                )}
                {loadStatus === "error" && (
                    <div
                        role="alert"
                        className="rounded-xl border border-destructive/30 bg-card p-5"
                    >
                        <p className="text-sm font-medium">
                            Your agents could not be loaded.
                        </p>
                        <p className="mt-1 text-xs text-muted-foreground">
                            {loadError}
                        </p>
                        <button
                            type="button"
                            onClick={retryLoad}
                            className="mt-4 rounded-lg border border-border bg-background px-3 py-2 text-xs font-medium transition hover:bg-accent"
                        >
                            Try again
                        </button>
                    </div>
                )}
                {loadStatus !== "signed-out" && isHydrationReady && (
                    <>
                        <div className="mb-3 flex items-center justify-between gap-3">
                            <p className="text-xs text-muted-foreground">
                                {filteredAgents.length}{" "}
                                {filteredAgents.length === 1
                                    ? "agent"
                                    : "agents"}
                            </p>
                            {status !== "All" && (
                                <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-card px-2.5 py-1 text-[10px] text-foreground">
                                    <Filter
                                        className="size-3 text-primary"
                                        aria-hidden="true"
                                    />
                                    {status}
                                    <button
                                        type="button"
                                        aria-label="Remove status filter"
                                        onClick={() => setStatus("All")}
                                        className="ml-1 rounded-full hover:text-primary"
                                    >
                                        <X
                                            className="size-3"
                                            aria-hidden="true"
                                        />
                                    </button>
                                </span>
                            )}
                        </div>
                        {filteredAgents.length > 0 ? (
                            <div className="grid min-w-0 gap-3 sm:grid-cols-2 xl:grid-cols-3">
                                {filteredAgents.map((agent) => (
                                    <AgentCard
                                        key={agent.id}
                                        agent={agent}
                                        onAction={handleAction}
                                        actionsDisabled={
                                            !isHydrationReady ||
                                            pendingAgentIds.has(agent.id)
                                        }
                                    />
                                ))}
                            </div>
                        ) : (
                            <AgentEmptyState
                                isEmpty={agents.length === 0}
                                onClear={clearFilters}
                                onCreate={() => router.push("/agents/new")}
                            />
                        )}
                    </>
                )}
            </section>
            {isHydrationReady &&
                agentToDelete &&
                agents.some((agent) => agent.id === agentToDelete.id) && (
                    <DeleteAgentDialog
                        agentName={agentToDelete.name}
                        isPending={isDeleting}
                        onCancel={() => setAgentToDelete(null)}
                        onConfirm={confirmDelete}
                    />
                )}
        </div>
    );
}

function CreateAgentButton({
    onClick,
    className,
    disabled,
}: {
    onClick: () => void;
    className: string;
    disabled: boolean;
}) {
    return (
        <button
            type="button"
            onClick={onClick}
            disabled={disabled}
            className={`inline-flex h-10 min-h-10 w-fit shrink-0 items-center justify-center gap-2 rounded-lg bg-primary px-3.5 text-xs font-medium text-primary-foreground transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50 sm:h-9 sm:min-h-0 ${className}`}
        >
            <Plus className="size-4" aria-hidden="true" />
            Create Agent
        </button>
    );
}

function getErrorMessage(error: unknown) {
    return error instanceof Error ? error.message : "An unexpected error occurred.";
}
