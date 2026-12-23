import { Suspense } from "react";
import { CreateAgentPage } from "@/features/agents/components/create-agent-page";
import { agentTemplates } from "@/features/templates/templates-data";

type NewAgentRouteProps = {
    searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
};

export default function NewAgentRoute({
    searchParams,
}: NewAgentRouteProps) {
    return (
        <Suspense
            fallback={
                <p className="text-sm text-muted-foreground">
                    Loading agent form...
                </p>
            }
        >
            <NewAgentContent searchParams={searchParams} />
        </Suspense>
    );
}

async function NewAgentContent({ searchParams }: NewAgentRouteProps) {
    const { template: templateId } = await searchParams;
    const template =
        typeof templateId === "string"
            ? agentTemplates.find(({ id }) => id === templateId)
            : undefined;

    return (
        <CreateAgentPage
            template={template}
            templateNotFound={templateId !== undefined && !template}
        />
    );
}
