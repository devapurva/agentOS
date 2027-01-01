import Link from "next/link";
import { Info, TriangleAlert } from "lucide-react";
import {
    STALE_RUNNING_THRESHOLD_MS,
    type AnalyticsSummary,
} from "@/features/analytics/analytics-data";
import { formatCount } from "@/features/analytics/analytics-format";
import { formatExecutionDate } from "@/features/executions/executions-format";

const staleMinutes = STALE_RUNNING_THRESHOLD_MS / 60_000;

export function AnalyticsNotices({ summary }: { summary: AnalyticsSummary }) {
    const stale = summary.statusBreakdown.potentiallyStaleRunning;

    if (!summary.truncated && stale === 0) return null;

    return (
        <div className="flex flex-col gap-3">
            {summary.truncated && (
                <div
                    role="status"
                    className="flex items-start gap-3 rounded-xl border border-border bg-card p-4 text-xs"
                >
                    <TriangleAlert
                        className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                        aria-hidden="true"
                    />
                    <div>
                        <p className="font-medium">
                            Results limited to the most recent{" "}
                            {formatCount(summary.rowLimit)} executions
                        </p>
                        <p className="mt-1 leading-relaxed text-muted-foreground">
                            {summary.coveredFrom
                                ? `Only executions since ${formatExecutionDate(summary.coveredFrom, "UTC")} UTC are included. `
                                : ""}
                            Older executions in this period are not counted, so
                            totals, rates and averages are partial. Choose a
                            shorter range or a single agent for complete
                            figures.
                        </p>
                    </div>
                </div>
            )}
            {stale > 0 && (
                <div
                    role="status"
                    className="flex items-start gap-3 rounded-xl border border-border bg-card p-4 text-xs"
                >
                    <Info
                        className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                        aria-hidden="true"
                    />
                    <div>
                        <p className="font-medium">
                            {formatCount(stale)} running{" "}
                            {stale === 1 ? "execution" : "executions"} may be
                            stale
                        </p>
                        <p className="mt-1 leading-relaxed text-muted-foreground">
                            {stale === 1 ? "It has" : "They have"} been running
                            for more than {staleMinutes} minutes, longer than a
                            normal run. {stale === 1 ? "It is" : "They are"}{" "}
                            still counted as in progress, not failed, and{" "}
                            {stale === 1 ? "was" : "were"} left out of the
                            success rate and average duration. Review{" "}
                            {stale === 1 ? "it" : "them"} on the{" "}
                            <Link
                                href="/executions?status=running"
                                className="font-medium text-foreground underline underline-offset-2"
                            >
                                Executions page
                            </Link>
                            .
                        </p>
                    </div>
                </div>
            )}
        </div>
    );
}
