import { Suspense } from "react";
import { notFound } from "next/navigation";
import { agents } from "@/features/agents/agents-data";
import { AgentDetailsPage } from "@/features/agents/components/agent-details-page";

type AgentDetailsRouteProps = {
    params: Promise<{ id: string }>;
};

export default async function AgentDetailsRoute({
    params,
}: AgentDetailsRouteProps) {
    return (
        <Suspense
            fallback={
                <p className="text-sm text-muted-foreground">
                    Loading agent details...
                </p>
            }
        >
            <AgentDetailsContent params={params} />
        </Suspense>
    );
}

async function AgentDetailsContent({ params }: AgentDetailsRouteProps) {
    const { id } = await params;
    if (!agents.some((agent) => agent.id === id)) notFound();

    return <AgentDetailsPage agentId={id} />;
}
