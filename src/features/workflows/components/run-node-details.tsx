"use client";

import { useState, type ReactNode } from "react";
import {
    nodeStatusAppearance,
    formatEventTime,
} from "@/features/workflows/run/run-appearance";
import type { NodeRunView } from "@/features/workflows/run/run-state";
import { StatusChip } from "@/features/workflows/components/run-status-chip";
import {
    workflowNodeLabels,
    type WorkflowNodeType,
} from "@/features/workflows/workflows-data";

const PREVIEW_LENGTH = 2_000;

/** Long values are cut for display until the user asks for all of it. */
function ValueBlock({ label, value }: { label: string; value: string }) {
    const [expanded, setExpanded] = useState(false);
    const long = value.length > PREVIEW_LENGTH;
    const shown = long && !expanded ? value.slice(0, PREVIEW_LENGTH) : value;

    return (
        <div>
            <h4 className="text-[11px] font-medium text-muted-foreground">
                {label}
            </h4>
            <pre
                tabIndex={0}
                aria-label={label}
                className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-border/70 bg-background px-2.5 py-2 font-mono text-[11px] leading-relaxed"
            >
                {shown === "" ? "(empty)" : shown}
            </pre>
            {long && (
                <button
                    type="button"
                    aria-expanded={expanded}
                    onClick={() => setExpanded((current) => !current)}
                    className="mt-1 text-[11px] font-medium text-primary hover:underline"
                >
                    {expanded
                        ? "Show less"
                        : `Show all ${value.length.toLocaleString("en-US")} characters`}
                </button>
            )}
        </div>
    );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
    return (
        <div className="flex flex-wrap gap-x-2 text-xs">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="min-w-0 break-words">{children}</dd>
        </div>
    );
}

const skipText = {
    branch_not_taken: "Its branch was not taken.",
    run_failed: "The run had already failed.",
} as const;

/**
 * What the run recorded for one node. Only what is in its events is shown.
 * toolId is the node's configuration on the canvas, given only when that is
 * the configuration the run used.
 */
export function RunNodeDetails({
    label,
    nodeType,
    view,
    runEnded,
    toolId,
    canvasDiffers,
}: {
    label: string;
    nodeType: WorkflowNodeType;
    view: NodeRunView | undefined;
    runEnded: boolean;
    toolId: string | null;
    canvasDiffers: boolean;
}) {
    const appearance = view && nodeStatusAppearance[view.status];
    const pendingLabel = runEnded ? "Not reached" : "Pending";

    return (
        <section aria-label="Node details" className="min-w-0 space-y-3">
            <div className="flex flex-wrap items-center gap-2">
                <h3 className="min-w-0 break-words text-sm font-semibold">
                    {label}
                </h3>
                <span className="text-[11px] text-muted-foreground">
                    {workflowNodeLabels[nodeType]}
                </span>
                {appearance && (
                    <StatusChip
                        appearance={appearance}
                        label={
                            view.status === "pending"
                                ? pendingLabel
                                : appearance.label
                        }
                    />
                )}
            </div>

            {canvasDiffers && (
                <p className="text-[11px] text-muted-foreground">
                    The canvas has changed since this run. Only what the run
                    recorded is shown.
                </p>
            )}

            {!view ? (
                <p className="text-xs text-muted-foreground">
                    This node isn&apos;t part of the run being shown.
                </p>
            ) : (
                <>
                    {toolId && (
                        <p className="text-xs">
                            Simulated tool:{" "}
                            <span className="font-mono">{toolId}</span>
                        </p>
                    )}
                    <dl className="space-y-1">
                        {view.startedAt && (
                            <Fact label="Started">
                                {formatEventTime(view.startedAt)}
                            </Fact>
                        )}
                        {view.endedAt && (
                            <Fact label="Ended">
                                {formatEventTime(view.endedAt)}
                            </Fact>
                        )}
                        {view.branch && (
                            <Fact label="Branch taken">{view.branch}</Fact>
                        )}
                        {view.decision && (
                            <Fact label="Decision">
                                {view.decision === "approved"
                                    ? "Approved"
                                    : "Rejected"}
                            </Fact>
                        )}
                        {view.skipReason && (
                            <Fact label="Skipped">{skipText[view.skipReason]}</Fact>
                        )}
                        {view.usage && (
                            <Fact label="Tokens">
                                {[
                                    ["in", view.usage.inputTokens],
                                    ["out", view.usage.outputTokens],
                                    ["total", view.usage.totalTokens],
                                ]
                                    .filter(([, count]) => count !== null)
                                    .map(([name, count]) => `${count} ${name}`)
                                    .join(" · ")}
                            </Fact>
                        )}
                    </dl>
                    {view.status === "waiting" && (
                        <p className="text-xs text-amber-700 dark:text-amber-400">
                            {view.decision
                                ? "A decision is recorded. The run applies it when it continues."
                                : "This step needs an approval before the run can go on."}
                        </p>
                    )}
                    {view.status === "interrupted" && (
                        <p className="text-xs text-amber-700 dark:text-amber-400">
                            This node started, and the run ended before it
                            recorded a result.
                        </p>
                    )}
                    {view.error && (
                        <div
                            role="alert"
                            className="break-words rounded-lg border border-destructive/30 bg-destructive/8 px-2.5 py-2 text-xs text-destructive"
                        >
                            <span className="font-mono">{view.error.code}</span>
                            {": "}
                            {view.error.message}
                        </div>
                    )}
                    {view.input !== undefined && (
                        <ValueBlock label="Input" value={view.input} />
                    )}
                    {view.output !== undefined && (
                        <ValueBlock label="Output" value={view.output} />
                    )}
                    {view.input === undefined && view.status === "pending" && (
                        <p className="text-xs text-muted-foreground">
                            {runEnded
                                ? "The run ended before this node was reached."
                                : "This node has not started yet."}
                        </p>
                    )}
                </>
            )}
        </section>
    );
}
