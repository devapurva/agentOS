import { Suspense } from "react";
import { ExecutionsPage } from "@/features/executions/components/executions-page";
import type { ExecutionSearchParams } from "@/features/executions/executions-data";

type ExecutionsRouteProps = {
    searchParams: Promise<ExecutionSearchParams>;
};

export default function ExecutionsRoute({
    searchParams,
}: ExecutionsRouteProps) {
    return (
        <Suspense
            fallback={
                <p className="py-8 text-sm text-muted-foreground" role="status">
                    Loading execution history...
                </p>
            }
        >
            <ExecutionsPage searchParams={searchParams} />
        </Suspense>
    );
}
