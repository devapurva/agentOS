"use client";

import Link from "next/link";
import {
    ArrowLeft,
    Check,
    CircleAlert,
    LoaderCircle,
    Save,
    Trash2,
} from "lucide-react";
import { useBuilderStore } from "@/features/workflows/builder/builder-store-context";

export function WorkflowToolbar({
    name,
    onSave,
}: {
    name: string;
    onSave: () => void;
}) {
    const canSave = useBuilderStore(
        (state) =>
            state.isDirty &&
            state.saveStatus !== "saving" &&
            state.saveStatus !== "conflict",
    );
    const hasSelection = useBuilderStore(
        (state) =>
            state.nodes.some((node) => node.selected) ||
            state.edges.some((edge) => edge.selected),
    );
    const deleteSelection = useBuilderStore((state) => state.deleteSelection);

    return (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-border/70 px-3 py-2.5">
            <div className="flex min-w-0 items-center gap-2">
                <Link
                    href="/workflows"
                    aria-label="Back to Workflows"
                    className="rounded-lg p-2 text-muted-foreground transition hover:bg-accent hover:text-foreground"
                >
                    <ArrowLeft className="size-4" aria-hidden="true" />
                </Link>
                <h1
                    title={name}
                    className="min-w-0 truncate text-sm font-semibold"
                >
                    {name}
                </h1>
                <SaveIndicator />
            </div>
            <div className="flex items-center gap-2">
                <button
                    type="button"
                    onClick={deleteSelection}
                    disabled={!hasSelection}
                    className="inline-flex h-9 items-center gap-2 rounded-lg border border-border bg-background px-3 text-xs font-medium transition hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50"
                >
                    <Trash2 className="size-3.5" aria-hidden="true" />
                    Delete selected
                </button>
                <button
                    type="button"
                    onClick={onSave}
                    disabled={!canSave}
                    className="inline-flex h-9 items-center gap-2 rounded-lg bg-primary px-3.5 text-xs font-medium text-primary-foreground transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50"
                >
                    <Save className="size-3.5" aria-hidden="true" />
                    Save
                </button>
            </div>
        </div>
    );
}

function SaveIndicator() {
    const saveStatus = useBuilderStore((state) => state.saveStatus);
    const isDirty = useBuilderStore((state) => state.isDirty);

    let content;
    if (saveStatus === "saving") {
        content = (
            <>
                <LoaderCircle
                    className="size-3 animate-spin"
                    aria-hidden="true"
                />
                Saving...
            </>
        );
    } else if (saveStatus === "error" || saveStatus === "conflict") {
        content = (
            <span className="inline-flex items-center gap-1.5 text-destructive">
                <CircleAlert className="size-3" aria-hidden="true" />
                Not saved
            </span>
        );
    } else if (isDirty) {
        content = (
            <>
                <span
                    className="size-1.5 rounded-full bg-amber-500"
                    aria-hidden="true"
                />
                Unsaved changes
            </>
        );
    } else {
        content = (
            <>
                <Check className="size-3" aria-hidden="true" />
                Saved
            </>
        );
    }

    return (
        <p
            role="status"
            className="flex shrink-0 items-center gap-1.5 text-[11px] text-muted-foreground"
        >
            {content}
        </p>
    );
}
