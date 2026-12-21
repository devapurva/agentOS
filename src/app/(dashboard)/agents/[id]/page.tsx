import { Suspense } from "react";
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
    return <AgentDetailsPage agentId={id} />;
}
