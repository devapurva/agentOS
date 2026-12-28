"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { LoaderCircle } from "lucide-react";

export function ExecutionErrorState({ message }: { message: string }) {
    const router = useRouter();
    const [isPending, startTransition] = useTransition();

    return (
        <div
            role="alert"
            className="rounded-xl border border-destructive/30 bg-card p-5"
        >
            <p className="text-sm font-medium">
                Your executions could not be loaded.
            </p>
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
