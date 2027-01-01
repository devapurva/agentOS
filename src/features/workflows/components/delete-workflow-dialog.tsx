"use client";

import { useId, useState } from "react";
import { Trash2 } from "lucide-react";
import { WorkflowDialog } from "@/features/workflows/components/workflow-dialog";
import { deleteWorkflowAction } from "@/features/workflows/workflows-actions";
import type { WorkflowSummary } from "@/features/workflows/workflows-data";

export function DeleteWorkflowDialog({
    workflow,
    onClose,
}: {
    workflow: WorkflowSummary;
    onClose: () => void;
}) {
    const titleId = useId();
    const [isPending, setIsPending] = useState(false);
    const [error, setError] = useState("");

    const confirmDelete = async () => {
        setIsPending(true);
        setError("");
        try {
            const result = await deleteWorkflowAction(workflow.id);
            if (result.status === "deleted") {
                onClose();
                return;
            }
            setError(result.message);
        } catch {
            setError(
                "The server could not be reached. Check your connection and try again.",
            );
        }
        setIsPending(false);
    };

    return (
        <WorkflowDialog
            role="alertdialog"
            labelledBy={titleId}
            isPending={isPending}
            onClose={onClose}
        >
            <span className="flex size-10 items-center justify-center rounded-lg bg-destructive/10 text-destructive">
                <Trash2 className="size-5" aria-hidden="true" />
            </span>
            <h2 id={titleId} className="mt-4 text-base font-semibold">
                Delete workflow?
            </h2>
            <p className="mt-2 break-words text-sm leading-relaxed text-muted-foreground">
                <span className="font-medium text-foreground">
                    {workflow.name}
                </span>{" "}
                will be permanently deleted. This action cannot be undone.
            </p>
            {error && (
                <p role="alert" className="mt-3 text-xs text-destructive">
                    {error}
                </p>
            )}
            <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
                <button
                    type="button"
                    autoFocus
                    onClick={onClose}
                    disabled={isPending}
                    className="inline-flex h-10 items-center justify-center rounded-lg border border-border bg-background px-4 text-sm font-medium transition hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50"
                >
                    Cancel
                </button>
                <button
                    type="button"
                    onClick={() => void confirmDelete()}
                    disabled={isPending}
                    className="inline-flex h-10 items-center justify-center gap-2 rounded-lg bg-destructive px-4 text-sm font-medium text-white transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50"
                >
                    <Trash2 className="size-4" aria-hidden="true" />
                    {isPending ? "Deleting..." : "Delete workflow"}
                </button>
            </div>
        </WorkflowDialog>
    );
}
