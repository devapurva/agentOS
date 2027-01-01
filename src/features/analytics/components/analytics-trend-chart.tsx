import type { DailyBucket } from "@/features/analytics/analytics-data";
import {
    analyticsStatusColors,
    analyticsStatusLabels,
    analyticsStatusOrder,
    buildTrendPoints,
    chooseTrendGranularity,
    formatCount,
    type TrendGranularity,
    type TrendPoint,
} from "@/features/analytics/analytics-format";

const granularityLabels: Record<TrendGranularity, string> = {
    day: "Daily",
    week: "Weekly (Mon–Sun)",
    month: "Monthly",
};

function describePoint(point: TrendPoint) {
    if (point.total === 0) return `${point.title}: no executions`;
    const parts = analyticsStatusOrder
        .filter((status) => point[status] > 0)
        .map(
            (status) =>
                `${formatCount(point[status])} ${analyticsStatusLabels[status].toLowerCase()}`,
        );
    return `${point.title}: ${formatCount(point.total)} ${point.total === 1 ? "execution" : "executions"} (${parts.join(", ")})`;
}

function tooltipPosition(index: number, count: number) {
    if (count > 6 && index < count / 3) return "left-0";
    if (count > 6 && index >= (count * 2) / 3) return "right-0";
    return "left-1/2 -translate-x-1/2";
}

export function AnalyticsTrendChart({
    daily,
}: {
    daily: readonly DailyBucket[];
}) {
    const granularity = chooseTrendGranularity(daily.length);
    const points = buildTrendPoints(daily, granularity);
    const max = Math.max(0, ...points.map((point) => point.total));
    const middle = points[Math.floor((points.length - 1) / 2)];
    const ticks = max >= 4 ? [max, Math.round(max / 2), 0] : [max, 0];

    return (
        <section
            aria-labelledby="analytics-trend-title"
            className="min-w-0 rounded-xl border border-border/80 bg-card"
        >
            <div className="px-4 pt-5 sm:px-5">
                <h2
                    id="analytics-trend-title"
                    className="text-[15px] font-semibold tracking-[-0.02em]"
                >
                    Execution trend
                </h2>
                <p className="mt-1 text-xs text-muted-foreground">
                    {granularityLabels[granularity]} executions by status · UTC
                </p>
            </div>

            {points.length === 0 || max === 0 ? (
                <p className="px-4 py-10 text-center text-xs text-muted-foreground sm:px-5">
                    No executions to chart in this period.
                </p>
            ) : (
                <div className="px-4 pb-4 pt-5 sm:px-5">
                    <div className="flex gap-2">
                        <div
                            className="relative h-48 w-9 shrink-0 text-right text-[10px] text-muted-foreground"
                            aria-hidden="true"
                        >
                            {ticks.map((tick) => (
                                <span
                                    key={tick}
                                    className="absolute right-0 -translate-y-1/2"
                                    style={{
                                        top: `${(1 - tick / max) * 100}%`,
                                    }}
                                >
                                    {formatCount(tick)}
                                </span>
                            ))}
                        </div>
                        <div className="relative h-48 min-w-0 flex-1 border-b border-border">
                            {ticks.map((tick) => (
                                <span
                                    key={tick}
                                    aria-hidden="true"
                                    className="absolute inset-x-0 border-t border-dashed border-border/70"
                                    style={{
                                        top: `${(1 - tick / max) * 100}%`,
                                    }}
                                />
                            ))}
                            <ul
                                className="absolute inset-0 flex items-end gap-px"
                                aria-label="Executions per period"
                            >
                                {points.map((point, index) => (
                                    <li
                                        key={point.start}
                                        tabIndex={0}
                                        aria-label={describePoint(point)}
                                        className="group relative flex h-full min-w-0 flex-1 items-end rounded-sm outline-none focus:bg-accent/70 hover:bg-accent/50"
                                    >
                                        {point.total > 0 && (
                                            <div
                                                className="flex w-full flex-col-reverse overflow-hidden rounded-t-[2px]"
                                                style={{
                                                    height: `${(point.total / max) * 100}%`,
                                                    minHeight: "2px",
                                                }}
                                            >
                                                {analyticsStatusOrder.map(
                                                    (status) =>
                                                        point[status] > 0 && (
                                                            <span
                                                                key={status}
                                                                className={
                                                                    analyticsStatusColors[
                                                                        status
                                                                    ]
                                                                }
                                                                style={{
                                                                    height: `${(point[status] / point.total) * 100}%`,
                                                                    minHeight:
                                                                        "1px",
                                                                }}
                                                            />
                                                        ),
                                                )}
                                            </div>
                                        )}
                                        <div
                                            role="presentation"
                                            className={`pointer-events-none absolute bottom-full z-10 mb-2 hidden w-max max-w-52 rounded-lg border border-border bg-popover px-3 py-2 text-[11px] leading-snug text-popover-foreground shadow-md group-hover:block group-focus:block ${tooltipPosition(index, points.length)}`}
                                        >
                                            <p className="font-medium">
                                                {point.title}
                                            </p>
                                            <p className="text-muted-foreground">
                                                {point.total === 0
                                                    ? "No executions"
                                                    : `${formatCount(point.total)} ${point.total === 1 ? "execution" : "executions"}`}
                                            </p>
                                            {analyticsStatusOrder
                                                .filter(
                                                    (status) =>
                                                        point[status] > 0,
                                                )
                                                .map((status) => (
                                                    <p
                                                        key={status}
                                                        className="flex items-center gap-1.5"
                                                    >
                                                        <span
                                                            aria-hidden="true"
                                                            className={`size-2 rounded-full ${analyticsStatusColors[status]}`}
                                                        />
                                                        {
                                                            analyticsStatusLabels[
                                                                status
                                                            ]
                                                        }
                                                        :{" "}
                                                        {formatCount(
                                                            point[status],
                                                        )}
                                                    </p>
                                                ))}
                                        </div>
                                    </li>
                                ))}
                            </ul>
                        </div>
                    </div>
                    <div
                        className="ml-11 mt-2 flex justify-between gap-2 text-[10px] text-muted-foreground"
                        aria-hidden="true"
                    >
                        <span>{points[0].label}</span>
                        {points.length > 2 && <span>{middle.label}</span>}
                        {points.length > 1 && (
                            <span>{points[points.length - 1].label}</span>
                        )}
                    </div>
                    <ul
                        className="mt-4 flex flex-wrap items-center justify-center gap-x-4 gap-y-1.5 text-[11px] text-muted-foreground"
                        aria-label="Chart legend"
                    >
                        {analyticsStatusOrder.map((status) => (
                            <li
                                key={status}
                                className="inline-flex items-center gap-1.5"
                            >
                                <span
                                    aria-hidden="true"
                                    className={`size-2 rounded-full ${analyticsStatusColors[status]}`}
                                />
                                {analyticsStatusLabels[status]}
                            </li>
                        ))}
                    </ul>
                </div>
            )}
        </section>
    );
}
