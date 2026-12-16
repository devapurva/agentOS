"use client";

import { Search, X } from "lucide-react";
import type { AgentStatusFilter } from "@/features/agents/agents-data";

type AgentFiltersProps = {
    query: string;
    status: AgentStatusFilter;
    onQueryChange: (query: string) => void;
    onStatusChange: (status: AgentStatusFilter) => void;
    onClear: () => void;
};

const statusOptions: AgentStatusFilter[] = ["All", "Active", "Inactive"];

export function AgentFilters({
    query,
    status,
    onQueryChange,
    onStatusChange,
    onClear,
}: AgentFiltersProps) {
    const hasFilters = query.length > 0 || status !== "All";

    return (
        <section
            aria-label="Agent search and filters"
            className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:gap-3"
        >
            <label className="flex h-10 min-w-0 flex-1 items-center gap-2 rounded-lg border border-border/80 bg-card px-3 text-muted-foreground focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/20 sm:gap-2.5">
                <Search
                    className="size-3.5 shrink-0 sm:size-4"
                    aria-hidden="true"
                />
                <input
                    type="search"
                    value={query}
                    onChange={(event) => onQueryChange(event.target.value)}
                    placeholder="Search agents..."
                    className="min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
                    aria-label="Search agents"
                />
                {query && (
                    <button
                        type="button"
                        aria-label="Clear search"
                        onClick={() => onQueryChange("")}
                        className="rounded p-0.5 hover:bg-accent"
                    >
                        <X className="size-3.5" aria-hidden="true" />
                    </button>
                )}
            </label>

            <div className="flex items-center gap-2">
                <span className="hidden text-xs text-muted-foreground sm:inline">
                    Status
                </span>
                <div
                    className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto sm:flex-none sm:rounded-lg sm:border sm:border-border/80 sm:bg-card sm:p-1"
                    role="group"
                    aria-label="Filter by agent status"
                >
                    {statusOptions.map((option) => (
                        <button
                            key={option}
                            type="button"
                            onClick={() => onStatusChange(option)}
                            aria-pressed={status === option}
                            className={`inline-flex min-h-9 shrink-0 items-center justify-center whitespace-nowrap rounded-full px-3 text-xs font-medium transition sm:min-h-0 sm:rounded-md sm:px-3 sm:py-1.5 sm:text-[11px] ${
                                status === option
                                    ? "bg-primary/10 text-primary sm:bg-accent sm:text-foreground sm:shadow-sm"
                                    : "text-muted-foreground hover:bg-accent/70 hover:text-foreground sm:hover:bg-transparent"
                            }`}
                        >
                            {option === "All" ? "All agents" : option}
                        </button>
                    ))}
                </div>
                {hasFilters && (
                    <button
                        type="button"
                        onClick={onClear}
                        aria-label="Clear filters"
                        className="inline-flex size-10 shrink-0 items-center justify-center gap-1.5 rounded-md text-xs text-muted-foreground transition hover:bg-accent hover:text-foreground sm:h-8 sm:w-auto sm:px-2"
                    >
                        <X className="size-3.5" aria-hidden="true" />
                        <span className="hidden sm:inline">Clear</span>
                    </button>
                )}
            </div>
        </section>
    );
}
