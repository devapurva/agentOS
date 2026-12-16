import { Search } from "lucide-react";

type AgentEmptyStateProps = {
    onClear: () => void;
};

export function AgentEmptyState({ onClear }: AgentEmptyStateProps) {
    return (
        <div className="flex min-h-64 flex-col items-center justify-center rounded-xl border border-dashed border-border bg-card/40 px-6 py-10 text-center">
            <span className="flex size-11 items-center justify-center rounded-xl border border-border bg-card text-muted-foreground">
                <Search className="size-5" aria-hidden="true" />
            </span>
            <h2 className="mt-4 text-sm font-semibold">No agents found</h2>
            <p className="mt-1 max-w-sm text-xs leading-relaxed text-muted-foreground">
                Try another name or status, or reset your filters to see all
                agents.
            </p>
            <button
                type="button"
                onClick={onClear}
                className="mt-4 rounded-lg border border-border bg-card px-3 py-2 text-xs font-medium transition hover:bg-accent"
            >
                Clear filters
            </button>
        </div>
    );
}
