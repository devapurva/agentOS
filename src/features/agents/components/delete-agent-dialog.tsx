"use client";

import { useEffect, useRef, type KeyboardEvent } from "react";
import { Trash2 } from "lucide-react";

type DeleteAgentDialogProps = {
    agentName: string;
    isPending?: boolean;
    onCancel: () => void;
    onConfirm: () => void;
};

export function DeleteAgentDialog({
    agentName,
    isPending = false,
    onCancel,
    onConfirm,
}: DeleteAgentDialogProps) {
    const dialogRef = useRef<HTMLDivElement>(null);
    const cancelRef = useRef<HTMLButtonElement>(null);
    const deleteRef = useRef<HTMLButtonElement>(null);

    useEffect(() => {
        const previouslyFocused = document.activeElement;
        cancelRef.current?.focus();

        return () => {
            if (previouslyFocused instanceof HTMLElement) {
                previouslyFocused.focus();
            }
        };
    }, []);

    const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
        if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            onCancel();
            return;
        }

        if (event.key !== "Tab") return;
        const first = cancelRef.current;
        const last = deleteRef.current;
        if (!first || !last) return;

        if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first.focus();
        } else if (!dialogRef.current?.contains(document.activeElement)) {
            event.preventDefault();
            first.focus();
        }
    };

    return (
        <div className="fixed inset-0 z-[100] grid place-items-center overflow-y-auto bg-black/55 p-4">
            <div
                ref={dialogRef}
                role="alertdialog"
                aria-modal="true"
                aria-labelledby="delete-agent-title"
                aria-describedby="delete-agent-description"
                onKeyDown={handleKeyDown}
                className="my-auto max-h-[calc(100dvh-2rem)] w-full max-w-md overflow-y-auto rounded-xl border border-border bg-card p-5 text-card-foreground shadow-2xl shadow-black/25 sm:p-6"
            >
                <span className="flex size-10 items-center justify-center rounded-lg bg-destructive/10 text-destructive">
                    <Trash2 className="size-5" aria-hidden="true" />
                </span>
                <h2
                    id="delete-agent-title"
                    className="mt-4 text-base font-semibold"
                >
                    Delete agent?
                </h2>
                <p
                    id="delete-agent-description"
                    className="mt-2 break-words text-sm leading-relaxed text-muted-foreground"
                >
                    <span className="font-medium text-foreground">
                        {agentName}
                    </span>{" "}
                    will be permanently deleted. This action cannot be undone.
                </p>
                <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
                    <button
                        ref={cancelRef}
                        type="button"
                        onClick={onCancel}
                        disabled={isPending}
                        className="inline-flex h-10 items-center justify-center rounded-lg border border-border bg-background px-4 text-sm font-medium transition hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                        Cancel
                    </button>
                    <button
                        ref={deleteRef}
                        type="button"
                        onClick={onConfirm}
                        disabled={isPending}
                        className="inline-flex h-10 items-center justify-center gap-2 rounded-lg bg-destructive px-4 text-sm font-medium text-white transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-destructive focus-visible:ring-offset-2 focus-visible:ring-offset-card"
                    >
                        <Trash2 className="size-4" aria-hidden="true" />
                        {isPending ? "Deleting..." : "Delete agent"}
                    </button>
                </div>
            </div>
        </div>
    );
}
