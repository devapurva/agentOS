"use client";

import { workflowNodeAppearance } from "@/features/workflows/components/workflow-node-appearance";
import {
    workflowNodeLabels,
    workflowNodeTypes,
    type WorkflowNodeType,
} from "@/features/workflows/workflows-data";

export const NODE_DRAG_MIME_TYPE = "application/x-agentos-workflow-node";

export function NodePalette({
    onAdd,
}: {
    onAdd: (type: WorkflowNodeType) => void;
}) {
    return (
        <section
            aria-label="Add nodes"
            className="shrink-0 border-b border-border/70 p-3 lg:w-56 lg:overflow-y-auto lg:border-b-0 lg:border-r"
        >
            <h2 className="mb-2 text-[10px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
                Add nodes
            </h2>
            <ul className="flex gap-2 overflow-x-auto pb-1 lg:flex-col lg:overflow-x-visible lg:pb-0">
                {workflowNodeTypes.map((type) => {
                    const { Icon, className, description } =
                        workflowNodeAppearance[type];
                    return (
                        <li key={type} className="shrink-0">
                            <button
                                type="button"
                                draggable
                                onClick={() => onAdd(type)}
                                onDragStart={(event) => {
                                    event.dataTransfer.setData(
                                        NODE_DRAG_MIME_TYPE,
                                        type,
                                    );
                                    event.dataTransfer.effectAllowed = "copy";
                                }}
                                className="flex w-full items-center gap-2.5 rounded-lg border border-border bg-background p-2 text-left transition hover:bg-accent"
                            >
                                <span
                                    className={`flex size-7 shrink-0 items-center justify-center rounded-md ${className}`}
                                >
                                    <Icon
                                        className="size-3.5"
                                        aria-hidden="true"
                                    />
                                </span>
                                <span className="min-w-0">
                                    <span className="block whitespace-nowrap text-xs font-medium">
                                        {workflowNodeLabels[type]}
                                    </span>
                                    <span className="hidden text-[10px] leading-snug text-muted-foreground lg:block">
                                        {description}
                                    </span>
                                </span>
                            </button>
                        </li>
                    );
                })}
            </ul>
            <p className="mt-3 hidden text-[10px] leading-relaxed text-muted-foreground lg:block">
                Click a node to add it, or drag it onto the canvas.
            </p>
        </section>
    );
}
