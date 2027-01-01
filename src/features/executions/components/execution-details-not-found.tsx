import Link from "next/link";
import { SearchX } from "lucide-react";

/**
 * Shown for malformed, missing and inaccessible IDs alike, so the page never
 * reveals whether an execution exists for someone else.
 */
export function ExecutionDetailsNotFound({
    returnTo,
}: {
    returnTo: string;
}) {
    return (
        <div className="flex min-h-64 flex-col items-center justify-center rounded-xl border border-dashed border-border bg-card/40 px-6 py-10 text-center">
            <span className="flex size-11 items-center justify-center rounded-xl border border-border bg-card text-muted-foreground">
                <SearchX className="size-5" aria-hidden="true" />
            </span>
            <h1 className="mt-4 text-sm font-semibold">
                Execution not available
            </h1>
            <p className="mt-1 max-w-sm text-xs leading-relaxed text-muted-foreground">
                This execution may have been deleted or is no longer
                accessible.
            </p>
            <Link
                href={returnTo}
                className="mt-4 rounded-lg border border-border bg-card px-3 py-2 text-xs font-medium transition hover:bg-accent"
            >
                Back to Executions
            </Link>
        </div>
    );
}
