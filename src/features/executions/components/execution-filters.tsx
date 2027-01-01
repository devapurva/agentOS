"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { LoaderCircle, Search, X } from "lucide-react";
import {
    EXECUTIONS_SEARCH_MAX_LENGTH,
    buildExecutionListHref,
    executionStatuses,
    type ExecutionStatus,
} from "@/features/executions/executions-data";
import { executionStatusLabels } from "@/features/executions/executions-format";

type ExecutionFiltersProps = {
    /** Search text and status currently applied in the URL. */
    query: string;
    status: ExecutionStatus | null;
};

const SEARCH_DEBOUNCE_MS = 350;

export function ExecutionFilters({ query, status }: ExecutionFiltersProps) {
    const router = useRouter();
    const [isPending, startTransition] = useTransition();
    // Local draft exists only while the user is editing; otherwise the input
    // follows the URL (sidebar navigation, Back/Forward).
    const [draft, setDraft] = useState<string | null>(null);
    const text = draft ?? query;
    const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const hasFilters = text.trim().length > 0 || query.length > 0 || status !== null;

    useEffect(
        () => () => {
            if (timerRef.current) clearTimeout(timerRef.current);
        },
        [],
    );

    const cancelPendingSearch = () => {
        if (timerRef.current) {
            clearTimeout(timerRef.current);
            timerRef.current = null;
        }
    };

    // Any filter change returns to page 1 because the page is omitted.
    const navigate = (nextQuery: string, nextStatus: ExecutionStatus | null) => {
        startTransition(() => {
            // Release the draft together with the navigation, unless the user
            // has typed something newer in the meantime.
            setDraft((current) => (current === nextQuery ? null : current));
            router.replace(
                buildExecutionListHref({
                    query: nextQuery.trim(),
                    status: nextStatus,
                    page: 1,
                }),
            );
        });
    };

    const handleTextChange = (value: string) => {
        setDraft(value);
        cancelPendingSearch();
        timerRef.current = setTimeout(() => {
            timerRef.current = null;
            if (value.trim() !== query) {
                navigate(value, status);
            } else {
                setDraft((current) => (current === value ? null : current));
            }
        }, SEARCH_DEBOUNCE_MS);
    };

    const handleStatusChange = (nextStatus: ExecutionStatus | null) => {
        cancelPendingSearch();
        // Use the text currently typed so a pending search is not lost.
        navigate(text, nextStatus);
    };

    const handleClear = () => {
        cancelPendingSearch();
        setDraft("");
        navigate("", null);
    };

    return (
        <section
            aria-label="Execution search and filters"
            className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:gap-3"
        >
            <label className="flex h-10 min-w-0 flex-1 items-center gap-2 rounded-lg border border-border/80 bg-card px-3 text-muted-foreground focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/20 sm:gap-2.5">
                {isPending ? (
                    <LoaderCircle
                        className="size-3.5 shrink-0 animate-spin sm:size-4"
                        aria-hidden="true"
                    />
                ) : (
                    <Search
                        className="size-3.5 shrink-0 sm:size-4"
                        aria-hidden="true"
                    />
                )}
                <input
                    type="search"
                    value={text}
                    maxLength={EXECUTIONS_SEARCH_MAX_LENGTH}
                    onChange={(event) => handleTextChange(event.target.value)}
                    placeholder="Search by task or agent..."
                    className="min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
                    aria-label="Search executions by task or agent"
                />
                {text && (
                    <button
                        type="button"
                        aria-label="Clear search"
                        onClick={() => {
                            cancelPendingSearch();
                            setDraft("");
                            navigate("", status);
                        }}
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
                    aria-label="Filter by execution status"
                >
                    {[null, ...executionStatuses].map((option) => (
                        <button
                            key={option ?? "all"}
                            type="button"
                            onClick={() => handleStatusChange(option)}
                            aria-pressed={status === option}
                            className={`inline-flex min-h-9 shrink-0 items-center justify-center whitespace-nowrap rounded-full px-3 text-xs font-medium transition sm:min-h-0 sm:rounded-md sm:px-3 sm:py-1.5 sm:text-[11px] ${
                                status === option
                                    ? "bg-primary/10 text-primary sm:bg-accent sm:text-foreground sm:shadow-sm"
                                    : "text-muted-foreground hover:bg-accent/70 hover:text-foreground sm:hover:bg-transparent"
                            }`}
                        >
                            {option ? executionStatusLabels[option] : "All"}
                        </button>
                    ))}
                </div>
                {hasFilters && (
                    <button
                        type="button"
                        onClick={handleClear}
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
