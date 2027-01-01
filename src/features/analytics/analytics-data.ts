import {
    isUuid,
    type ExecutionStatus,
} from "@/features/executions/executions-data";

// ---------------------------------------------------------------------------
// Parameters
// ---------------------------------------------------------------------------

export const ANALYTICS_RANGES = ["7", "30", "90", "all"] as const;

export type AnalyticsRange = (typeof ANALYTICS_RANGES)[number];

export const DEFAULT_ANALYTICS_RANGE: AnalyticsRange = "7";

export type AnalyticsParams = {
    range: AnalyticsRange;
    /** Lower-case UUID of the agent to analyse. Omitted means all agents. */
    agentId?: string;
};

/**
 * Hard cap on executions analysed in one summary. When more rows match, only
 * the newest ones are analysed and the summary reports `truncated: true`.
 */
export const ANALYTICS_MAX_ROWS = 10_000;

/**
 * A `running` execution older than this is reported as potentially stale.
 *
 * The Gemini provider (src/lib/ai/providers/gemini-provider.ts) uses a 20 s
 * request timeout with a single attempt, and the AI route sets no
 * `maxDuration`. A healthy run therefore finishes, or is marked `failed`,
 * within roughly 20 s. 10 minutes is about 30x that, so a row still `running`
 * after it almost certainly lost its final update (crash or failed write).
 * The generous margin avoids mislabelling slow runs if the timeout is raised
 * later. Such rows are only labelled, never reclassified as failed.
 */
export const STALE_RUNNING_THRESHOLD_MS = 10 * 60 * 1_000;

export type AnalyticsSearchParams = Record<
    string,
    string | string[] | undefined
>;

function firstValue(value: string | string[] | undefined) {
    return Array.isArray(value) ? value[0] : value;
}

export function isAnalyticsRange(value: unknown): value is AnalyticsRange {
    return ANALYTICS_RANGES.some((range) => range === value);
}

/**
 * Parses untrusted URL search parameters. Invalid values fall back to
 * defaults (last 7 days, all agents) instead of throwing.
 */
export function parseAnalyticsParams(
    raw: AnalyticsSearchParams,
): AnalyticsParams {
    const rangeValue = firstValue(raw.range)?.trim();
    const range = isAnalyticsRange(rangeValue)
        ? rangeValue
        : DEFAULT_ANALYTICS_RANGE;

    const agentValue = firstValue(raw.agent)?.trim();
    return isUuid(agentValue)
        ? { range, agentId: agentValue.toLowerCase() }
        : { range };
}

// ---------------------------------------------------------------------------
// Input rows
// ---------------------------------------------------------------------------

/**
 * The only execution columns analytics needs. `input` and `output` are
 * deliberately absent so they can never reach the browser.
 */
export type AnalyticsExecutionRow = {
    agentId: string;
    status: ExecutionStatus;
    /** Null until the execution is finalized. */
    durationMs: number | null;
    /** Null when the provider did not report usage. */
    totalTokens: number | null;
    /** ISO timestamp. */
    createdAt: string;
};

// ---------------------------------------------------------------------------
// Result types
// ---------------------------------------------------------------------------

/** One count per database status. Cancelled is never folded into failed. */
export type StatusCounts = {
    succeeded: number;
    failed: number;
    cancelled: number;
    pending: number;
    running: number;
};

export type StatusBreakdown = StatusCounts & {
    /** pending + running. Includes potentially stale running executions. */
    inProgress: number;
    /** Running executions older than STALE_RUNNING_THRESHOLD_MS. Subset of `running`. */
    potentiallyStaleRunning: number;
    total: number;
};

export type DailyBucket = StatusCounts & {
    /** UTC calendar day, YYYY-MM-DD. */
    date: string;
    total: number;
};

export type TokenUsageSummary = {
    /** Sum over executions that reported usage, or null if none did. */
    totalTokens: number | null;
    /** Executions with a reported token count. */
    reportedCount: number;
    /** Executions without one. These are never counted as zero tokens. */
    unreportedCount: number;
    /** reportedCount / total executions (0..1), or null with no executions. */
    coverage: number | null;
};

export type AnalyticsKpis = {
    total: number;
    succeeded: number;
    failed: number;
    cancelled: number;
    pending: number;
    running: number;
    inProgress: number;
    potentiallyStaleRunning: number;
    /** succeeded + failed: the executions that count towards the success rate. */
    terminalOutcomes: number;
    /** succeeded / (succeeded + failed) as a 0..1 fraction; null if no outcomes. */
    successRate: number | null;
    /** Mean duration of succeeded/failed executions with a duration; else null. */
    avgDurationMs: number | null;
    /** Executions that contributed to avgDurationMs. */
    durationSampleCount: number;
    tokens: TokenUsageSummary;
};

export type AgentMetrics = StatusCounts & {
    agentId: string;
    total: number;
    inProgress: number;
    terminalOutcomes: number;
    successRate: number | null;
    avgDurationMs: number | null;
    durationSampleCount: number;
};

export type AnalyticsSummary = {
    params: AnalyticsParams;
    /** Inclusive lower bound (ISO) of the UTC window; null for all time. */
    windowStart: string | null;
    /** Exclusive upper bound (ISO): the moment the summary was computed. */
    windowEnd: string;
    /** True when more rows matched than ANALYTICS_MAX_ROWS. */
    truncated: boolean;
    rowLimit: number;
    /** Executions actually analysed. Equals kpis.total. */
    sampleSize: number;
    /** Oldest analysed execution (ISO), or null when there are none. */
    coveredFrom: string | null;
    kpis: AnalyticsKpis;
    statusBreakdown: StatusBreakdown;
    daily: DailyBucket[];
    /** Sorted by total descending, then agent ID for a stable order. */
    agents: AgentMetrics[];
};

// ---------------------------------------------------------------------------
// UTC date helpers
// ---------------------------------------------------------------------------

const MS_PER_DAY = 86_400_000;

export function startOfUtcDay(date: Date): Date {
    return new Date(
        Date.UTC(
            date.getUTCFullYear(),
            date.getUTCMonth(),
            date.getUTCDate(),
        ),
    );
}

export function addUtcDays(date: Date, days: number): Date {
    return new Date(date.getTime() + days * MS_PER_DAY);
}

/** UTC calendar day of a date as YYYY-MM-DD. */
export function formatUtcDay(date: Date): string {
    return date.toISOString().slice(0, 10);
}

export type AnalyticsWindow = {
    /** Inclusive start; null for all time (no lower bound). */
    start: Date | null;
    /** Exclusive end: `now`. */
    end: Date;
};

/**
 * 7, 30 and 90 mean that many UTC calendar days including today, starting at
 * 00:00:00.000Z of the first day. The upper boundary is `now` (exclusive).
 * "all" has no lower bound.
 */
export function getAnalyticsWindow(
    range: AnalyticsRange,
    now: Date,
): AnalyticsWindow {
    if (range === "all") return { start: null, end: now };
    return {
        start: addUtcDays(startOfUtcDay(now), -(Number(range) - 1)),
        end: now,
    };
}

export function createEmptyStatusCounts(): StatusCounts {
    return { succeeded: 0, failed: 0, cancelled: 0, pending: 0, running: 0 };
}

/**
 * Zero-filled buckets for every UTC day from `firstDay` to `lastDay`,
 * inclusive and in ascending order. Both are normalised to UTC midnight.
 */
export function generateUtcDayBuckets(
    firstDay: Date,
    lastDay: Date,
): DailyBucket[] {
    const buckets: DailyBucket[] = [];
    const last = startOfUtcDay(lastDay).getTime();

    for (
        let day = startOfUtcDay(firstDay);
        day.getTime() <= last;
        day = addUtcDays(day, 1)
    ) {
        buckets.push({
            date: formatUtcDay(day),
            total: 0,
            ...createEmptyStatusCounts(),
        });
    }

    return buckets;
}

// ---------------------------------------------------------------------------
// URLs
// ---------------------------------------------------------------------------

const ANALYTICS_PATH = "/analytics";

/**
 * Builds the analytics URL for the given params. Defaults (last 7 days, all
 * agents) are omitted, and the agent is dropped unless it is a valid UUID, so
 * the URL always round-trips through parseAnalyticsParams.
 */
export function buildAnalyticsHref(params: AnalyticsParams): string {
    const searchParams = new URLSearchParams();
    if (params.range !== DEFAULT_ANALYTICS_RANGE) {
        searchParams.set("range", params.range);
    }
    if (isUuid(params.agentId)) {
        searchParams.set("agent", params.agentId.toLowerCase());
    }

    const queryString = searchParams.toString();
    return queryString ? `${ANALYTICS_PATH}?${queryString}` : ANALYTICS_PATH;
}
