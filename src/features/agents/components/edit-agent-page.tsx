"use client";

import { useAgents } from "@/features/agents/agents-context";
import { AgentPlaceholderPage } from "@/features/agents/components/agent-placeholder-page";
import { AgentFormPage } from "@/features/agents/components/create-agent-page";

type EditAgentPageProps = {
    agentId: string;
};

export function EditAgentPage({ agentId }: EditAgentPageProps) {
    const { agents, isHydrationReady } = useAgents();

    if (!isHydrationReady) {
        return (
            <p className="text-sm text-muted-foreground">Loading agent...</p>
        );
    }

    const agent = agents.find((candidate) => candidate.id === agentId);
    if (!agent) {
        return (
            <AgentPlaceholderPage
                title="Agent not found"
                description="This agent does not exist in the saved agent list for this browser."
            />
        );
    }

    return <AgentFormPage key={agent.id} mode="edit" agent={agent} />;
}
