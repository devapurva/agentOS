import { Suspense } from "react";
import type { AnalyticsSearchParams } from "@/features/analytics/analytics-data";
import { AnalyticsPage } from "@/features/analytics/components/analytics-page";
import { AnalyticsSkeleton } from "@/features/analytics/components/analytics-states";

type AnalyticsRouteProps = {
    searchParams: Promise<AnalyticsSearchParams>;
};

export default function AnalyticsRoute({ searchParams }: AnalyticsRouteProps) {
    return (
        <Suspense fallback={<AnalyticsSkeleton />}>
            <AnalyticsPage searchParams={searchParams} />
        </Suspense>
    );
}
