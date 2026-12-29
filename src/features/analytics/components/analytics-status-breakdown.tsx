import type { StatusBreakdown } from "@/features/analytics/analytics-data";
import {
    analyticsStatusColors,
    analyticsStatusLabels,
    analyticsStatusOrder,
    formatCount,
    formatShare,
} from "@/features/analytics/analytics-format";

type Group = {
    title: string;
    description: string;
    statuses: readonly (typeof analyticsStatusOrder)[number][];
};

const groups: Group[] = [
    {
        title: "Completed outcomes",
        description: "Counted in the success rate",
        statuses: ["succeeded", "failed"],
    },
    {
        title: "In progress",
        description: "Not finished yet; excluded from the success rate",
        statuses: ["pending", "running"],
    },
    {
        title: "Cancelled",
        description: "Stopped before finishing; not counted as a failure",
        statuses: ["cancelled"],
    },
];

export function AnalyticsStatusBreakdown({
    breakdown,
}: {
    breakdown: StatusBreakdown;
}) {
    const { total } = breakdown;
    const summary = analyticsStatusOrder
        .filter((status) => breakdown[status] > 0)
        .map(
            (status) =>
                `${formatCount(breakdown[status])} ${analyticsStatusLabels[status].toLowerCase()}`,
        )
        .join(", ");

    return (
        <section
            aria-labelledby="analytics-status-title"
            className="min-w-0 rounded-xl border border-border/80 bg-card p-4 sm:p-5"
        >
            <h2
                id="analytics-status-title"
                className="text-[15px] font-semibold tracking-[-0.02em]"
            >
                Status breakdown
            </h2>
            <p className="mt-1 text-xs text-muted-foreground">
                {formatCount(total)} {total === 1 ? "execution" : "executions"} in
                this period
            </p>

            <div
                role="img"
                aria-label={`Status distribution: ${summary || "no executions"}`}
                className="mt-4 flex h-3 w-full overflow-hidden rounded-full bg-muted"
            >
                {analyticsStatusOrder.map(
                    (status) =>
                        breakdown[status] > 0 && (
                            <span
                                key={status}
                                className={analyticsStatusColors[status]}
                                style={{
                                    width: `${(breakdown[status] / total) * 100}%`,
                                }}
                            />
                        ),
                )}
            </div>

            <div className="mt-5 flex flex-col gap-4">
                {groups.map((group) => (
                    <div key={group.title}>
                        <h3 className="text-xs font-medium">{group.title}</h3>
                        <p className="text-[11px] text-muted-foreground">
                            {group.description}
                        </p>
                        <ul className="mt-2 divide-y divide-border/60">
                            {group.statuses.map((status) => (
                                <li
                                    key={status}
                                    className="flex items-center justify-between gap-3 py-1.5 text-xs"
                                >
                                    <span className="inline-flex items-center gap-2">
                                        <span
                                            aria-hidden="true"
                                            className={`size-2.5 rounded-full ${analyticsStatusColors[status]}`}
                                        />
                                        {analyticsStatusLabels[status]}
                                    </span>
                                    <span className="font-mono text-[11px] text-muted-foreground">
                                        {formatCount(breakdown[status])}
                                        <span className="ml-2 inline-block w-9 text-right">
                                            {formatShare(
                                                breakdown[status],
                                                total,
                                            )}
                                        </span>
                                    </span>
                                </li>
                            ))}
                        </ul>
                    </div>
                ))}
            </div>
        </section>
    );
}
