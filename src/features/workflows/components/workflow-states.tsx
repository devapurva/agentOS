"use client";

import { useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { LoaderCircle, SearchX } from "lucide-react";

export function WorkflowErrorState({
    title,
    message,
}: {
    title: string;
    message: string;
}) {
    const router = useRouter();
    const [isPending, startTransition] = useTransition();

    return (
        <div
            role="alert"
            className="rounded-xl border border-destructive/30 bg-card p-5"
        >
            <p className="text-sm font-medium">{title}</p>
            <p className="mt-1 text-xs text-muted-foreground">{message}</p>
            <button
                type="button"
                disabled={isPending}
                onClick={() => startTransition(() => router.refresh())}
                className="mt-4 inline-flex items-center gap-2 rounded-lg border border-border bg-background px-3 py-2 text-xs font-medium transition hover:bg-accent disabled:cursor-not-allowed disabled:opacity-60"
            >
                {isPending && (
                    <LoaderCircle
                        className="size-3.5 animate-spin"
                        aria-hidden="true"
                    />
                )}
                Try again
            </button>
        </div>
    );
}

/**
 * Shown for malformed, missing and inaccessible IDs alike, so the page never
 * reveals whether a workflow exists for someone else.
 */
export function WorkflowNotFound() {
    return (
        <div className="flex min-h-64 flex-col items-center justify-center rounded-xl border border-dashed border-border bg-card/40 px-6 py-10 text-center">
            <span className="flex size-11 items-center justify-center rounded-xl border border-border bg-card text-muted-foreground">
                <SearchX className="size-5" aria-hidden="true" />
            </span>
            <h1 className="mt-4 text-sm font-semibold">
                Workflow not available
            </h1>
            <p className="mt-1 max-w-sm text-xs leading-relaxed text-muted-foreground">
                This workflow may have been deleted or is no longer accessible.
            </p>
            <Link
                href="/workflows"
                className="mt-4 rounded-lg border border-border bg-card px-3 py-2 text-xs font-medium transition hover:bg-accent"
            >
                Back to Workflows
            </Link>
        </div>
    );
}
