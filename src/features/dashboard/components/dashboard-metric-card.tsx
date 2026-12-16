import { ArrowDownRight, ArrowUpRight } from "lucide-react";
import {
    formatMetricValue,
    type DashboardMetric,
} from "@/features/dashboard/dashboard-data";

type DashboardMetricCardProps = {
    metric: DashboardMetric;
};

export function DashboardMetricCard({ metric }: DashboardMetricCardProps) {
    const Icon = metric.icon;
    const TrendIcon =
        metric.trend === "positive" ? ArrowUpRight : ArrowDownRight;

    return (
        <article className="min-w-0 rounded-xl border border-border/80 bg-card p-3.5 sm:p-5">
            <div className="flex items-start justify-between gap-2">
                <h3 className="text-xs font-medium text-muted-foreground sm:text-[13px]">
                    {metric.label}
                </h3>
                <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                    <Icon className="size-4" strokeWidth={1.8} aria-hidden="true" />
                </span>
            </div>
            <div className="mt-4 flex flex-wrap items-baseline gap-x-2 gap-y-1">
                <p className="text-2xl font-semibold leading-none tracking-[-0.045em] sm:text-[26px]">
                    {formatMetricValue(metric)}
                </p>
                <span
                    className={`inline-flex items-center gap-0.5 text-[11px] font-medium ${
                        metric.trend === "negative"
                            ? "text-destructive"
                            : "text-primary"
                    }`}
                    aria-label={`${metric.change} ${metric.trend} compared with previous period`}
                >
                    <TrendIcon className="size-3.5" aria-hidden="true" />
                    {metric.change}
                </span>
            </div>
            <p className="mt-2.5 text-[11px] text-muted-foreground">
                {metric.note}
            </p>
        </article>
    );
}
