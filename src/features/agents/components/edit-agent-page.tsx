"use client";

import { useAgents } from "@/features/agents/agents-context";
import { AgentPlaceholderPage } from "@/features/agents/components/agent-placeholder-page";
import { AgentFormPage } from "@/features/agents/components/create-agent-page";

type EditAgentPageProps = {
    agentId: string;
};

export function EditAgentPage({ agentId }: EditAgentPageProps) {
    const {
        agents,
        loadStatus,
        loadError,
        retryLoad,
        isHydrationReady,
    } = useAgents();

    if (loadStatus === "loading") {
        return (
            <p className="text-sm text-muted-foreground">Loading agent...</p>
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

    if (!isHydrationReady) return null;

    const agent = agents.find((candidate) => candidate.id === agentId);
    if (!agent) {
        return (
            <AgentPlaceholderPage
                title="Agent not found"
                description="This agent is not available in your Supabase workspace."
            />
        );
    }

    return <AgentFormPage key={agent.id} mode="edit" agent={agent} />;
}
