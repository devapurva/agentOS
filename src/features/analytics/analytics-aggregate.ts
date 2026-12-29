import {
    ANALYTICS_MAX_ROWS,
    STALE_RUNNING_THRESHOLD_MS,
    createEmptyStatusCounts,
    generateUtcDayBuckets,
    getAnalyticsWindow,
    formatUtcDay,
    type AgentMetrics,
    type AnalyticsExecutionRow,
    type AnalyticsKpis,
    type AnalyticsParams,
    type AnalyticsSummary,
    type StatusBreakdown,
    type StatusCounts,
    type TokenUsageSummary,
} from "@/features/analytics/analytics-data";

type TimedRow = AnalyticsExecutionRow & { createdAtMs: number };

type Totals = {
    counts: StatusCounts;
    durationSumMs: number;
    durationSampleCount: number;
};

function createTotals(): Totals {
    return {
        counts: createEmptyStatusCounts(),
        durationSumMs: 0,
        durationSampleCount: 0,
    };
}

function isValidDuration(value: number | null): value is number {
    return value !== null && Number.isFinite(value) && value >= 0;
}

function isValidTokenCount(value: number | null): value is number {
    return value !== null && Number.isFinite(value) && value >= 0;
}

function addRow(totals: Totals, row: AnalyticsExecutionRow) {
    totals.counts[row.status] += 1;

    // Only finalized succeeded/failed runs have a meaningful duration. A null
    // duration is "unknown", never zero, so it is skipped rather than averaged.
    if (
        (row.status === "succeeded" || row.status === "failed") &&
        isValidDuration(row.durationMs)
    ) {
        totals.durationSumMs += row.durationMs;
        totals.durationSampleCount += 1;
    }
}

function sumCounts(counts: StatusCounts) {
    return (
        counts.succeeded +
        counts.failed +
        counts.cancelled +
        counts.pending +
        counts.running
    );
}

/** Cancelled and in-progress executions are excluded from the denominator. */
function successRate(counts: StatusCounts): number | null {
    const outcomes = counts.succeeded + counts.failed;
    return outcomes === 0 ? null : counts.succeeded / outcomes;
}

function averageDuration(totals: Totals): number | null {
    return totals.durationSampleCount === 0
        ? null
        : totals.durationSumMs / totals.durationSampleCount;
}

/**
 * Pure aggregation of execution rows into an analytics summary. It reads no
 * clock: `now` is supplied by the caller.
 *
 * - Rows outside the params' UTC window (`createdAt` < start or >= now),
 *   rows of other agents when `params.agentId` is set, and rows with an
 *   unparseable timestamp are ignored.
 * - If more than ANALYTICS_MAX_ROWS rows remain, only the newest are analysed
 *   and `truncated` is true.
 * - `running` rows older than STALE_RUNNING_THRESHOLD_MS stay in the
 *   in-progress count and are additionally counted as potentially stale.
 *   They are never treated as failed.
 */
export function aggregateExecutions(
    rows: readonly AnalyticsExecutionRow[],
    params: AnalyticsParams,
    now: Date,
): AnalyticsSummary {
    const window = getAnalyticsWindow(params.range, now);
    const startMs = window.start?.getTime() ?? Number.NEGATIVE_INFINITY;
    const endMs = window.end.getTime();
    const agentId = params.agentId?.toLowerCase();

    let matching: TimedRow[] = [];
    for (const row of rows) {
        const createdAtMs = Date.parse(row.createdAt);
        if (Number.isNaN(createdAtMs)) continue;
        if (createdAtMs < startMs || createdAtMs >= endMs) continue;
        if (agentId && row.agentId.toLowerCase() !== agentId) continue;
        matching.push({ ...row, createdAtMs });
    }

    const truncated = matching.length > ANALYTICS_MAX_ROWS;
    if (truncated) {
        matching = matching
            .sort((a, b) => b.createdAtMs - a.createdAtMs)
            .slice(0, ANALYTICS_MAX_ROWS);
    }

    const overall = createTotals();
    const byAgent = new Map<string, Totals>();
    const byDay = new Map<string, StatusCounts>();
    const staleCutoffMs = endMs - STALE_RUNNING_THRESHOLD_MS;
    let potentiallyStaleRunning = 0;
    let tokenSum = 0;
    let tokenReported = 0;
    let oldestMs = Number.POSITIVE_INFINITY;

    for (const row of matching) {
        addRow(overall, row);

        const key = row.agentId.toLowerCase();
        let agentTotals = byAgent.get(key);
        if (!agentTotals) {
            agentTotals = createTotals();
            byAgent.set(key, agentTotals);
        }
        addRow(agentTotals, row);

        const day = formatUtcDay(new Date(row.createdAtMs));
        let dayCounts = byDay.get(day);
        if (!dayCounts) {
            dayCounts = createEmptyStatusCounts();
            byDay.set(day, dayCounts);
        }
        dayCounts[row.status] += 1;

        if (row.status === "running" && row.createdAtMs < staleCutoffMs) {
            potentiallyStaleRunning += 1;
        }
        if (isValidTokenCount(row.totalTokens)) {
            tokenSum += row.totalTokens;
            tokenReported += 1;
        }
        if (row.createdAtMs < oldestMs) oldestMs = row.createdAtMs;
    }

    const total = matching.length;
    const counts = overall.counts;
    const inProgress = counts.pending + counts.running;

    const statusBreakdown: StatusBreakdown = {
        ...counts,
        inProgress,
        potentiallyStaleRunning,
        total,
    };

    const tokens: TokenUsageSummary = {
        totalTokens: tokenReported === 0 ? null : tokenSum,
        reportedCount: tokenReported,
        unreportedCount: total - tokenReported,
        coverage: total === 0 ? null : tokenReported / total,
    };

    const kpis: AnalyticsKpis = {
        total,
        ...counts,
        inProgress,
        potentiallyStaleRunning,
        terminalOutcomes: counts.succeeded + counts.failed,
        successRate: successRate(counts),
        avgDurationMs: averageDuration(overall),
        durationSampleCount: overall.durationSampleCount,
        tokens,
    };

    // Numeric ranges always show every day of the window. All time starts at
    // the oldest analysed execution, and is empty when there is none.
    const firstDay =
        window.start ??
        (Number.isFinite(oldestMs) ? new Date(oldestMs) : null);
    const daily = firstDay
        ? generateUtcDayBuckets(firstDay, window.end).map((bucket) => {
              const dayCounts = byDay.get(bucket.date);
              return dayCounts
                  ? { ...bucket, ...dayCounts, total: sumCounts(dayCounts) }
                  : bucket;
          })
        : [];

    const agents: AgentMetrics[] = Array.from(byAgent, ([id, totals]) => ({
        agentId: id,
        ...totals.counts,
        total: sumCounts(totals.counts),
        inProgress: totals.counts.pending + totals.counts.running,
        terminalOutcomes: totals.counts.succeeded + totals.counts.failed,
        successRate: successRate(totals.counts),
        avgDurationMs: averageDuration(totals),
        durationSampleCount: totals.durationSampleCount,
    })).sort(
        (a, b) =>
            b.total - a.total ||
            (a.agentId < b.agentId ? -1 : a.agentId > b.agentId ? 1 : 0),
    );

    return {
        params,
        windowStart: window.start?.toISOString() ?? null,
        windowEnd: window.end.toISOString(),
        truncated,
        rowLimit: ANALYTICS_MAX_ROWS,
        sampleSize: total,
        coveredFrom: Number.isFinite(oldestMs)
            ? new Date(oldestMs).toISOString()
            : null,
        kpis,
        statusBreakdown,
        daily,
        agents,
    };
}
