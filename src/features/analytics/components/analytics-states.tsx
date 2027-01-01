"use client";

import { useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { BarChart3, LoaderCircle } from "lucide-react";
import {
    buildAnalyticsHref,
    type AnalyticsParams,
} from "@/features/analytics/analytics-data";

export function AnalyticsErrorState({ message }: { message: string }) {
    const router = useRouter();
    const [isPending, startTransition] = useTransition();

    return (
        <div
            role="alert"
            className="rounded-xl border border-destructive/30 bg-card p-5"
        >
            <p className="text-sm font-medium">
                Your analytics could not be loaded.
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

export function AnalyticsEmptyState({ params }: { params: AnalyticsParams }) {
    const filtered = params.range !== "all" || Boolean(params.agentId);

    return (
        <div className="flex min-h-64 flex-col items-center justify-center rounded-xl border border-dashed border-border bg-card/40 px-6 py-10 text-center">
            <span className="flex size-11 items-center justify-center rounded-xl border border-border bg-card text-muted-foreground">
                <BarChart3 className="size-5" aria-hidden="true" />
            </span>
            <h2 className="mt-4 text-sm font-semibold">
                {filtered ? "No executions in this view" : "No analytics yet"}
            </h2>
            <p className="mt-1 max-w-sm text-xs leading-relaxed text-muted-foreground">
                {filtered
                    ? "No executions match the selected date range and agent. Try a longer range or all agents."
                    : "Run an agent from its Playground and your execution analytics will appear here."}
            </p>
            <Link
                href={
                    filtered
                        ? buildAnalyticsHref({ range: "all" })
                        : "/agents"
                }
                className="mt-4 rounded-lg border border-border bg-card px-3 py-2 text-xs font-medium transition hover:bg-accent"
            >
                {filtered ? "Show all time, all agents" : "Go to Agents"}
            </Link>
        </div>
    );
}

export function AnalyticsSkeleton() {
    const block = "animate-pulse rounded-xl border border-border/60 bg-card";

    return (
        <div
            role="status"
            aria-label="Loading analytics"
            className="flex min-w-0 flex-col gap-5 sm:gap-8"
        >
            <div className="flex flex-col gap-2">
                <div className="h-3 w-32 animate-pulse rounded bg-muted" />
                <div className="h-8 w-48 animate-pulse rounded bg-muted" />
                <div className="h-3 w-72 max-w-full animate-pulse rounded bg-muted" />
            </div>
            <div className="h-10 w-full animate-pulse rounded-lg bg-muted sm:w-96" />
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
                {Array.from({ length: 6 }, (_, index) => (
                    <div key={index} className={`${block} h-28`} />
                ))}
            </div>
            <div className={`${block} h-72`} />
            <div className="grid gap-4 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
                <div className={`${block} h-64`} />
                <div className={`${block} h-64`} />
            </div>
            <span className="sr-only">Loading analytics...</span>
        </div>
    );
}
