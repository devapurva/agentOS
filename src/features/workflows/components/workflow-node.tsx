"use client";

import { Handle, Position, type NodeProps } from "@xyflow/react";
import type { FlowNode } from "@/features/workflows/builder/flow-adapter";
import { StatusChip } from "@/features/workflows/components/run-status-chip";
import { nodeStatusAppearance } from "@/features/workflows/run/run-appearance";
import { useRunStore } from "@/features/workflows/run/run-store-context";
import { workflowNodeAppearance } from "@/features/workflows/components/workflow-node-appearance";
import {
    workflowNodeLabels,
    type ConditionHandle,
} from "@/features/workflows/workflows-data";

// React Flow's stylesheet is unlayered, so it wins over Tailwind utilities
// unless they are marked important.
const handleClassName = "size-3! border-2! border-card! bg-primary!";

const conditionBranches: { id: ConditionHandle; label: string }[] = [
    { id: "true", label: "True" },
    { id: "false", label: "False" },
];

export function WorkflowNodeCard({ id, data, selected }: NodeProps<FlowNode>) {
    const { Icon, className } = workflowNodeAppearance[data.nodeType];
    // Read from the run, not from the workflow: a run never edits the canvas.
    const runStatus = useRunStore((state) => state.nodes[id]?.status);
    const runEnded = useRunStore(
        (state) => state.run !== null && state.run.status !== "running",
    );
    const run = runStatus ? nodeStatusAppearance[runStatus] : null;

    return (
        <div
            className={`w-52 rounded-xl border bg-card text-card-foreground shadow-sm transition-colors ${run?.card || (selected ? "border-primary ring-2 ring-primary/25" : "border-border")} ${selected && run?.card ? "outline-2 outline-offset-2 outline-primary/60" : ""}`}
        >
            {data.nodeType !== "input" && (
                <Handle
                    type="target"
                    position={Position.Left}
                    className={handleClassName}
                />
            )}
            <div className="flex items-center gap-2.5 p-3">
                <span
                    className={`flex size-8 shrink-0 items-center justify-center rounded-lg ${className}`}
                >
                    <Icon className="size-4" aria-hidden="true" />
                </span>
                <div className="min-w-0">
                    <p className="truncate text-xs font-semibold">
                        {data.label}
                    </p>
                    <p className="mt-0.5 text-[10px] text-muted-foreground">
                        {workflowNodeLabels[data.nodeType]}
                    </p>
                </div>
            </div>
            {run && (runStatus !== "pending" || runEnded) && (
                <div className="px-3 pb-2">
                    <StatusChip
                        appearance={run}
                        label={
                            runStatus === "pending" ? "Not reached" : undefined
                        }
                    />
                </div>
            )}
            {data.nodeType === "condition" ? (
                <div className="border-t border-border/70 py-1.5">
                    {conditionBranches.map(({ id, label }) => (
                        <div
                            key={id}
                            className="relative px-3 py-1 text-right text-[10px] font-medium text-muted-foreground"
                        >
                            {label}
                            <Handle
                                id={id}
                                type="source"
                                position={Position.Right}
                                className={handleClassName}
                            />
                        </div>
                    ))}
                </div>
            ) : (
                data.nodeType !== "output" && (
                    <Handle
                        type="source"
                        position={Position.Right}
                        className={handleClassName}
                    />
                )
            )}
        </div>
    );
}
