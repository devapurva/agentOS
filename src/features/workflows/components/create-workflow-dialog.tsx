"use client";

import { useId, useState, type FormEvent } from "react";
import { WorkflowDialog } from "@/features/workflows/components/workflow-dialog";
import { createWorkflowAction } from "@/features/workflows/workflows-actions";
import {
    WORKFLOW_DESCRIPTION_MAX_LENGTH,
    WORKFLOW_NAME_MAX_LENGTH,
} from "@/features/workflows/workflows-data";

const fieldClassName =
    "mt-1.5 w-full rounded-lg border border-input bg-background px-3 py-2 text-sm outline-none transition focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30";

export function CreateWorkflowDialog({
    onClose,
    onCreated,
}: {
    onClose: () => void;
    onCreated: (id: string) => void;
}) {
    const fieldId = useId();
    const [name, setName] = useState("");
    const [description, setDescription] = useState("");
    const [isPending, setIsPending] = useState(false);
    const [error, setError] = useState("");

    const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        if (isPending || !name.trim()) return;

        setIsPending(true);
        setError("");
        try {
            const result = await createWorkflowAction({ name, description });
            if (result.status === "created") {
                onCreated(result.id);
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
            labelledBy={`${fieldId}-title`}
            isPending={isPending}
            onClose={onClose}
        >
            <form onSubmit={(event) => void handleSubmit(event)}>
                <h2
                    id={`${fieldId}-title`}
                    className="text-base font-semibold"
                >
                    Create workflow
                </h2>
                <label
                    htmlFor={`${fieldId}-name`}
                    className="mt-5 block text-xs font-medium"
                >
                    Name
                </label>
                <input
                    id={`${fieldId}-name`}
                    autoFocus
                    required
                    maxLength={WORKFLOW_NAME_MAX_LENGTH}
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    className={fieldClassName}
                />
                <label
                    htmlFor={`${fieldId}-description`}
                    className="mt-4 block text-xs font-medium"
                >
                    Description (optional)
                </label>
                <textarea
                    id={`${fieldId}-description`}
                    rows={3}
                    maxLength={WORKFLOW_DESCRIPTION_MAX_LENGTH}
                    value={description}
                    onChange={(event) => setDescription(event.target.value)}
                    className={`${fieldClassName} resize-y`}
                />
                {error && (
                    <p role="alert" className="mt-3 text-xs text-destructive">
                        {error}
                    </p>
                )}
                <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
                    <button
                        type="button"
                        onClick={onClose}
                        disabled={isPending}
                        className="inline-flex h-10 items-center justify-center rounded-lg border border-border bg-background px-4 text-sm font-medium transition hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50"
                    >
                        Cancel
                    </button>
                    <button
                        type="submit"
                        disabled={isPending || !name.trim()}
                        className="inline-flex h-10 items-center justify-center rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                        {isPending ? "Creating..." : "Create workflow"}
                    </button>
                </div>
            </form>
        </WorkflowDialog>
    );
}
