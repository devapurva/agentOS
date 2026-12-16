import {
    AlertCircle,
    ArrowRight,
    Check,
    Clock3,
} from "lucide-react";
import {
    formatDuration,
    formatRelativeTime,
    recentExecutions,
    type ExecutionStatus,
} from "@/features/dashboard/dashboard-data";

type RecentExecutionsProps = {
    onViewAll: () => void;
};

const statusDetails: Record<
    ExecutionStatus,
    { Icon: typeof Check; className: string }
> = {
    Completed: {
        Icon: Check,
        className: "bg-accent text-foreground",
    },
    Running: {
        Icon: Clock3,
        className: "bg-primary/10 text-primary",
    },
    Failed: {
        Icon: AlertCircle,
        className: "bg-destructive/10 text-destructive",
    },
};

export function RecentExecutions({ onViewAll }: RecentExecutionsProps) {
    return (
        <section
            aria-labelledby="recent-executions-title"
            className="min-w-0 rounded-xl border border-border/80 bg-card"
        >
            <div className="flex items-start justify-between gap-3 px-4 pt-5 sm:px-5">
                <div>
                    <h2
                        id="recent-executions-title"
                        className="text-[15px] font-semibold tracking-[-0.02em]"
                    >
                        Recent Executions
                    </h2>
                    <p className="mt-1 text-xs text-muted-foreground">
                        A live look at the latest tasks across your workspace.
                    </p>
                </div>
                <button
                    type="button"
                    onClick={onViewAll}
                    className="inline-flex shrink-0 items-center gap-1 pt-1 text-xs font-medium text-muted-foreground transition hover:text-foreground"
                >
                    View all <ArrowRight className="size-3.5" aria-hidden="true" />
                </button>
            </div>
            <div className="pt-4">
                {recentExecutions.length > 0 ? (
                    <>
                        <p className="px-4 pb-2 text-[11px] text-muted-foreground sm:hidden">
                            Scroll horizontally to see all columns.
                        </p>
                        <div
                            className="max-w-full overflow-x-auto"
                            tabIndex={0}
                            role="region"
                            aria-label="Recent executions table"
                        >
                            <table className="w-full min-w-[640px] border-collapse text-left">
                                <thead>
                                    <tr className="border-y border-border/70 text-[10px] font-medium uppercase tracking-[0.08em] text-muted-foreground">
                                        <th
                                            scope="col"
                                            className="px-5 py-2.5 font-medium"
                                        >
                                            Task / Input
                                        </th>
                                        <th
                                            scope="col"
                                            className="px-4 py-2.5 font-medium"
                                        >
                                            Agent
                                        </th>
                                        <th
                                            scope="col"
                                            className="px-4 py-2.5 font-medium"
                                        >
                                            Status
                                        </th>
                                        <th
                                            scope="col"
                                            className="px-4 py-2.5 font-medium"
                                        >
                                            Duration
                                        </th>
                                        <th
                                            scope="col"
                                            className="px-5 py-2.5 text-right font-medium"
                                        >
                                            Time
                                        </th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {recentExecutions.map((execution) => {
                                        const { Icon, className } =
                                            statusDetails[execution.status];
                                        return (
                                            <tr
                                                key={execution.input}
                                                className="border-b border-border/50 last:border-0"
                                            >
                                                <td className="max-w-[280px] truncate px-5 py-3 text-xs font-medium">
                                                    {execution.input}
                                                </td>
                                                <td className="px-4 py-3 text-xs text-muted-foreground">
                                                    {execution.agent}
                                                </td>
                                                <td className="px-4 py-3">
                                                    <span
                                                        className={`inline-flex items-center gap-1 rounded-full px-2 py-1 text-[10px] font-medium ${className}`}
                                                    >
                                                        <Icon
                                                            className="size-3"
                                                            aria-hidden="true"
                                                        />
                                                        {execution.status}
                                                    </span>
                                                </td>
                                                <td className="px-4 py-3 font-mono text-[11px] text-muted-foreground">
                                                    {formatDuration(
                                                        execution.durationSeconds,
                                                    )}
                                                </td>
                                                <td className="px-5 py-3 text-right text-[11px] text-muted-foreground">
                                                    {formatRelativeTime(
                                                        execution.minutesAgo,
                                                    )}
                                                </td>
                                            </tr>
                                        );
                                    })}
                                </tbody>
                            </table>
                        </div>
                    </>
                ) : (
                    <p className="border-t border-border/70 px-4 py-8 text-center text-sm text-muted-foreground">
                        No executions yet. Run an agent to see its activity here.
                    </p>
                )}
            </div>
        </section>
    );
}
