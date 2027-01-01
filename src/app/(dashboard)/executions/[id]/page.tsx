import { Suspense } from "react";
import { ExecutionDetailsPage } from "@/features/executions/components/execution-details-page";
import type { ExecutionSearchParams } from "@/features/executions/executions-data";

type ExecutionDetailsRouteProps = {
    params: Promise<{ id: string }>;
    searchParams: Promise<ExecutionSearchParams>;
};

export default function ExecutionDetailsRoute({
    params,
    searchParams,
}: ExecutionDetailsRouteProps) {
    return (
        <Suspense
            fallback={
                <p className="py-8 text-sm text-muted-foreground" role="status">
                    Loading execution details...
                </p>
            }
        >
            <ExecutionDetailsContent
                params={params}
                searchParams={searchParams}
            />
        </Suspense>
    );
}

async function ExecutionDetailsContent({
    params,
    searchParams,
}: ExecutionDetailsRouteProps) {
    const [{ id }, query] = await Promise.all([params, searchParams]);
    return (
        <ExecutionDetailsPage id={id} returnToParam={query.returnTo} />
    );
}
