import {
    AlertCircle,
    Check,
    Coins,
    Percent,
    Timer,
    Workflow,
    type LucideIcon,
} from "lucide-react";
import type { AnalyticsKpis } from "@/features/analytics/analytics-data";
import {
    formatCount,
    formatRate,
    formatShare,
} from "@/features/analytics/analytics-format";
import { formatExecutionDuration } from "@/features/executions/executions-format";

type Card = {
    label: string;
    /** Null means "no data"; shown as an explicit unavailable state. */
    value: string | null;
    unavailable?: string;
    note: string;
    icon: LucideIcon;
};

function plural(count: number, singular: string, pluralForm = `${singular}s`) {
    return `${formatCount(count)} ${count === 1 ? singular : pluralForm}`;
}

function buildCards(kpis: AnalyticsKpis): Card[] {
    const { tokens } = kpis;

    return [
        {
            label: "Total executions",
            value: formatCount(kpis.total),
            note: `${formatCount(kpis.inProgress)} in progress · ${formatCount(kpis.cancelled)} cancelled`,
            icon: Workflow,
        },
        {
            label: "Successful",
            value: formatCount(kpis.succeeded),
            note: `${formatShare(kpis.succeeded, kpis.total)} of all executions`,
            icon: Check,
        },
        {
            label: "Failed",
            value: formatCount(kpis.failed),
            note: `${formatShare(kpis.failed, kpis.total)} of all executions`,
            icon: AlertCircle,
        },
        {
            label: "Success rate",
            value: kpis.successRate === null ? null : formatRate(kpis.successRate),
            unavailable: "No completed runs",
            note:
                kpis.terminalOutcomes === 0
                    ? "Needs at least one succeeded or failed run"
                    : `Of ${plural(kpis.terminalOutcomes, "completed run")}; excludes cancelled and in-progress`,
            icon: Percent,
        },
        {
            label: "Average duration",
            value:
                kpis.avgDurationMs === null
                    ? null
                    : formatExecutionDuration(kpis.avgDurationMs),
            unavailable: "Not recorded",
            note:
                kpis.durationSampleCount === 0
                    ? "No completed run has a recorded duration"
                    : `Mean of ${plural(kpis.durationSampleCount, "completed run")} with a duration`,
            icon: Timer,
        },
        {
            label: "Reported tokens",
            value:
                tokens.totalTokens === null
                    ? null
                    : `${formatCount(tokens.totalTokens)} tokens`,
            unavailable: "Not reported",
            note:
                tokens.reportedCount === 0
                    ? "No execution reported token usage"
                    : `${formatCount(tokens.reportedCount)} of ${plural(kpis.total, "execution")} reported usage`,
            icon: Coins,
        },
    ];
}

export function AnalyticsSummaryCards({ kpis }: { kpis: AnalyticsKpis }) {
    return (
        <section
            aria-label="Analytics summary"
            className="grid grid-cols-2 gap-3 lg:grid-cols-3"
        >
            {buildCards(kpis).map((card) => {
                const Icon = card.icon;
                return (
                    <article
                        key={card.label}
                        className="min-w-0 rounded-xl border border-border/80 bg-card p-3.5 sm:p-5"
                    >
                        <div className="flex items-start justify-between gap-2">
                            <h3 className="text-xs font-medium text-muted-foreground sm:text-[13px]">
                                {card.label}
                            </h3>
                            <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                                <Icon
                                    className="size-4"
                                    strokeWidth={1.8}
                                    aria-hidden="true"
                                />
                            </span>
                        </div>
                        <p
                            className={`mt-4 break-words leading-none tracking-[-0.045em] ${
                                card.value === null
                                    ? "text-base font-medium text-muted-foreground sm:text-lg"
                                    : "text-xl font-semibold sm:text-[26px]"
                            }`}
                        >
                            {card.value ?? card.unavailable}
                        </p>
                        <p className="mt-2.5 text-[11px] leading-snug text-muted-foreground">
                            {card.note}
                        </p>
                    </article>
                );
            })}
        </section>
    );
}
