import { Suspense } from "react";
import { WorkflowsPage } from "@/features/workflows/components/workflows-page";

export default function WorkflowsRoute() {
    return (
        <Suspense
            fallback={
                <p className="py-8 text-sm text-muted-foreground" role="status">
                    Loading workflows...
                </p>
            }
        >
            <WorkflowsPage />
        </Suspense>
    );
}
