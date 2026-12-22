import { createElement } from "react";
import Link from "next/link";
import { ArrowUpRight } from "lucide-react";
import type { Agent } from "@/features/agents/agents-data";
import { getAgentIcon } from "@/features/agents/agent-icons";
import {
    AgentActionsMenu,
    type AgentAction,
} from "@/features/agents/components/agent-actions-menu";
import { AgentStatusBadge } from "@/features/agents/components/agent-status-badge";

type AgentCardProps = {
    agent: Agent;
    onAction: (action: AgentAction, agent: Agent) => void;
    actionsDisabled?: boolean;
};

export function AgentCard({
    agent,
    onAction,
    actionsDisabled = false,
}: AgentCardProps) {
    return (
        <article className="flex min-h-[222px] min-w-0 flex-col rounded-xl border border-border/80 bg-card p-4 transition-colors hover:border-primary/35 sm:p-5">
            <div className="flex items-start gap-3">
                <span className="flex size-10 shrink-0 items-center justify-center rounded-xl border border-border/70 bg-background text-primary">
                    {createElement(getAgentIcon(agent.iconId), {
                        className: "size-[18px]",
                        strokeWidth: 1.8,
                        "aria-hidden": true,
                    })}
                </span>
                <div className="min-w-0 flex-1 pt-0.5">
                    <Link
                        href={`/agents/${agent.id}`}
                        className="block truncate text-sm font-semibold tracking-[-0.02em] hover:text-primary"
                    >
                        {agent.name}
                    </Link>
                    <p className="mt-1 truncate text-[11px] text-muted-foreground">
                        {agent.provider} · {agent.model}
                    </p>
                </div>
                <AgentActionsMenu
                    agentName={agent.name}
                    status={agent.status}
                    disabled={actionsDisabled}
                    onAction={(action) => onAction(action, agent)}
                />
            </div>

            <p className="mt-4 line-clamp-2 text-xs leading-relaxed text-muted-foreground">
                {agent.description}
            </p>

            <div className="mt-auto pt-4">
                <div className="flex items-center justify-between gap-2 border-t border-border/70 pt-3">
                    <AgentStatusBadge status={agent.status} />
                    <span
                        className="text-[10px] text-muted-foreground"
                        title="Execution metrics are not connected"
                    >
                        {agent.tasks > 0
                            ? `${agent.tasks.toLocaleString()} tasks`
                            : "— tasks"}
                    </span>
                </div>
                <div className="mt-3 flex items-center justify-between gap-2">
                    <span className="truncate text-[10px] text-muted-foreground">
                        Last active {agent.lastActive}
                    </span>
                    <Link
                        href={`/agents/${agent.id}`}
                        className="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-1 text-[11px] font-medium text-foreground transition hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                        Details
                        <ArrowUpRight
                            className="size-3"
                            aria-hidden="true"
                        />
                    </Link>
                </div>
            </div>
        </article>
    );
}
