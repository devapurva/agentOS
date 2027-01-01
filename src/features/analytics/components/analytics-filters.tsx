"use client";

import { useMemo, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { LoaderCircle, X } from "lucide-react";
import { useAgents } from "@/features/agents/agents-context";
import {
    buildAnalyticsHref,
    parseAnalyticsParams,
    type AnalyticsParams,
    type AnalyticsRange,
} from "@/features/analytics/analytics-data";

export const analyticsRangeOptions: { value: AnalyticsRange; label: string }[] = [
    { value: "7", label: "7 days" },
    { value: "30", label: "30 days" },
    { value: "90", label: "90 days" },
    { value: "all", label: "All time" },
];

/**
 * The URL for choosing an agent. The value comes from a <select>, but it is
 * re-parsed like any URL input, so an invalid ID can only ever clear the
 * filter. The selected range is always preserved.
 */
export function getAgentFilterHref(
    params: AnalyticsParams,
    agentValue: string,
) {
    const parsed = parseAnalyticsParams({
        range: params.range,
        agent: agentValue,
    });
    return buildAnalyticsHref(parsed);
}

type AnalyticsFiltersProps = {
    params: AnalyticsParams;
    /** Name of the currently selected agent, if the summary knows it. */
    selectedAgentName?: string;
};

export function AnalyticsFilters({
    params,
    selectedAgentName,
}: AnalyticsFiltersProps) {
    const router = useRouter();
    const { agents } = useAgents();
    const [isPending, startTransition] = useTransition();

    const options = useMemo(() => {
        const list = agents
            .map((agent) => ({ id: agent.id.toLowerCase(), name: agent.name }))
            .sort((a, b) => a.name.localeCompare(b.name));
        // Keep a selected agent visible before the agent list has loaded.
        if (params.agentId && !list.some((o) => o.id === params.agentId)) {
            list.unshift({
                id: params.agentId,
                name: selectedAgentName ?? "Unknown agent",
            });
        }
        return list;
    }, [agents, params.agentId, selectedAgentName]);

    const selectedName = params.agentId
        ? options.find((option) => option.id === params.agentId)?.name
        : undefined;

    return (
        <div className="flex flex-col gap-3">
            <section
                aria-label="Analytics filters"
                className="flex flex-col gap-2.5 sm:flex-row sm:flex-wrap sm:items-center sm:gap-3"
            >
                <nav
                    aria-label="Date range"
                    className="flex w-full items-center gap-1 rounded-lg border border-border/80 bg-card p-1 sm:w-fit"
                >
                    {analyticsRangeOptions.map((option) => {
                        const selected = params.range === option.value;
                        return (
                            <Link
                                key={option.value}
                                href={buildAnalyticsHref({
                                    range: option.value,
                                    agentId: params.agentId,
                                })}
                                aria-current={selected ? "page" : undefined}
                                className={`flex min-h-9 flex-1 items-center justify-center whitespace-nowrap rounded-md px-2.5 text-[11px] font-medium transition sm:min-h-0 sm:flex-none sm:py-1.5 ${
                                    selected
                                        ? "bg-accent text-foreground shadow-sm"
                                        : "text-muted-foreground hover:text-foreground"
                                }`}
                            >
                                {option.label}
                            </Link>
                        );
                    })}
                </nav>

                <label className="flex items-center gap-2 text-xs text-muted-foreground">
                    <span className="shrink-0">Agent</span>
                    <span className="relative min-w-0 flex-1 sm:flex-none">
                        <select
                            value={params.agentId ?? ""}
                            onChange={(event) => {
                                const href = getAgentFilterHref(
                                    params,
                                    event.target.value,
                                );
                                startTransition(() => router.push(href));
                            }}
                            className="h-9 w-full min-w-0 rounded-lg border border-border/80 bg-card px-3 text-xs text-foreground outline-none focus:border-ring focus:ring-2 focus:ring-ring/20 sm:w-56"
                            aria-label="Filter analytics by agent"
                        >
                            <option value="">All agents</option>
                            {options.map((option) => (
                                <option key={option.id} value={option.id}>
                                    {option.name}
                                </option>
                            ))}
                        </select>
                    </span>
                    {isPending && (
                        <LoaderCircle
                            className="size-3.5 animate-spin"
                            aria-label="Loading"
                        />
                    )}
                </label>
            </section>
            {params.agentId && (
                <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                    <span>
                        Showing only{" "}
                        <strong className="font-medium text-foreground">
                            {selectedName ?? "Unknown agent"}
                        </strong>
                    </span>
                    <Link
                        href={buildAnalyticsHref({ range: params.range })}
                        className="inline-flex items-center gap-1 font-medium text-foreground hover:underline"
                    >
                        <X className="size-3" aria-hidden="true" />
                        Show all agents
                    </Link>
                </p>
            )}
        </div>
    );
}
