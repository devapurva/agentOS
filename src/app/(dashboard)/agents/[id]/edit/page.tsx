import { Suspense } from "react";
import { EditAgentPage } from "@/features/agents/components/edit-agent-page";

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
    return <EditAgentPage agentId={id} />;
}
