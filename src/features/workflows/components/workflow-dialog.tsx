"use client";

import { useEffect, useRef, type ReactNode } from "react";

/**
 * Modal shell for the workflow dialogs. The native dialog element provides
 * the focus trap, Escape handling and focus restoration.
 */
export function WorkflowDialog({
    role,
    labelledBy,
    isPending,
    onClose,
    children,
}: {
    role?: "alertdialog";
    labelledBy: string;
    /** Prevents dismissal while an operation is running. */
    isPending: boolean;
    onClose: () => void;
    children: ReactNode;
}) {
    const dialogRef = useRef<HTMLDialogElement>(null);

    useEffect(() => {
        const dialog = dialogRef.current;
        dialog?.showModal();
        return () => dialog?.close();
    }, []);

    return (
        <dialog
            ref={dialogRef}
            role={role}
            aria-labelledby={labelledBy}
            onCancel={(event) => {
                // React state decides when the dialog closes.
                event.preventDefault();
                if (!isPending) onClose();
            }}
            className="m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-md overflow-y-auto rounded-xl border border-border bg-card p-5 text-card-foreground shadow-2xl shadow-black/25 backdrop:bg-black/55 sm:p-6"
        >
            {children}
        </dialog>
    );
}
