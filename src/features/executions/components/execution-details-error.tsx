"use client";

import { useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { LoaderCircle } from "lucide-react";

export function ExecutionDetailsError({ returnTo }: { returnTo: string }) {
    const router = useRouter();
    const [isPending, startTransition] = useTransition();

    return (
        <div
            role="alert"
            className="rounded-xl border border-destructive/30 bg-card p-5"
        >
            <h1 className="text-sm font-medium">
                Execution details could not be loaded.
            </h1>
            <p className="mt-1 text-xs text-muted-foreground">
                Something went wrong while loading this execution. Please try
                again.
            </p>
            <div className="mt-4 flex flex-wrap items-center gap-2">
                <button
                    type="button"
                    disabled={isPending}
                    onClick={() => startTransition(() => router.refresh())}
                    className="inline-flex items-center gap-2 rounded-lg border border-border bg-background px-3 py-2 text-xs font-medium transition hover:bg-accent disabled:cursor-not-allowed disabled:opacity-60"
                >
                    {isPending && (
                        <LoaderCircle
                            className="size-3.5 animate-spin"
                            aria-hidden="true"
                        />
                    )}
                    Try again
                </button>
                <Link
                    href={returnTo}
                    className="rounded-lg px-3 py-2 text-xs font-medium text-muted-foreground transition hover:bg-accent hover:text-foreground"
                >
                    Back to Executions
                </Link>
            </div>
        </div>
    );
}
