"use client";

import { useId, useMemo, useState } from "react";
import {
    ChevronDown,
    ChevronUp,
    CircleAlert,
    Play,
    Square,
    WifiOff,
} from "lucide-react";
import { useBuilderStore, useBuilderStoreApi } from "@/features/workflows/builder/builder-store-context";
import { RunNodeDetails } from "@/features/workflows/components/run-node-details";
import { StatusChip } from "@/features/workflows/components/run-status-chip";
import { RunTimeline } from "@/features/workflows/components/run-timeline";
import {
    RUN_INPUT_MAX_LENGTH,
    describeProblem,
    isTerminalStatus,
    validateRunInput,
} from "@/features/workflows/run/run-data";
import { runStatusAppearance, formatEventTime } from "@/features/workflows/run/run-appearance";
import { toTimeline } from "@/features/workflows/run/run-state";
import {
    useRunStore,
    useRunStoreApi,
} from "@/features/workflows/run/run-store-context";
import type {
    NoticeCode,
    StartFailure,
} from "@/features/workflows/run/run-store";

const buttonClass =
    "inline-flex h-9 items-center gap-2 rounded-lg border border-border bg-background px-3 text-xs font-medium transition hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50";

const noticeText: Record<NoticeCode, string> = {
    cancel_requested:
        "Stop requested. The run ends when it next checks, and this page keeps following it until then.",
    cancel_failed: "The stop request could not be sent. Try again.",
    already_finished: "The run had already finished.",
    recovered:
        "The run was marked interrupted. It was not resumed or run again.",
    recovery_refused:
        "The run was left as it is: the server still sees it making progress, or it has already ended.",
    recovery_failed: "The run could not be checked. Try again.",
    reconnected:
        "This workflow already had a run in progress, so it is shown here.",
};

function startFailureText(failure: StartFailure) {
    if (failure.kind === "network") {
        return "The server could not be reached, so it's unknown whether the run started. Running again is safe: it will not start a second run.";
    }
    return describeProblem({
        httpStatus: failure.code === "INTERNAL_ERROR" ? 500 : 400,
        code: failure.code,
        issues: failure.issues,
    });
}

export function RunPanel() {
    const runStore = useRunStoreApi();
    const builder = useBuilderStoreApi();
    const inputId = useId();
    const helpId = useId();
    const [input, setInput] = useState("");
    const [localError, setLocalError] = useState<string | null>(null);
    const [userOpen, setUserOpen] = useState<boolean | null>(null);

    const phase = useRunStore((state) => state.phase);
    const runId = useRunStore((state) => state.runId);
    const run = useRunStore((state) => state.run);
    const events = useRunStore((state) => state.events);
    const nodeViews = useRunStore((state) => state.nodes);
    const loading = useRunStore((state) => state.loading);
    const existing = useRunStore((state) => state.existing);
    const startFailure = useRunStore((state) => state.startFailure);
    const pollFailure = useRunStore((state) => state.pollFailure);
    const action = useRunStore((state) => state.action);
    const cancelRequested = useRunStore((state) => state.cancelRequested);
    const notice = useRunStore((state) => state.notice);

    const nodes = useBuilderStore((state) => state.nodes);
    const isDirty = useBuilderStore((state) => state.isDirty);
    const saveStatus = useBuilderStore((state) => state.saveStatus);
    const revision = useBuilderStore((state) => state.revision);

    const open = userOpen ?? runId !== null;
    const running = run !== null && !isTerminalStatus(run.status);
    const submitting = phase === "submitting";
    const runEnded = run !== null && isTerminalStatus(run.status);

    const labels = useMemo(
        () => new Map(nodes.map((node) => [node.id, node.data.label])),
        [nodes],
    );
    const labelFor = (nodeId: string) => labels.get(nodeId) ?? nodeId;
    const timeline = useMemo(() => toTimeline(events), [events]);
    const selected = nodes.find((node) => node.selected);

    // What stops a new run, in the words the user needs.
    const blockedReason = running
        ? "A run is in progress."
        : saveStatus === "saving"
          ? "Saving. Run again when it has finished."
          : saveStatus === "conflict"
            ? "This workflow was changed elsewhere. Reload it to run the latest version."
            : isDirty
              ? "Save your changes first. A run uses the saved workflow, not unsaved edits."
              : null;

    const submit = () => {
        const problem = validateRunInput(input);
        setLocalError(problem);
        if (problem) return;
        setUserOpen(true);
        void runStore.getState().start(input);
    };

    const statusAppearance = run ? runStatusAppearance[run.status] : null;
    const toolId =
        selected?.data.nodeType === "tool" &&
        run &&
        !isDirty &&
        run.workflowRevision === revision
            ? (selected.data.config?.toolId ?? null)
            : null;

    return (
        <section
            aria-label="Run and debugger"
            className="shrink-0 border-t border-border/70 bg-card"
        >
            <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                <button
                    type="button"
                    aria-expanded={open}
                    onClick={() => setUserOpen(!open)}
                    className="inline-flex items-center gap-2 rounded-lg px-1.5 py-1 text-xs font-semibold hover:bg-accent"
                >
                    {open ? (
                        <ChevronDown className="size-4" aria-hidden="true" />
                    ) : (
                        <ChevronUp className="size-4" aria-hidden="true" />
                    )}
                    Run
                </button>
                <p
                    role="status"
                    aria-live="polite"
                    className="flex min-w-0 items-center gap-2 text-[11px] text-muted-foreground"
                >
                    {loading && !run ? (
                        "Loading run…"
                    ) : statusAppearance && run ? (
                        <>
                            <StatusChip appearance={statusAppearance} />
                            {cancelRequested && running && (
                                <span>Stop requested</span>
                            )}
                        </>
                    ) : (
                        "No run yet"
                    )}
                </p>
            </div>

            {open && (
                <div className="max-h-[min(28rem,55dvh)] space-y-3 overflow-y-auto border-t border-border/60 px-3 py-3">
                    <div>
                        <label htmlFor={inputId} className="block text-xs font-medium">
                            Run input
                        </label>
                        <textarea
                            id={inputId}
                            value={input}
                            onChange={(event) => {
                                setInput(event.target.value);
                                setLocalError(null);
                            }}
                            rows={3}
                            aria-describedby={helpId}
                            aria-invalid={localError !== null}
                            disabled={submitting}
                            className="mt-1 max-h-40 w-full min-w-0 resize-y rounded-lg border border-input bg-background px-3 py-2 text-sm outline-none transition focus:border-ring focus:ring-2 focus:ring-ring/20 disabled:opacity-50"
                        />
                        <div
                            id={helpId}
                            className="mt-1 flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground"
                        >
                            <span>
                                {input.length.toLocaleString("en-US")} /{" "}
                                {RUN_INPUT_MAX_LENGTH.toLocaleString("en-US")}{" "}
                                characters · runs the saved version (revision{" "}
                                {revision})
                            </span>
                        </div>
                        {localError && (
                            <p role="alert" className="mt-1 text-xs text-destructive">
                                {localError}
                            </p>
                        )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                        <button
                            type="button"
                            onClick={submit}
                            data-testid="run-start"
                            disabled={submitting || blockedReason !== null}
                            aria-disabled={submitting || blockedReason !== null}
                            className="inline-flex h-9 items-center gap-2 rounded-lg bg-primary px-3.5 text-xs font-medium text-primary-foreground transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50"
                        >
                            <Play className="size-3.5" aria-hidden="true" />
                            {submitting ? "Starting…" : "Run"}
                        </button>
                        {running && (
                            <button
                                type="button"
                                onClick={() => void runStore.getState().cancel()}
                                disabled={cancelRequested || action !== "idle"}
                                className={buttonClass}
                            >
                                <Square className="size-3.5" aria-hidden="true" />
                                {cancelRequested ? "Stop requested" : "Stop run"}
                            </button>
                        )}
                        {runEnded && (
                            <button
                                type="button"
                                onClick={() => runStore.getState().clear()}
                                className={buttonClass}
                            >
                                Clear run
                            </button>
                        )}
                        {blockedReason && !running && (
                            <p className="text-[11px] text-muted-foreground">
                                {blockedReason}
                            </p>
                        )}
                    </div>

                    {startFailure && (
                        <div
                            role="alert"
                            className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/8 px-3 py-2 text-xs"
                        >
                            <CircleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                            <div className="min-w-0 break-words">
                                <p>{startFailureText(startFailure)}</p>
                                {startFailure.issues.length > 0 && (
                                    <ul className="mt-1 list-disc pl-4">
                                        {startFailure.issues.map((issue, index) => (
                                            <li key={index}>{issue}</li>
                                        ))}
                                    </ul>
                                )}
                            </div>
                        </div>
                    )}

                    {notice && (
                        <div
                            role={notice.tone === "error" ? "alert" : "status"}
                            className="flex items-start justify-between gap-2 rounded-lg border border-border bg-background px-3 py-2 text-xs"
                        >
                            <p className="break-words">{noticeText[notice.code]}</p>
                            <button
                                type="button"
                                onClick={() => runStore.getState().dismissNotice()}
                                className="shrink-0 font-medium text-primary hover:underline"
                            >
                                Dismiss
                            </button>
                        </div>
                    )}

                    {pollFailure && (
                        <div
                            role="alert"
                            className="flex flex-wrap items-start justify-between gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs"
                        >
                            <p className="flex min-w-0 items-start gap-2 break-words">
                                <WifiOff className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                                {pollFailure.kind === "gone"
                                    ? "This run can't be read any more. What was received is shown below."
                                    : "Updates are delayed: the run's progress couldn't be fetched. This is a connection problem, not a failure of the run, which carries on. Retrying."}
                            </p>
                            {pollFailure.kind === "gone" ? (
                                <button
                                    type="button"
                                    onClick={() => runStore.getState().clear()}
                                    className="font-medium text-primary hover:underline"
                                >
                                    Stop watching
                                </button>
                            ) : (
                                <button
                                    type="button"
                                    onClick={() => runStore.getState().refresh()}
                                    className="font-medium text-primary hover:underline"
                                >
                                    Retry now
                                </button>
                            )}
                        </div>
                    )}

                    {run && (
                        <div className="space-y-2">
                            <p className="break-words text-[11px] text-muted-foreground">
                                Run{" "}
                                <span className="font-mono">{run.id.slice(0, 8)}</span>
                                {" · revision "}
                                {run.workflowRevision}
                                {" · started "}
                                {formatEventTime(run.startedAt)}
                                {existing && " · this was already started with the same request"}
                            </p>
                            {runEnded && run.status !== "succeeded" && run.errorCode && (
                                <div
                                    role="alert"
                                    className="break-words rounded-lg border border-destructive/30 bg-destructive/8 px-3 py-2 text-xs"
                                >
                                    <span className="font-medium">
                                        {run.status === "cancelled"
                                            ? "The run was cancelled. "
                                            : "The run failed. "}
                                    </span>
                                    <span className="font-mono">{run.errorCode}</span>
                                    {run.errorMessage ? `: ${run.errorMessage}` : ""}
                                </div>
                            )}
                            {runEnded && run.status === "succeeded" && run.outputs && (
                                <p className="text-xs">
                                    The run produced {run.outputs.length} output
                                    {run.outputs.length === 1 ? "" : "s"}. Select an
                                    output node to read it.
                                </p>
                            )}
                            {running && (
                                <details className="rounded-lg border border-border/70 px-3 py-2 text-xs">
                                    <summary className="cursor-pointer font-medium">
                                        Run not progressing?
                                    </summary>
                                    <div className="mt-2 space-y-2">
                                        <p className="text-muted-foreground">
                                            Last recorded activity:{" "}
                                            {formatEventTime(run.heartbeatAt)}. If
                                            the server stopped working on this run,
                                            you can mark it interrupted. That ends
                                            it as failed so the workflow is free
                                            again. It does not resume or run it
                                            again, and the server refuses while
                                            the run is still making progress.
                                        </p>
                                        <button
                                            type="button"
                                            onClick={() => void runStore.getState().recover()}
                                            disabled={action !== "idle"}
                                            className={buttonClass}
                                        >
                                            {action === "recovering"
                                                ? "Checking…"
                                                : "Mark as interrupted"}
                                        </button>
                                    </div>
                                </details>
                            )}
                        </div>
                    )}

                    {!run && !loading && !startFailure && (
                        <p className="text-xs text-muted-foreground">
                            Nothing has run yet. Enter an input and choose Run.
                            Each node lights up on the canvas as it runs, and its
                            events are listed here.
                        </p>
                    )}

                    {(run || events.length > 0) && (
                        <div className="grid min-w-0 gap-4 lg:grid-cols-2">
                            <div className="min-w-0">
                                <h3 className="mb-2 text-xs font-semibold">
                                    Timeline
                                </h3>
                                <div className="max-h-72 overflow-y-auto">
                                    <RunTimeline
                                        entries={timeline}
                                        labelFor={labelFor}
                                        selectedNodeId={selected?.id ?? null}
                                        onSelectNode={(id) =>
                                            builder.getState().selectNode(id)
                                        }
                                    />
                                </div>
                            </div>
                            <div className="min-w-0">
                                {selected ? (
                                    <RunNodeDetails
                                        label={selected.data.label}
                                        nodeType={selected.data.nodeType}
                                        view={nodeViews[selected.id]}
                                        runEnded={runEnded}
                                        toolId={toolId}
                                        canvasDiffers={
                                            run !== null &&
                                            (isDirty ||
                                                run.workflowRevision !== revision)
                                        }
                                    />
                                ) : (
                                    <p className="text-xs text-muted-foreground">
                                        Select a node on the canvas, or an event in
                                        the timeline, to see its input and output.
                                    </p>
                                )}
                            </div>
                        </div>
                    )}
                </div>
            )}
        </section>
    );
}
