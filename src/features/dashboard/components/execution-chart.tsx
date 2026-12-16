"use client";

import { useMemo, useState } from "react";
import {
    getExecutionTrend,
    type TimeRange,
} from "@/features/dashboard/dashboard-data";

const ranges: TimeRange[] = [7, 30, 90];
const chartWidth = 760;
const chartHeight = 220;
const chartPadding = { top: 12, right: 12, bottom: 30, left: 40 };

export function ExecutionChart() {
    const [range, setRange] = useState<TimeRange>(7);
    const data = useMemo(() => getExecutionTrend(range), [range]);
    const plotWidth = chartWidth - chartPadding.left - chartPadding.right;
    const plotHeight = chartHeight - chartPadding.top - chartPadding.bottom;
    const maxValue =
        Math.ceil(
            Math.max(...data.map((point) => point.successful)) / 50,
        ) * 50;
    const points = data.map((point, index) => ({
        ...point,
        x:
            chartPadding.left +
            (index / Math.max(data.length - 1, 1)) * plotWidth,
        successfulY:
            chartPadding.top +
            (1 - point.successful / maxValue) * plotHeight,
        failedY:
            chartPadding.top + (1 - point.failed / maxValue) * plotHeight,
    }));
    const successfulLine = points
        .map((point) => `${point.x},${point.successfulY}`)
        .join(" ");
    const failedLine = points
        .map((point) => `${point.x},${point.failedY}`)
        .join(" ");
    const successfulArea = [
        `${points[0].x},${chartHeight - chartPadding.bottom}`,
        ...points.map((point) => `${point.x},${point.successfulY}`),
        `${points[points.length - 1].x},${chartHeight - chartPadding.bottom}`,
    ].join(" ");

    return (
        <section
            aria-labelledby="execution-overview-title"
            className="min-w-0 rounded-xl border border-border/80 bg-card"
        >
            <div className="flex flex-col gap-3 px-4 pt-5 sm:flex-row sm:items-start sm:justify-between sm:px-5">
                <div>
                    <h2
                        id="execution-overview-title"
                        className="text-[15px] font-semibold tracking-[-0.02em]"
                    >
                        Execution Overview
                    </h2>
                    <p className="mt-1 text-xs text-muted-foreground">
                        Monitor task execution over time.
                    </p>
                </div>
                <div
                    className="flex w-fit shrink-0 items-center gap-1 rounded-lg border border-border/80 bg-background p-1"
                    role="group"
                    aria-label="Execution time range"
                >
                    {ranges.map((days) => (
                        <button
                            key={days}
                            type="button"
                            onClick={() => setRange(days)}
                            aria-pressed={range === days}
                            className={`rounded-md px-2 py-1.5 text-[10px] font-medium transition sm:px-2.5 ${
                                range === days
                                    ? "bg-accent text-foreground"
                                    : "text-muted-foreground hover:text-foreground"
                            }`}
                        >
                            {days} days
                        </button>
                    ))}
                </div>
            </div>
            <div className="px-2 pb-4 pt-3 sm:px-4">
                <svg
                    viewBox={`0 0 ${chartWidth} ${chartHeight}`}
                    preserveAspectRatio="none"
                    className="block h-[210px] w-full overflow-visible"
                    role="img"
                    aria-label={`Successful and failed agent executions over the last ${range} days`}
                >
                    {[0, 1, 2, 3].map((line) => {
                        const y =
                            chartPadding.top + (plotHeight / 3) * line;
                        const value = Math.round(maxValue * (1 - line / 3));
                        return (
                            <g key={line}>
                                <line
                                    x1={chartPadding.left}
                                    x2={chartWidth - chartPadding.right}
                                    y1={y}
                                    y2={y}
                                    stroke="var(--border)"
                                    strokeDasharray="3 5"
                                />
                                <text
                                    x={chartPadding.left - 8}
                                    y={y + 4}
                                    textAnchor="end"
                                    fill="var(--muted-foreground)"
                                    fontSize="10"
                                >
                                    {value}
                                </text>
                            </g>
                        );
                    })}
                    <polygon
                        points={successfulArea}
                        fill="var(--primary)"
                        fillOpacity="0.12"
                    />
                    <polyline
                        points={successfulLine}
                        fill="none"
                        stroke="var(--primary)"
                        strokeWidth="2.5"
                        strokeLinejoin="round"
                        strokeLinecap="round"
                    />
                    <polyline
                        points={failedLine}
                        fill="none"
                        stroke="var(--destructive)"
                        strokeWidth="2"
                        strokeLinejoin="round"
                        strokeLinecap="round"
                    />
                    {[0, 1, 2, 3, 4].map((tick) => {
                        const pointIndex = Math.round(
                            (tick * (points.length - 1)) / 4,
                        );
                        const point = points[pointIndex];
                        return (
                            <text
                                key={`${tick}-${point.label}`}
                                x={point.x}
                                y={chartHeight - 6}
                                textAnchor={
                                    tick === 0
                                        ? "start"
                                        : tick === 4
                                          ? "end"
                                          : "middle"
                                }
                                fill="var(--muted-foreground)"
                                fontSize="10"
                            >
                                {point.label}
                            </text>
                        );
                    })}
                </svg>
                <div className="mt-1 flex items-center justify-center gap-5 text-[11px] text-muted-foreground">
                    <span className="inline-flex items-center gap-2">
                        <span
                            className="size-2 rounded-full bg-primary"
                            aria-hidden="true"
                        />
                        Successful
                    </span>
                    <span className="inline-flex items-center gap-2">
                        <span
                            className="size-2 rounded-full bg-destructive"
                            aria-hidden="true"
                        />
                        Failed
                    </span>
                </div>
            </div>
        </section>
    );
}
