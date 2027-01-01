"use client";

import { useId, useRef } from "react";
import { useAgents } from "@/features/agents/agents-context";
import { useBuilderStore } from "@/features/workflows/builder/builder-store-context";
import type { FlowNode } from "@/features/workflows/builder/flow-adapter";
import {
    WORKFLOW_CONDITION_VALUE_MAX_LENGTH,
    conditionOperators,
    simulatedToolIds,
    workflowNodeLabels,
    type ConditionOperator,
    type NodeConfigDraft,
    type SimulatedToolId,
} from "@/features/workflows/workflows-data";
import {
    UNSUPPORTED_TEXT_MESSAGE,
    isStorableText,
} from "@/features/workflows/workflows-schema";

const labelClass = "block text-xs font-medium";
const fieldClass =
    "w-full min-w-0 rounded-lg border border-input bg-background px-3 text-sm text-foreground outline-none transition focus:border-ring focus:ring-2 focus:ring-ring/20 disabled:cursor-not-allowed disabled:opacity-50";
const hintClass = "text-[11px] leading-relaxed text-muted-foreground";
const warningClass =
    "text-[11px] leading-relaxed text-amber-700 dark:text-amber-400";

const toolOptions: Record<
    SimulatedToolId,
    { label: string; description: string }
> = {
    uppercase: {
        label: "Uppercase",
        description: "Converts the text to capital letters.",
    },
    word_count: {
        label: "Word count",
        description: "Replaces the text with its number of words.",
    },
    sort_lines: {
        label: "Sort lines",
        description: "Sorts the lines of the text.",
    },
};

const operatorLabels: Record<ConditionOperator, string> = {
    contains: "Contains",
    equals: "Equals",
    not_equals: "Does not equal",
};

type FieldProps = {
    config: NodeConfigDraft;
    onChange: (config: NodeConfigDraft) => void;
};

export function clampToCodePointLimit(value: string, limit: number) {
    return Array.from(value).slice(0, limit).join("");
}

/** Settings for the selected node. Shown only when exactly one is selected. */
export function NodeInspector() {
    const node = useBuilderStore((state) => {
        const selected = state.nodes.filter((item) => item.selected);
        return selected.length === 1 ? selected[0] : null;
    });

    // Keyed, so that no field state carries over from one node to another.
    return node ? <InspectorPanel key={node.id} node={node} /> : null;
}

function InspectorPanel({ node }: { node: FlowNode }) {
    const setNodeConfig = useBuilderStore((state) => state.setNodeConfig);
    const titleId = useId();
    const panelRef = useRef<HTMLElement>(null);
    const { nodeType, label, config = {} } = node.data;
    const fields: FieldProps = {
        config,
        onChange: (next) => setNodeConfig(node.id, next),
    };

    return (
        // "nokey" stops React Flow from treating Backspace or Delete pressed
        // in here as a request to delete the selected node. tabIndex makes a
        // click on plain text move focus here, rather than to the page.
        <aside
            ref={panelRef}
            aria-labelledby={titleId}
            tabIndex={-1}
            className="nokey outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/40 max-h-[45%] shrink-0 space-y-3 overflow-y-auto border-t border-border/70 p-3 xl:max-h-none xl:w-72 xl:border-l xl:border-t-0"
        >
            <div className="min-w-0">
                <h2 id={titleId} className="truncate text-sm font-semibold">
                    {label}
                </h2>
                <p className="mt-0.5 text-[10px] text-muted-foreground">
                    {workflowNodeLabels[nodeType]}
                </p>
            </div>
            {nodeType === "agent" ? (
                <AgentFields
                    {...fields}
                    focusPanel={() => panelRef.current?.focus()}
                />
            ) : nodeType === "tool" ? (
                <ToolFields {...fields} />
            ) : nodeType === "condition" ? (
                <ConditionFields {...fields} />
            ) : (
                <>
                    <p className={hintClass}>Nothing to configure yet.</p>
                    {nodeType === "approval" && (
                        <p className={warningClass}>
                            Workflows with an approval step can&apos;t be run
                            yet.
                        </p>
                    )}
                </>
            )}
        </aside>
    );
}

function AgentFields({
    config,
    onChange,
    focusPanel,
}: FieldProps & { focusPanel: () => void }) {
    const { agents, loadStatus, loadError, retryLoad } = useAgents();
    const id = useId();
    const isLoaded = loadStatus === "loaded";
    const { agentId } = config;
    const selected = agents.find((agent) => agent.id === agentId?.toLowerCase());

    return (
        <div className="space-y-2">
            <label htmlFor={id} className={labelClass}>
                Agent
            </label>
            <select
                id={id}
                value={selected?.id ?? agentId ?? ""}
                disabled={!isLoaded}
                aria-describedby={`${id}-status`}
                onChange={(event) =>
                    onChange({ agentId: event.target.value || undefined })
                }
                className={`${fieldClass} h-10`}
            >
                <option value="">
                    {loadStatus === "loading"
                        ? "Loading agents..."
                        : "Select an agent"}
                </option>
                {agentId && !selected && (
                    <option value={agentId}>
                        {isLoaded ? "Unavailable agent" : "Saved agent"}
                    </option>
                )}
                {agents.map((agent) => (
                    <option key={agent.id} value={agent.id}>
                        {agent.name}
                        {agent.status === "Inactive" ? " (Inactive)" : ""}
                    </option>
                ))}
            </select>
            <div id={`${id}-status`} role="status" className="space-y-2">
                {loadStatus === "loading" && (
                    <p className={hintClass}>Loading your agents...</p>
                )}
                {(loadStatus === "error" || loadStatus === "signed-out") && (
                    <>
                        <p className="text-[11px] leading-relaxed text-destructive">
                            {loadStatus === "error"
                                ? loadError
                                : "Sign in again to load your agents."}
                        </p>
                        {loadStatus === "error" && (
                            <button
                                type="button"
                                onClick={() => {
                                    // This button unmounts while loading. Focus
                                    // would fall to the page, where Backspace
                                    // deletes the selected node.
                                    focusPanel();
                                    retryLoad();
                                }}
                                className="rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-medium transition hover:bg-accent"
                            >
                                Try again
                            </button>
                        )}
                    </>
                )}
                {isLoaded && agents.length === 0 && (
                    <p className={hintClass}>
                        You have no agents yet. Create one on the Agents page.
                    </p>
                )}
                {isLoaded && agentId && !selected && (
                    <p className={warningClass}>
                        The selected agent is no longer available. Choose
                        another one.
                    </p>
                )}
                {selected?.status === "Inactive" && (
                    <p className={warningClass}>
                        This agent is inactive. Activate it before running the
                        workflow.
                    </p>
                )}
                {isLoaded && agents.length > 0 && !agentId && (
                    <p className={hintClass}>
                        An agent is needed before this workflow can run.
                    </p>
                )}
            </div>
        </div>
    );
}

function ToolFields({ config, onChange }: FieldProps) {
    const id = useId();
    const { toolId } = config;

    return (
        <div className="space-y-2">
            <label htmlFor={id} className={labelClass}>
                Tool
            </label>
            <select
                id={id}
                value={toolId ?? ""}
                aria-describedby={`${id}-hint`}
                onChange={(event) =>
                    onChange({
                        toolId: simulatedToolIds.find(
                            (option) => option === event.target.value,
                        ),
                    })
                }
                className={`${fieldClass} h-10`}
            >
                <option value="">Select a tool</option>
                {simulatedToolIds.map((option) => (
                    <option key={option} value={option}>
                        {toolOptions[option].label}
                    </option>
                ))}
            </select>
            <p id={`${id}-hint`} className={hintClass}>
                {toolId
                    ? `${toolOptions[toolId].description} This tool is simulated.`
                    : "A tool is needed before this workflow can run."}
            </p>
        </div>
    );
}

function ConditionFields({ config, onChange }: FieldProps) {
    const id = useId();
    const { operator, value = "" } = config;
    const isUnsupported = !isStorableText(value);

    return (
        <div className="space-y-3">
            <div className="space-y-2">
                <label htmlFor={`${id}-operator`} className={labelClass}>
                    Operator
                </label>
                <select
                    id={`${id}-operator`}
                    value={operator ?? ""}
                    onChange={(event) =>
                        onChange({
                            ...config,
                            operator: conditionOperators.find(
                                (option) => option === event.target.value,
                            ),
                        })
                    }
                    className={`${fieldClass} h-10`}
                >
                    <option value="">Select an operator</option>
                    {conditionOperators.map((option) => (
                        <option key={option} value={option}>
                            {operatorLabels[option]}
                        </option>
                    ))}
                </select>
            </div>
            <div className="space-y-2">
                <label htmlFor={`${id}-value`} className={labelClass}>
                    Value
                </label>
                {/* A textarea, because a text input would drop line breaks. */}
                <textarea
                    id={`${id}-value`}
                    rows={3}
                    value={value}
                    aria-invalid={isUnsupported}
                    aria-describedby={`${id}-hint`}
                    onChange={(event) => {
                        const nextValue = clampToCodePointLimit(
                            event.target.value,
                            WORKFLOW_CONDITION_VALUE_MAX_LENGTH,
                        );
                        onChange({
                            ...config,
                            value: nextValue || undefined,
                        });
                    }}
                    className={`${fieldClass} resize-y py-2`}
                />
                <p id={`${id}-hint`} className={hintClass}>
                    Matched exactly, including capitals and spaces.{" "}
                    <span className="tabular-nums">
                        {[...value].length}/
                        {WORKFLOW_CONDITION_VALUE_MAX_LENGTH}
                    </span>
                </p>
            </div>
            <div role="status">
                {isUnsupported ? (
                    <p className="text-[11px] leading-relaxed text-destructive">
                        {UNSUPPORTED_TEXT_MESSAGE}
                    </p>
                ) : (
                    (!operator || !value) && (
                        <p className={warningClass}>
                            An operator and a value are needed before this
                            workflow can run.
                        </p>
                    )
                )}
            </div>
        </div>
    );
}
