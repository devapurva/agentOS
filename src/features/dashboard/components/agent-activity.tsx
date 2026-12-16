import { formatRelativeTime, agentActivity } from "@/features/dashboard/dashboard-data";

type AgentActivityProps = {
    onViewAll: () => void;
};

export function AgentActivity({ onViewAll }: AgentActivityProps) {
    return (
        <section
            aria-labelledby="agent-activity-title"
            className="min-w-0 rounded-xl border border-border/80 bg-card"
        >
            <div className="flex items-start justify-between gap-3 px-4 pt-5 sm:px-5">
                <div>
                    <h2
                        id="agent-activity-title"
                        className="text-[15px] font-semibold tracking-[-0.02em]"
                    >
                        Agent Activity
                    </h2>
                    <p className="mt-1 text-xs text-muted-foreground">
                        Your most active agents
                    </p>
                </div>
                <button
                    type="button"
                    onClick={onViewAll}
                    className="shrink-0 text-xs font-medium text-muted-foreground transition hover:text-foreground"
                >
                    View all
                </button>
            </div>
            <div className="px-4 pb-2 pt-3 sm:px-5">
                {agentActivity.length > 0 ? (
                    <ul className="divide-y divide-border/70">
                        {agentActivity.map((agent) => {
                            const Icon = agent.icon;
                            return (
                                <li
                                    key={agent.name}
                                    className="flex items-center gap-3 py-3.5 first:pt-1.5 last:pb-3"
                                >
                                    <span className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-border/70 bg-background text-muted-foreground">
                                        <Icon
                                            className="size-4"
                                            strokeWidth={1.7}
                                            aria-hidden="true"
                                        />
                                    </span>
                                    <div className="min-w-0 flex-1">
                                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                                            <p className="truncate text-xs font-medium">
                                                {agent.name}
                                            </p>
                                            <span
                                                className="inline-flex shrink-0 items-center gap-1.5 text-[10px] text-muted-foreground"
                                                aria-label={`Agent status: ${agent.status}`}
                                            >
                                                <span
                                                    aria-hidden="true"
                                                    className={`size-1.5 rounded-full ${
                                                        agent.status === "Active"
                                                            ? "bg-primary"
                                                            : "bg-muted-foreground/50"
                                                    }`}
                                                />
                                                {agent.status}
                                            </span>
                                        </div>
                                        <p className="mt-1 truncate text-[11px] text-muted-foreground">
                                            {agent.category} ·{" "}
                                            {new Intl.NumberFormat("en-US").format(
                                                agent.taskCount,
                                            )}{" "}
                                            tasks
                                        </p>
                                    </div>
                                    <span className="shrink-0 text-[10px] text-muted-foreground">
                                        {formatRelativeTime(
                                            agent.lastRunMinutesAgo,
                                        )}
                                    </span>
                                </li>
                            );
                        })}
                    </ul>
                ) : (
                    <p className="py-8 text-center text-sm text-muted-foreground">
                        No agent activity yet. Create an agent to get started.
                    </p>
                )}
            </div>
        </section>
    );
}
