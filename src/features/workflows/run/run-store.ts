/**
 * The state of the run being watched in one open workflow, and the polling
 * that keeps it current. It is separate from the builder store on purpose:
 * what happens to a run is not an edit, so nothing here can mark the workflow
 * unsaved, and nothing here reads or writes the saved definition.
 *
 * The browser only ever talks to the run API. Polling asks for the events
 * after the last one held, one request at a time, and stops once the stored
 * status is terminal and every event has arrived. Closing the page never
 * cancels a run: only an explicit cancel does.
 */
import { createStore } from "zustand/vanilla";
import type { ApprovalDecision } from "@/features/workflows/engine/events";
import {
    buildStartRequest,
    isTerminalStatus,
    validateRunInput,
    type RunProblem,
    type RunSummary,
    type WorkflowEvent,
} from "@/features/workflows/run/run-data";
import type { RunApi } from "@/features/workflows/run/run-api";
import {
    contiguousSeq,
    deriveNodeViews,
    mergeEvents,
    type NodeRunView,
} from "@/features/workflows/run/run-state";

export const POLL_INTERVAL_MS = 1_000;
export const POLL_MAX_BACKOFF_MS = 15_000;
/** Extra polls allowed for events that the stored status says should exist. */
const MAX_CATCH_UP_POLLS = 5;

export type StartFailure = {
    kind: "invalid" | "refused" | "network";
    code: string;
    /** Messages explaining a refusal, such as why a workflow isn't ready. */
    issues: string[];
};

export type PollFailure = {
    /** "gone": the run can't be read any more, so polling has stopped. */
    kind: "network" | "server" | "gone";
    failures: number;
};

export type RunNotice = { tone: "info" | "error"; code: NoticeCode };
export type NoticeCode =
    | "cancel_requested"
    | "cancel_failed"
    | "cancelled"
    | "pause_requested"
    | "pause_failed"
    | "pause_not_running"
    | "pause_not_recorded"
    | "already_paused"
    | "pause_budget_exhausted"
    | "pause_limit_exceeded"
    | "decision_failed"
    | "decision_conflict"
    | "decision_limit_exceeded"
    | "resumed"
    | "resume_failed"
    | "resume_busy"
    | "resume_budget_exhausted"
    | "resume_limit_exceeded"
    | "approval_pending"
    | "recovered"
    | "recovery_refused"
    | "recovery_failed"
    | "already_finished"
    | "reconnected";

export type RunStorage = {
    get: () => string | null;
    set: (runId: string) => void;
    clear: () => void;
};

export type RunStoreDeps = {
    workflowId: string;
    api: RunApi;
    /** The saved revision of the open workflow. */
    getRevision: () => number;
    storage?: RunStorage;
    newKey?: () => string;
};

export type RunState = {
    phase: "idle" | "submitting" | "watching";
    runId: string | null;
    run: RunSummary | null;
    events: readonly WorkflowEvent[];
    /** The last event held with none missing before it. */
    lastSeq: number;
    nodes: Record<string, NodeRunView>;
    /** True until the first answer for a run that is being opened. */
    loading: boolean;
    /** True when the start returned an existing run instead of a new one. */
    existing: boolean;
    startFailure: StartFailure | null;
    pollFailure: PollFailure | null;
    action:
        | "idle"
        | "cancelling"
        | "recovering"
        | "pausing"
        | "deciding"
        | "resuming";
    cancelRequested: boolean;
    notice: RunNotice | null;

    start: (input: string) => Promise<void>;
    cancel: () => Promise<void>;
    recover: () => Promise<void>;
    /** Asks the running run to pause at its next node boundary. */
    pause: () => Promise<void>;
    /**
     * Decides the approval the run waits at, then continues the run. The
     * decision is recorded first and is final; if continuing fails, the run
     * stays paused with its decision, and continueRun tries again.
     */
    decide: (nodeId: string, decision: ApprovalDecision) => Promise<void>;
    /** Continues a paused run, or recovers one whose executor stopped. */
    continueRun: () => Promise<void>;
    /**
     * Starts or resumes watching: the run held, or the one remembered. It also
     * asks the server for the workflow's running run, which finds one that
     * this browser has forgotten.
     */
    resume: () => void;
    /**
     * Looks for the workflow's running run and, if there is one that is not
     * already shown, watches it. Returns whether it began watching one.
     */
    discover: () => Promise<boolean>;
    /** Polls now, instead of waiting, unless a request is already running. */
    refresh: () => void;
    /** Stops all activity. Does not stop the run on the server. */
    dispose: () => void;
    /** Forgets a finished run, so that the panel is ready for another. */
    clear: () => void;
    dismissNotice: () => void;
};

export type RunStore = ReturnType<typeof createRunStore>;

const empty = {
    runId: null,
    run: null,
    events: [] as readonly WorkflowEvent[],
    lastSeq: 0,
    nodes: {} as Record<string, NodeRunView>,
    loading: false,
    existing: false,
    pollFailure: null,
    action: "idle" as const,
    cancelRequested: false,
    notice: null,
};

const backoff = (failures: number) =>
    Math.min(POLL_INTERVAL_MS * 2 ** failures, POLL_MAX_BACKOFF_MS);

function toStartFailure(problem: RunProblem): StartFailure {
    return {
        kind: problem.code === "INVALID_INPUT" ? "invalid" : "refused",
        code: problem.code,
        issues: problem.issues,
    };
}

export function createRunStore({
    workflowId,
    api,
    getRevision,
    storage,
    newKey = () => crypto.randomUUID(),
}: RunStoreDeps) {
    // Not state: nothing renders from these.
    let timer: ReturnType<typeof setTimeout> | undefined;
    let inFlight: AbortController | undefined;
    /** Bumped whenever the watched run changes, so that late answers are dropped. */
    let generation = 0;
    let catchUpPolls = 0;
    /**
     * The attempt that got no answer. A retry of the same input and revision
     * reuses its key, so that a run the server did create is not created twice.
     */
    let unanswered: { key: string; input: string; revision: number } | null =
        null;
    /** The discovery under way. Callers share it instead of asking again. */
    let discovery: Promise<boolean> | undefined;
    let discoveryAbort: AbortController | undefined;

    return createStore<RunState>()((set, get) => {
        const stopTimers = () => {
            discoveryAbort?.abort();
            discoveryAbort = undefined;
            discovery = undefined;
            clearTimeout(timer);
            timer = undefined;
            inFlight?.abort();
            inFlight = undefined;
        };

        const schedule = (delay: number) => {
            clearTimeout(timer);
            timer = setTimeout(() => void poll(), delay);
        };

        /** Folds an answer into the state. Returns the new state's run. */
        const apply = (run: RunSummary, incoming: readonly WorkflowEvent[]) => {
            const events = mergeEvents(get().events, incoming);
            set({
                run,
                events,
                lastSeq: contiguousSeq(events),
                nodes: deriveNodeViews(events, run.status),
                cancelRequested:
                    get().cancelRequested || run.cancelRequestedAt !== null,
            });
        };

        async function poll() {
            timer = undefined;
            const { runId, lastSeq } = get();
            if (!runId || inFlight) return;

            const mine = generation;
            const controller = new AbortController();
            inFlight = controller;
            const result = await api.get(
                workflowId,
                runId,
                lastSeq,
                controller.signal,
            );
            if (mine !== generation) return;
            inFlight = undefined;

            if (result.kind === "ok") {
                apply(result.value.run, result.value.events);
                set({ loading: false, pollFailure: null });
                const { run, lastSeq: held } = get();
                // A paused run changes only when someone acts on it, and every
                // action asks for a poll, so polling stops there as it does at
                // an end. Other tabs' actions are seen by a refresh.
                if (
                    run &&
                    (isTerminalStatus(run.status) || run.status === "paused")
                ) {
                    // Every event the status accounts for must be here first.
                    if (held < run.lastSeq && catchUpPolls < MAX_CATCH_UP_POLLS) {
                        catchUpPolls += 1;
                        schedule(0);
                    }
                    return;
                }
                schedule(POLL_INTERVAL_MS);
                return;
            }

            if (
                result.kind === "problem" &&
                (result.problem.httpStatus === 404 ||
                    result.problem.httpStatus === 401)
            ) {
                // Not a hiccup: the run is gone, or the session is. What was
                // received stays on screen. A run that is gone is forgotten.
                if (result.problem.httpStatus === 404) storage?.clear();
                set({
                    loading: false,
                    pollFailure: { kind: "gone", failures: 1 },
                });
                return;
            }

            const failures = (get().pollFailure?.failures ?? 0) + 1;
            set({
                loading: false,
                pollFailure: {
                    kind: result.kind === "network" ? "network" : "server",
                    failures,
                },
            });
            // The events held are kept; only the pace slows, and it goes on.
            schedule(backoff(failures));
        }

        const watch = (runId: string, existing: boolean) => {
            stopTimers();
            generation += 1;
            catchUpPolls = 0;
            set({
                ...empty,
                runId,
                existing,
                phase: "watching",
                loading: true,
            });
            void poll();
        };

        /**
         * What is shown is replaced only by a run that is not already shown,
         * and only when nothing live is: a start in flight, or a run that is
         * still going, is never displaced.
         */
        const discover = (): Promise<boolean> => {
            if (discovery) return discovery;
            const controller = new AbortController();
            discoveryAbort = controller;
            const mine = generation;
            const attempt = (async () => {
                const result = await api.active(workflowId, controller.signal);
                if (mine !== generation || controller.signal.aborted) return false;
                // Not finding it is not an error: the browser carries on as
                // it was, and a failed look changes nothing.
                if (result.kind !== "ok" || result.value.run === null) return false;

                const { runId, run, phase } = get();
                const found = result.value.run.runId;
                if (phase === "submitting" || found === runId) return false;
                if (run && !isTerminalStatus(run.status)) return false;
                storage?.set(found);
                watch(found, true);
                return true;
            })().finally(() => {
                if (discovery === attempt) {
                    discovery = undefined;
                    discoveryAbort = undefined;
                }
            });
            discovery = attempt;
            return attempt;
        };

        /** Asks the server to continue the run, and shows what it answered. */
        const continueAfterDecision = async (mine: number) => {
            const { runId } = get();
            if (!runId) return;
            const result = await api.resume(workflowId, runId);
            if (mine !== generation) return;

            if (result.kind !== "ok") {
                const code =
                    result.kind === "problem" ? result.problem.code : null;
                // Budget and size refusals do not pass by themselves: a retry
                // would be refused again, so they are not offered as one.
                const notice: RunNotice =
                    code === "RUN_BEING_EXECUTED"
                        ? { tone: "info", code: "resume_busy" }
                        : code === "RUN_BUDGET_EXHAUSTED"
                          ? { tone: "error", code: "resume_budget_exhausted" }
                          : code === "RUN_LIMIT_EXCEEDED"
                            ? { tone: "error", code: "resume_limit_exceeded" }
                            : { tone: "error", code: "resume_failed" };
                set({ action: "idle", notice });
                get().refresh();
                return;
            }
            set({
                action: "idle",
                notice: {
                    tone: "info",
                    code: result.value.approvalPending
                        ? "approval_pending"
                        : "resumed",
                },
            });
            catchUpPolls = 0;
            get().refresh();
        };

        return {
            ...empty,
            phase: "idle",
            startFailure: null,

            discover,

            start: async (input) => {
                const { phase, run } = get();
                if (phase === "submitting") return;
                if (run && !isTerminalStatus(run.status)) return;

                const invalid = validateRunInput(input);
                if (invalid) {
                    set({
                        startFailure: { kind: "invalid", code: "INVALID_INPUT", issues: [invalid] },
                    });
                    return;
                }

                const revision = getRevision();
                const attempt =
                    unanswered &&
                    unanswered.input === input &&
                    unanswered.revision === revision
                        ? unanswered
                        : { key: newKey(), input, revision };
                unanswered = attempt;
                // Set before the request, so a second click is a no-op.
                set({ phase: "submitting", startFailure: null });

                const result = await api.start(
                    workflowId,
                    buildStartRequest(input, revision, attempt.key),
                );

                if (result.kind === "network") {
                    // The server may have started it. The same key is kept.
                    set({
                        phase: get().runId ? "watching" : "idle",
                        startFailure: { kind: "network", code: "NETWORK", issues: [] },
                    });
                    return;
                }
                unanswered = null;
                if (result.kind === "problem") {
                    set({
                        phase: get().runId ? "watching" : "idle",
                        startFailure: toStartFailure(result.problem),
                    });
                    // The workflow is already running, perhaps from a run this
                    // browser lost track of: show that one instead.
                    if (result.problem.code === "ALREADY_RUNNING") {
                        if (await discover()) {
                            set({
                                startFailure: null,
                                notice: { tone: "info", code: "reconnected" },
                            });
                        }
                    }
                    return;
                }
                storage?.set(result.value.runId);
                watch(result.value.runId, result.httpStatus === 200);
            },

            cancel: async () => {
                const { runId, run, action } = get();
                if (!runId || action !== "idle") return;
                if (!run || isTerminalStatus(run.status)) return;

                set({ action: "cancelling", notice: null });
                const mine = generation;
                const result = await api.cancel(workflowId, runId);
                if (mine !== generation) return;

                if (result.kind !== "ok") {
                    set({
                        action: "idle",
                        notice: { tone: "error", code: "cancel_failed" },
                    });
                    return;
                }
                const accepted = result.value.cancelRequested;
                set({
                    action: "idle",
                    cancelRequested: get().cancelRequested || accepted,
                    notice: {
                        tone: "info",
                        // A run that was not being executed ends at once.
                        code: accepted
                            ? "cancel_requested"
                            : result.value.status === "cancelled"
                              ? "cancelled"
                              : "already_finished",
                    },
                });
                // The run's end comes from the stored status, not from here.
                catchUpPolls = 0;
                get().refresh();
            },

            recover: async () => {
                const { runId, run, action } = get();
                if (!runId || action !== "idle") return;
                if (!run || isTerminalStatus(run.status)) return;

                set({ action: "recovering", notice: null });
                const mine = generation;
                const result = await api.recover(workflowId, runId);
                if (mine !== generation) return;

                if (result.kind !== "ok") {
                    set({
                        action: "idle",
                        notice: { tone: "error", code: "recovery_failed" },
                    });
                    return;
                }
                set({
                    action: "idle",
                    notice: {
                        tone: result.value.recovered ? "info" : "error",
                        code: result.value.recovered
                            ? "recovered"
                            : "recovery_refused",
                    },
                });
                catchUpPolls = 0;
                get().refresh();
            },

            pause: async () => {
                const { runId, run, action } = get();
                if (!runId || action !== "idle") return;
                if (!run || run.status !== "running") return;

                set({ action: "pausing", notice: null });
                const mine = generation;
                const result = await api.pause(workflowId, runId);
                if (mine !== generation) return;

                if (result.kind !== "ok") {
                    const code =
                        result.kind === "problem" ? result.problem.code : null;
                    set({
                        action: "idle",
                        notice: {
                            tone: "error",
                            code:
                                code === "RUN_BUDGET_EXHAUSTED"
                                    ? "pause_budget_exhausted"
                                    : code === "RUN_LIMIT_EXCEEDED"
                                      ? "pause_limit_exceeded"
                                      : "pause_failed",
                        },
                    });
                    return;
                }
                set({
                    action: "idle",
                    notice: result.value.pauseRequested
                        ? { tone: "info", code: "pause_requested" }
                        : // Still running and not recorded: a stop is on record.
                          result.value.status === "running"
                          ? { tone: "info", code: "pause_not_recorded" }
                          : // The request was carried out before it was read back.
                            result.value.status === "paused"
                            ? { tone: "info", code: "already_paused" }
                            : { tone: "info", code: "pause_not_running" },
                });
                get().refresh();
            },

            decide: async (nodeId, decision) => {
                const { runId, run, action } = get();
                if (!runId || action !== "idle") return;
                if (!run || run.status !== "paused") return;

                set({ action: "deciding", notice: null });
                const mine = generation;
                const decided = await api.decide(
                    workflowId,
                    runId,
                    nodeId,
                    decision,
                );
                if (mine !== generation) return;

                if (decided.kind !== "ok") {
                    const conflict =
                        decided.kind === "problem" &&
                        (decided.problem.code === "APPROVAL_ALREADY_DECIDED" ||
                            decided.problem.code === "APPROVAL_NOT_WAITING");
                    const full =
                        decided.kind === "problem" &&
                        decided.problem.code === "RUN_LIMIT_EXCEEDED";
                    set({
                        action: "idle",
                        notice: {
                            tone: "error",
                            code: conflict
                                ? "decision_conflict"
                                : full
                                  ? "decision_limit_exceeded"
                                  : "decision_failed",
                        },
                    });
                    // What is stored is the truth, whatever this page thought.
                    if (conflict) get().refresh();
                    return;
                }
                // Recorded. Continuing is a separate, retryable step.
                set({ action: "resuming" });
                await continueAfterDecision(mine);
            },

            continueRun: async () => {
                const { runId, run, action } = get();
                if (!runId || action !== "idle") return;
                if (!run || isTerminalStatus(run.status)) return;

                set({ action: "resuming", notice: null });
                await continueAfterDecision(generation);
            },

            resume: () => {
                const { runId, phase } = get();
                if (phase === "submitting") return;
                if (runId) {
                    get().refresh();
                } else {
                    const remembered = storage?.get();
                    if (remembered) watch(remembered, false);
                }
                // Whatever was remembered, the server knows if one is running.
                void discover();
            },

            refresh: () => {
                if (!get().runId || inFlight) return;
                clearTimeout(timer);
                void poll();
            },

            dispose: () => {
                // Late answers are dropped. The run itself is untouched.
                generation += 1;
                stopTimers();
            },

            clear: () => {
                const { run, pollFailure } = get();
                // A run still going can't be forgotten, unless it can no
                // longer be read at all.
                if (
                    run &&
                    !isTerminalStatus(run.status) &&
                    pollFailure?.kind !== "gone"
                ) {
                    return;
                }
                stopTimers();
                generation += 1;
                storage?.clear();
                set({ ...empty, phase: "idle", startFailure: null });
            },

            dismissNotice: () => set({ notice: null }),
        };
    });
}

/** A run ID remembered per workflow, so that a reload can pick the run up. */
export function createBrowserRunStorage(workflowId: string): RunStorage {
    const key = `agentos.workflow-run.${workflowId}`;
    return {
        get: () => {
            try {
                return window.localStorage.getItem(key);
            } catch {
                return null;
            }
        },
        set: (runId) => {
            try {
                window.localStorage.setItem(key, runId);
            } catch {
                // Private mode: the run still works, it just isn't remembered.
            }
        },
        clear: () => {
            try {
                window.localStorage.removeItem(key);
            } catch {
                // Nothing to forget.
            }
        },
    };
}
