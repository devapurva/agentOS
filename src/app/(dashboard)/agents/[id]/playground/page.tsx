import { Suspense } from "react";
import { AgentPlaygroundPage } from "@/features/agents/components/agent-playground-page";

type AgentPlaygroundRouteProps = {
    params: Promise<{ id: string }>;
};

export default async function AgentPlaygroundRoute({
    params,
}: AgentPlaygroundRouteProps) {
    return (
        <Suspense
            fallback={
                <p className="text-sm text-muted-foreground" role="status">
                    Loading Playground...
                </p>
            }
        >
            <AgentPlaygroundContent params={params} />
        </Suspense>
    );
}

async function AgentPlaygroundContent({
    params,
}: AgentPlaygroundRouteProps) {
    const { id } = await params;
    return <AgentPlaygroundPage key={id} agentId={id} />;
}
