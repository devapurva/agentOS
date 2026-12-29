"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Plus } from "lucide-react";
import { CreateWorkflowDialog } from "@/features/workflows/components/create-workflow-dialog";
import { buildWorkflowHref } from "@/features/workflows/workflows-data";

export function CreateWorkflowButton() {
    const router = useRouter();
    const [isOpen, setIsOpen] = useState(false);

    return (
        <>
            <button
                type="button"
                onClick={() => setIsOpen(true)}
                className="inline-flex h-10 w-fit shrink-0 items-center justify-center gap-2 rounded-lg bg-primary px-3.5 text-xs font-medium text-primary-foreground transition hover:brightness-110 sm:h-9"
            >
                <Plus className="size-4" aria-hidden="true" />
                Create Workflow
            </button>
            {isOpen && (
                <CreateWorkflowDialog
                    onClose={() => setIsOpen(false)}
                    onCreated={(id) => {
                        // Close first: this page stays mounted while hidden,
                        // so an open dialog would reappear on return.
                        setIsOpen(false);
                        router.push(buildWorkflowHref(id));
                    }}
                />
            )}
        </>
    );
}
