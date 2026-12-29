import { AnalyticsAgentPerformance } from "@/features/analytics/components/analytics-agent-performance";
import { AnalyticsFilters } from "@/features/analytics/components/analytics-filters";
import { AnalyticsNotices } from "@/features/analytics/components/analytics-notices";
import { AnalyticsStatusBreakdown } from "@/features/analytics/components/analytics-status-breakdown";
import { AnalyticsSummaryCards } from "@/features/analytics/components/analytics-summary-cards";
import { AnalyticsTokenUsage } from "@/features/analytics/components/analytics-token-usage";
import { AnalyticsTrendChart } from "@/features/analytics/components/analytics-trend-chart";
import { AnalyticsEmptyState } from "@/features/analytics/components/analytics-states";
import {
    type AnalyticsParams,
    type AnalyticsRange,
} from "@/features/analytics/analytics-data";
import type { AnalyticsResult } from "@/features/analytics/analytics-repository";
import { formatExecutionDate } from "@/features/executions/executions-format";

const rangeDescriptions: Record<AnalyticsRange, string> = {
    "7": "the last 7 days",
    "30": "the last 30 days",
    "90": "the last 90 days",
    all: "all time",
};

export function AnalyticsHeader({
    params,
    selectedAgentName,
}: {
    params: AnalyticsParams;
    selectedAgentName?: string;
}) {
    return (
        <>
            <section>
                <p className="mb-1.5 text-xs font-medium text-primary sm:mb-2">
                    Workspace / Analytics
                </p>
                <h1 className="text-balance text-[26px] font-semibold tracking-[-0.045em] sm:text-[32px]">
                    Analytics
                </h1>
                <p className="mt-1 text-[13px] leading-snug text-muted-foreground sm:mt-2 sm:text-sm sm:leading-relaxed">
                    How your agents are performing, based on your execution
                    history.
                </p>
            </section>
            <AnalyticsFilters
                params={params}
                selectedAgentName={selectedAgentName}
            />
        </>
    );
}

/** Pure presentation of a loaded analytics result. */
export function AnalyticsView({
    result,
    params,
}: {
    result: AnalyticsResult;
    params: AnalyticsParams;
}) {
    const { summary, agentDetails } = result;
    const selectedAgentName = params.agentId
        ? agentDetails[params.agentId]?.name
        : undefined;
    const isEmpty = summary.kpis.total === 0;

    return (
        <div className="flex min-w-0 flex-col gap-5 sm:gap-8">
            <AnalyticsHeader
                params={params}
                selectedAgentName={selectedAgentName}
            />

            {isEmpty ? (
                <AnalyticsEmptyState params={params} />
            ) : (
                <>
                    <p className="-mt-2 text-[11px] text-muted-foreground sm:-mt-4">
                        Showing {rangeDescriptions[params.range]}
                        {summary.coveredFrom && params.range === "all"
                            ? `, since ${formatExecutionDate(summary.coveredFrom, "UTC")} UTC`
                            : ""}
                        . Dates and day boundaries are in UTC.
                    </p>
                    <AnalyticsNotices summary={summary} />
                    <AnalyticsSummaryCards kpis={summary.kpis} />
                    <AnalyticsTrendChart daily={summary.daily} />
                    <section
                        aria-label="Status and token usage"
                        className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]"
                    >
                        <AnalyticsStatusBreakdown
                            breakdown={summary.statusBreakdown}
                        />
                        <AnalyticsTokenUsage tokens={summary.kpis.tokens} />
                    </section>
                    <AnalyticsAgentPerformance
                        agents={summary.agents}
                        agentDetails={agentDetails}
                        params={params}
                    />
                </>
            )}
        </div>
    );
}
