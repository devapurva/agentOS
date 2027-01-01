"use client";

import { useState } from "react";
import Link from "next/link";
import { ArrowRight, Network, Trash2 } from "lucide-react";
import { ExecutionDate } from "@/features/executions/components/execution-date";
import { DeleteWorkflowDialog } from "@/features/workflows/components/delete-workflow-dialog";
import {
    buildWorkflowHref,
    type WorkflowSummary,
} from "@/features/workflows/workflows-data";

export function WorkflowList({ workflows }: { workflows: WorkflowSummary[] }) {
    const [workflowToDelete, setWorkflowToDelete] =
        useState<WorkflowSummary | null>(null);

    if (workflows.length === 0) {
        return (
            <div className="flex min-h-64 flex-col items-center justify-center rounded-xl border border-dashed border-border bg-card/40 px-6 py-10 text-center">
                <span className="flex size-11 items-center justify-center rounded-xl border border-border bg-card text-muted-foreground">
                    <Network className="size-5" aria-hidden="true" />
                </span>
                <h2 className="mt-4 text-sm font-semibold">No workflows yet</h2>
                <p className="mt-1 max-w-sm text-xs leading-relaxed text-muted-foreground">
                    Create your first workflow to start connecting steps on the
                    canvas.
                </p>
            </div>
        );
    }

    return (
        <>
            <p className="mb-3 text-xs text-muted-foreground">
                {workflows.length}{" "}
                {workflows.length === 1 ? "workflow" : "workflows"}
            </p>
            <ul className="grid min-w-0 gap-3 sm:grid-cols-2 xl:grid-cols-3">
                {workflows.map((workflow) => (
                    <li
                        key={workflow.id}
                        className="flex min-w-0 flex-col rounded-xl border border-border/80 bg-card p-4"
                    >
                        <h2 className="truncate text-sm font-semibold">
                            {workflow.name}
                        </h2>
                        <p className="mt-1 line-clamp-2 min-h-8 break-words text-xs leading-relaxed text-muted-foreground">
                            {workflow.description || "No description"}
                        </p>
                        <p className="mt-3 text-[11px] text-muted-foreground">
                            Updated{" "}
                            <ExecutionDate isoDate={workflow.updatedAt} />
                        </p>
                        <div className="mt-4 flex items-center justify-between gap-2 border-t border-border/70 pt-3">
                            <Link
                                href={buildWorkflowHref(workflow.id)}
                                aria-label={`Open ${workflow.name}`}
                                className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-background px-3 py-2 text-xs font-medium transition hover:bg-accent"
                            >
                                Open
                                <ArrowRight
                                    className="size-3.5"
                                    aria-hidden="true"
                                />
                            </Link>
                            <button
                                type="button"
                                aria-label={`Delete ${workflow.name}`}
                                onClick={() => setWorkflowToDelete(workflow)}
                                className="rounded-lg p-2 text-muted-foreground transition hover:bg-destructive/10 hover:text-destructive"
                            >
                                <Trash2 className="size-4" aria-hidden="true" />
                            </button>
                        </div>
                    </li>
                ))}
            </ul>
            {workflowToDelete && (
                <DeleteWorkflowDialog
                    workflow={workflowToDelete}
                    onClose={() => setWorkflowToDelete(null)}
                />
            )}
        </>
    );
}
