import { createElement } from "react";
import Link from "next/link";
import { Bot } from "lucide-react";
import { getAgentIcon } from "@/features/agents/agent-icons";
import {
    buildAnalyticsHref,
    type AnalyticsParams,
    type AgentMetrics,
} from "@/features/analytics/analytics-data";
import { formatCount, formatRate } from "@/features/analytics/analytics-format";
import type { AnalyticsAgentDetails } from "@/features/analytics/analytics-repository";
import { formatExecutionDuration } from "@/features/executions/executions-format";

const headerClassName = "px-3 py-2.5 font-medium first:pl-5 last:pr-5";
const numberCell = "whitespace-nowrap px-3 py-3 text-right font-mono text-[11px]";

export const UNKNOWN_AGENT_LABEL = "Unknown agent";

export function AnalyticsAgentPerformance({
    agents,
    agentDetails,
    params,
}: {
    agents: readonly AgentMetrics[];
    agentDetails: Readonly<Record<string, AnalyticsAgentDetails>>;
    params: AnalyticsParams;
}) {
    return (
        <section
            aria-labelledby="analytics-agents-title"
            className="min-w-0 rounded-xl border border-border/80 bg-card"
        >
            <div className="px-4 pt-5 sm:px-5">
                <h2
                    id="analytics-agents-title"
                    className="text-[15px] font-semibold tracking-[-0.02em]"
                >
                    Agent performance
                </h2>
                <p className="mt-1 text-xs text-muted-foreground">
                    {params.agentId
                        ? "Metrics for the selected agent"
                        : "Agents ranked by number of executions"}
                </p>
            </div>
            <p className="px-4 pt-3 text-[11px] text-muted-foreground sm:hidden">
                Scroll horizontally to see all columns.
            </p>
            <div
                className="mt-3 max-w-full overflow-x-auto pb-2"
                tabIndex={0}
                role="region"
                aria-label="Agent performance table"
            >
                <table className="w-full min-w-[760px] border-collapse text-left">
                    <caption className="sr-only">
                        Per-agent execution metrics
                    </caption>
                    <thead>
                        <tr className="border-y border-border/70 text-[10px] font-medium uppercase tracking-[0.08em] text-muted-foreground">
                            <th scope="col" className={headerClassName}>
                                Agent
                            </th>
                            {[
                                "Executions",
                                "Succeeded",
                                "Failed",
                                "Cancelled",
                                "In progress",
                                "Success rate",
                                "Avg duration",
                            ].map((label) => (
                                <th
                                    key={label}
                                    scope="col"
                                    className={`${headerClassName} text-right`}
                                >
                                    {label}
                                </th>
                            ))}
                        </tr>
                    </thead>
                    <tbody>
                        {agents.map((agent) => {
                            const details = agentDetails[agent.agentId];
                            const name = details?.name ?? UNKNOWN_AGENT_LABEL;
                            const nameCell = (
                                <span className="truncate">{name}</span>
                            );

                            return (
                                <tr
                                    key={agent.agentId}
                                    className="border-b border-border/50 last:border-0"
                                >
                                    <th
                                        scope="row"
                                        className="max-w-[240px] px-3 py-3 pl-5 text-left text-xs font-medium"
                                    >
                                        <span className="flex min-w-0 items-center gap-2">
                                            {createElement(
                                                details?.iconId
                                                    ? getAgentIcon(
                                                          details.iconId,
                                                      )
                                                    : Bot,
                                                {
                                                    className:
                                                        "size-3.5 shrink-0 text-muted-foreground",
                                                    "aria-hidden": true,
                                                },
                                            )}
                                            {params.agentId ? (
                                                nameCell
                                            ) : (
                                                <Link
                                                    href={buildAnalyticsHref({
                                                        range: params.range,
                                                        agentId: agent.agentId,
                                                    })}
                                                    title={`Show analytics for ${name} only`}
                                                    className="flex min-w-0 hover:underline focus-visible:underline"
                                                >
                                                    {nameCell}
                                                </Link>
                                            )}
                                        </span>
                                    </th>
                                    <td className={numberCell}>
                                        {formatCount(agent.total)}
                                    </td>
                                    <td className={numberCell}>
                                        {formatCount(agent.succeeded)}
                                    </td>
                                    <td className={numberCell}>
                                        {formatCount(agent.failed)}
                                    </td>
                                    <td className={numberCell}>
                                        {formatCount(agent.cancelled)}
                                    </td>
                                    <td className={numberCell}>
                                        {formatCount(agent.inProgress)}
                                    </td>
                                    <td
                                        className={numberCell}
                                        title={
                                            agent.terminalOutcomes === 0
                                                ? "No completed runs yet"
                                                : `Of ${agent.terminalOutcomes} completed ${agent.terminalOutcomes === 1 ? "run" : "runs"}`
                                        }
                                    >
                                        {formatRate(agent.successRate)}
                                    </td>
                                    <td
                                        className={`${numberCell} pr-5`}
                                        title={
                                            agent.durationSampleCount === 0
                                                ? "No recorded durations"
                                                : `Mean of ${agent.durationSampleCount} completed ${agent.durationSampleCount === 1 ? "run" : "runs"}`
                                        }
                                    >
                                        {formatExecutionDuration(
                                            agent.avgDurationMs,
                                        )}
                                    </td>
                                </tr>
                            );
                        })}
                    </tbody>
                </table>
            </div>
        </section>
    );
}
