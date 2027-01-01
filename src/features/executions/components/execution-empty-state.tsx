import Link from "next/link";
import { Search, Workflow } from "lucide-react";

type ExecutionEmptyStateProps = {
    /** True when filters or a search are active but nothing matches. */
    hasFilters: boolean;
};

export function ExecutionEmptyState({ hasFilters }: ExecutionEmptyStateProps) {
    return (
        <div className="flex min-h-64 flex-col items-center justify-center rounded-xl border border-dashed border-border bg-card/40 px-6 py-10 text-center">
            <span className="flex size-11 items-center justify-center rounded-xl border border-border bg-card text-muted-foreground">
                {hasFilters ? (
                    <Search className="size-5" aria-hidden="true" />
                ) : (
                    <Workflow className="size-5" aria-hidden="true" />
                )}
            </span>
            <h2 className="mt-4 text-sm font-semibold">
                {hasFilters ? "No executions found" : "No executions yet"}
            </h2>
            <p className="mt-1 max-w-sm text-xs leading-relaxed text-muted-foreground">
                {hasFilters
                    ? "Try a different search or status, or clear your filters to see every execution."
                    : "Run an agent from its Playground and the execution will appear here."}
            </p>
            <Link
                href={hasFilters ? "/executions" : "/agents"}
                className="mt-4 rounded-lg border border-border bg-card px-3 py-2 text-xs font-medium transition hover:bg-accent"
            >
                {hasFilters ? "Clear filters" : "Go to Agents"}
            </Link>
        </div>
    );
}
