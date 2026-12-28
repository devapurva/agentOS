import { createElement } from "react";
import Link from "next/link";
import { Bot } from "lucide-react";
import { getAgentIcon } from "@/features/agents/agent-icons";
import { isAgentIconId } from "@/features/agents/agents-data";
import { ExecutionDate } from "@/features/executions/components/execution-date";
import { ExecutionStatusBadge } from "@/features/executions/components/execution-status-badge";
import {
    buildExecutionDetailHref,
    type ExecutionListItem,
} from "@/features/executions/executions-data";
import { formatExecutionDuration } from "@/features/executions/executions-format";

const headerClassName =
    "px-4 py-2.5 font-medium first:pl-5 last:pr-5";

export function ExecutionsTable({
    items,
    returnTo,
}: {
    items: ExecutionListItem[];
    /** Current listing URL, so the details page can link back to it. */
    returnTo: string;
}) {
    return (
        <div className="min-w-0 rounded-xl border border-border/80 bg-card">
            <p className="px-4 pt-3 text-[11px] text-muted-foreground sm:hidden">
                Scroll horizontally to see all columns.
            </p>
            <div
                className="max-w-full overflow-x-auto"
                tabIndex={0}
                role="region"
                aria-label="Execution history table"
            >
                <table className="w-full min-w-[720px] border-collapse text-left">
                    <caption className="sr-only">
                        Your agent executions, newest first
                    </caption>
                    <thead>
                        <tr className="border-b border-border/70 text-[10px] font-medium uppercase tracking-[0.08em] text-muted-foreground">
                            <th scope="col" className={headerClassName}>
                                Task
                            </th>
                            <th scope="col" className={headerClassName}>
                                Agent
                            </th>
                            <th scope="col" className={headerClassName}>
                                Status
                            </th>
                            <th scope="col" className={headerClassName}>
                                Duration
                            </th>
                            <th
                                scope="col"
                                className={`${headerClassName} text-right`}
                            >
                                Date
                            </th>
                        </tr>
                    </thead>
                    <tbody>
                        {items.map((execution) => (
                            <tr
                                key={execution.id}
                                className="border-b border-border/50 transition-colors last:border-0 hover:bg-accent/40"
                            >
                                <td className="max-w-[320px] px-4 py-3 pl-5">
                                    <Link
                                        href={buildExecutionDetailHref(execution.id, returnTo)}
                                        title={execution.taskDescription}
                                        className="block truncate text-xs font-medium hover:underline focus-visible:underline"
                                    >
                                        {execution.taskDescription}
                                    </Link>
                                </td>
                                <td className="max-w-[200px] px-4 py-3 text-xs text-muted-foreground">
                                    <span className="flex min-w-0 items-center gap-2">
                                        {createElement(
                                            execution.agentIconId &&
                                                isAgentIconId(
                                                    execution.agentIconId,
                                                )
                                                ? getAgentIcon(
                                                      execution.agentIconId,
                                                  )
                                                : Bot,
                                            {
                                                className:
                                                    "size-3.5 shrink-0",
                                                "aria-hidden": true,
                                            },
                                        )}
                                        <span className="truncate">
                                            {execution.agentName ??
                                                "Unknown agent"}
                                        </span>
                                    </span>
                                </td>
                                <td className="px-4 py-3">
                                    <ExecutionStatusBadge
                                        status={execution.status}
                                    />
                                </td>
                                <td className="whitespace-nowrap px-4 py-3 font-mono text-[11px] text-muted-foreground">
                                    {formatExecutionDuration(
                                        execution.durationMs,
                                    )}
                                </td>
                                <td className="whitespace-nowrap px-4 py-3 pr-5 text-right text-[11px] text-muted-foreground">
                                    <ExecutionDate
                                        isoDate={execution.createdAt}
                                    />
                                </td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
        </div>
    );
}
