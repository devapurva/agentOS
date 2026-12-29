import { Suspense } from "react";
import { WorkflowBuilderPage } from "@/features/workflows/components/workflow-builder-page";

type WorkflowBuilderRouteProps = {
    params: Promise<{ id: string }>;
};

export default function WorkflowBuilderRoute({
    params,
}: WorkflowBuilderRouteProps) {
    return (
        <Suspense
            fallback={
                <p className="py-8 text-sm text-muted-foreground" role="status">
                    Loading workflow...
                </p>
            }
        >
            <WorkflowBuilderContent params={params} />
        </Suspense>
    );
}

async function WorkflowBuilderContent({ params }: WorkflowBuilderRouteProps) {
    const { id } = await params;
    return <WorkflowBuilderPage id={id} />;
}
