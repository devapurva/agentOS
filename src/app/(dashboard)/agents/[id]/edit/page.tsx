import { Suspense } from "react";
import { notFound } from "next/navigation";
import { agents } from "@/features/agents/agents-data";
import { AgentPlaceholderPage } from "@/features/agents/components/agent-placeholder-page";

type EditAgentRouteProps = {
    params: Promise<{ id: string }>;
};

export default async function EditAgentRoute({
    params,
}: EditAgentRouteProps) {
    return (
        <Suspense
            fallback={
                <p className="text-sm text-muted-foreground">
                    Loading agent...
                </p>
            }
        >
            <EditAgentContent params={params} />
        </Suspense>
    );
}

async function EditAgentContent({ params }: EditAgentRouteProps) {
    const { id } = await params;
    const agent = agents.find((candidate) => candidate.id === id);
    if (!agent) notFound();

    return (
        <AgentPlaceholderPage
            title={`Edit ${agent.name}`}
            description="Agent configuration editing is planned for Day 5. No changes are saved in this preview."
            backHref={`/agents/${agent.id}`}
            backLabel={`Back to ${agent.name}`}
        />
    );
}
