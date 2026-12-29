import type { DailyBucket, StatusCounts } from "@/features/analytics/analytics-data";

/** Display order, bottom to top in stacked bars. */
export const analyticsStatusOrder = [
    "succeeded",
    "failed",
    "cancelled",
    "running",
    "pending",
] as const satisfies readonly (keyof StatusCounts)[];

export const analyticsStatusLabels: Record<keyof StatusCounts, string> = {
    succeeded: "Succeeded",
    failed: "Failed",
    cancelled: "Cancelled",
    running: "Running",
    pending: "Pending",
};

/** Tailwind classes. Colour is never the only cue: labels and counts are always shown. */
export const analyticsStatusColors: Record<keyof StatusCounts, string> = {
    succeeded: "bg-primary",
    failed: "bg-destructive",
    cancelled: "bg-muted-foreground/55",
    running: "bg-primary/50",
    pending: "bg-muted-foreground/20",
};

export function formatCount(value: number): string {
    return new Intl.NumberFormat("en-US").format(value);
}

/** Formats a 0..1 fraction as a percentage. Null (no data) is an em dash. */
export function formatRate(rate: number | null): string {
    if (rate === null || !Number.isFinite(rate)) return "—";
    return `${Math.round(rate * 1000) / 10}%`;
}

/** Formats a 0..1 share as a whole-number percentage for labels. */
export function formatShare(count: number, total: number): string {
    if (total <= 0) return "0%";
    return `${Math.round((count / total) * 100)}%`;
}

// ---------------------------------------------------------------------------
// Trend grouping (presentation only)
// ---------------------------------------------------------------------------

export type TrendGranularity = "day" | "week" | "month";

export type TrendPoint = StatusCounts & {
    /** First UTC day covered, YYYY-MM-DD. */
    start: string;
    /** Last UTC day covered, YYYY-MM-DD. */
    end: string;
    total: number;
    /** Short axis label. */
    label: string;
    /** Longer tooltip / accessible label. */
    title: string;
};

const MAX_DAILY_POINTS = 92;
const MAX_WEEKLY_POINTS = 110;

const monthDay = new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
});
const monthYear = new Intl.DateTimeFormat("en-US", {
    month: "short",
    year: "numeric",
    timeZone: "UTC",
});
const fullDate = new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
});

function parseDay(day: string) {
    return new Date(`${day}T00:00:00.000Z`);
}

export function chooseTrendGranularity(dayCount: number): TrendGranularity {
    if (dayCount <= MAX_DAILY_POINTS) return "day";
    return dayCount <= MAX_WEEKLY_POINTS * 7 ? "week" : "month";
}

function groupKey(day: string, granularity: TrendGranularity): string {
    if (granularity === "day") return day;
    if (granularity === "month") return day.slice(0, 7);

    // Weeks start on Monday (UTC).
    const date = parseDay(day);
    const offset = (date.getUTCDay() + 6) % 7;
    date.setUTCDate(date.getUTCDate() - offset);
    return date.toISOString().slice(0, 10);
}

/**
 * Sums the existing daily buckets into display points. Long ranges would
 * otherwise draw hundreds of unreadable bars, so they are grouped by week or
 * month. Nothing is added, estimated or smoothed: every count is a sum of
 * real daily counts, and empty days stay as zeros.
 */
export function buildTrendPoints(
    daily: readonly DailyBucket[],
    granularity: TrendGranularity = chooseTrendGranularity(daily.length),
): TrendPoint[] {
    const groups = new Map<string, DailyBucket[]>();
    for (const bucket of daily) {
        const key = groupKey(bucket.date, granularity);
        const group = groups.get(key);
        if (group) group.push(bucket);
        else groups.set(key, [bucket]);
    }

    return Array.from(groups.values(), (days) => {
        const first = days[0].date;
        const last = days[days.length - 1].date;
        const sums = days.reduce(
            (acc, day) => ({
                succeeded: acc.succeeded + day.succeeded,
                failed: acc.failed + day.failed,
                cancelled: acc.cancelled + day.cancelled,
                running: acc.running + day.running,
                pending: acc.pending + day.pending,
                total: acc.total + day.total,
            }),
            {
                succeeded: 0,
                failed: 0,
                cancelled: 0,
                running: 0,
                pending: 0,
                total: 0,
            },
        );

        const firstDate = parseDay(first);
        const label =
            granularity === "month"
                ? monthYear.format(firstDate)
                : monthDay.format(firstDate);
        const title =
            granularity === "day"
                ? fullDate.format(firstDate)
                : granularity === "month"
                  ? monthYear.format(firstDate)
                  : `${monthDay.format(firstDate)} – ${fullDate.format(parseDay(last))}`;

        return { ...sums, start: first, end: last, label, title };
    });
}
