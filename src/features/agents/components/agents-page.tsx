"use client";

import { useMemo, useState } from "react";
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
        isHydrationReady,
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

    const handleAction = (action: AgentAction, agent: Agent) => {
        if (action === "view") {
            router.push(`/agents/${agent.id}`);
        } else if (action === "edit") {
            router.push(`/agents/${agent.id}/edit`);
        } else if (action === "duplicate") {
            const result = duplicateAgent(agent.id);
            if (result.status === "not-found") {
                setNotice("This agent is no longer available to duplicate.");
                return;
            }
            setNotice("");
            router.push(`/agents/${result.agent.id}`);
        } else if (action === "toggle-status") {
            const result = toggleAgentStatus(agent.id);
            if (result.status === "not-found") {
                setNotice("This agent is no longer available to update.");
            } else {
                setNotice("");
            }
        } else {
            setAgentToDelete(agent);
        }
    };

    const confirmDelete = () => {
        if (!agentToDelete) return;
        const result = deleteAgent(agentToDelete.id);
        setAgentToDelete(null);
        setNotice(
            result.status === "not-found"
                ? "This agent is no longer available to delete."
                : "",
        );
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
                    className="col-start-2 row-start-2 sm:row-start-3"
                />
            </section>

            {(notice || agentNotice) && (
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

            <AgentFilters
                query={query}
                status={status}
                onQueryChange={setQuery}
                onStatusChange={setStatus}
                onClear={clearFilters}
            />

            <section aria-label="Agent list" aria-live="polite">
                <div className="mb-3 flex items-center justify-between gap-3">
                    <p className="text-xs text-muted-foreground">
                        {filteredAgents.length}{" "}
                        {filteredAgents.length === 1 ? "agent" : "agents"}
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
                                actionsDisabled={!isHydrationReady}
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
            </section>
            {agentToDelete && (
                <DeleteAgentDialog
                    agentName={agentToDelete.name}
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
}: {
    onClick: () => void;
    className: string;
}) {
    return (
        <button
            type="button"
            onClick={onClick}
            className={`inline-flex h-10 min-h-10 w-fit shrink-0 items-center justify-center gap-2 rounded-lg bg-primary px-3.5 text-xs font-medium text-primary-foreground transition hover:brightness-110 sm:h-9 sm:min-h-0 ${className}`}
        >
            <Plus className="size-4" aria-hidden="true" />
            Create Agent
        </button>
    );
}
