/**
 * Pure functions over a run's events: keeping them in order without
 * duplicates, and deriving from them what the canvas and the timeline show.
 * Nothing is invented: a node's input, output, branch, usage and failure are
 * the ones in its events, and a node with no event is "pending".
 */
import type {
    WorkflowEvent,
    WorkflowRunStatus,
} from "@/features/workflows/run/run-data";
import type { ConditionHandle } from "@/features/workflows/workflows-data";

/**
 * "waiting": an approval node that needs a decision, or has one that the run
 * has not applied yet. "interrupted": started or waiting, and the run ended
 * without recording its end.
 */
export type NodeRunStatus =
    | "pending"
    | "running"
    | "waiting"
    | "succeeded"
    | "failed"
    | "skipped"
    | "interrupted";

export type NodeUsage = {
    inputTokens: number | null;
    outputTokens: number | null;
    totalTokens: number | null;
};

export type NodeRunView = {
    status: NodeRunStatus;
    input?: string;
    output?: string;
    branch?: ConditionHandle;
    usage?: NodeUsage | null;
    error?: { code: string; message: string };
    skipReason?: "branch_not_taken" | "run_failed";
    /** The decision recorded for an approval node. */
    decision?: "approved" | "rejected";
    startedAt?: string;
    endedAt?: string;
};

/**
 * Merges events by sequence number. An event is immutable once stored, so the
 * first copy of a sequence number wins and a repeat changes nothing. The same
 * array is returned when there is nothing new.
 */
export function mergeEvents(
    existing: readonly WorkflowEvent[],
    incoming: readonly WorkflowEvent[],
): readonly WorkflowEvent[] {
    const known = new Set(existing.map(({ seq }) => seq));
    const added: WorkflowEvent[] = [];
    for (const event of incoming) {
        if (known.has(event.seq)) continue;
        known.add(event.seq);
        added.push(event);
    }
    if (added.length === 0) return existing;
    return [...existing, ...added].sort((a, b) => a.seq - b.seq);
}

/**
 * The highest sequence number such that every event from 1 up to it is held.
 * Polling asks for what comes after it, so that a gap is filled and never
 * skipped over.
 */
export function contiguousSeq(events: readonly WorkflowEvent[]): number {
    let seq = 0;
    for (const event of events) {
        if (event.seq !== seq + 1) break;
        seq = event.seq;
    }
    return seq;
}

/** Every node of the run in the engine's order, with what is known of it. */
export function deriveNodeViews(
    events: readonly WorkflowEvent[],
    runStatus: WorkflowRunStatus | null,
): Record<string, NodeRunView> {
    const views: Record<string, NodeRunView> = {};
    const view = (nodeId: string) => (views[nodeId] ??= { status: "pending" });

    for (const event of events) {
        switch (event.type) {
            case "run.started":
                for (const nodeId of event.payload.nodeIds) view(nodeId);
                break;
            case "node.started": {
                const node = view(event.nodeId);
                node.status = "running";
                node.input = event.payload.input;
                node.startedAt = event.timestamp;
                break;
            }
            case "node.waiting":
                view(event.nodeId).status = "waiting";
                break;
            case "approval.decided":
                view(event.nodeId).decision = event.payload.decision;
                break;
            case "node.completed": {
                const node = view(event.nodeId);
                node.status = "succeeded";
                node.output = event.payload.output;
                node.branch = event.payload.branch;
                node.usage = event.payload.usage;
                node.endedAt = event.timestamp;
                break;
            }
            case "node.failed": {
                const node = view(event.nodeId);
                node.status = "failed";
                node.error = event.payload.error;
                node.endedAt = event.timestamp;
                break;
            }
            case "node.skipped": {
                const node = view(event.nodeId);
                node.status = "skipped";
                node.skipReason = event.payload.reason;
                node.endedAt = event.timestamp;
                break;
            }
            default:
                break;
        }
    }

    // A run that ended records no event for the node it was in: not for a node
    // that was running, nor for an approval that was waiting when the run was
    // cancelled or failed. The database says the run is over, so the node is
    // not running or waiting, and it did not finish. A paused run is not over:
    // it stopped at a boundary, or at an approval.
    if (
        runStatus !== null &&
        runStatus !== "running" &&
        runStatus !== "paused"
    ) {
        for (const node of Object.values(views)) {
            if (node.status === "running" || node.status === "waiting") {
                node.status = "interrupted";
            }
        }
    }
    return views;
}

export type TimelineEntry = {
    seq: number;
    type: WorkflowEvent["type"];
    timestamp: string;
    /** The node the event belongs to. Absent for events of the run itself. */
    nodeId?: string;
    summary: string;
    failure?: { code: string; message: string };
};

const skipText = {
    branch_not_taken: "Skipped: its branch was not taken",
    run_failed: "Skipped: the run had already failed",
} as const;

export function toTimeline(
    events: readonly WorkflowEvent[],
): TimelineEntry[] {
    return events.map((event): TimelineEntry => {
        const base = { seq: event.seq, type: event.type, timestamp: event.timestamp };
        switch (event.type) {
            case "run.started":
                return {
                    ...base,
                    summary: `Run started with ${event.payload.nodeIds.length} node${event.payload.nodeIds.length === 1 ? "" : "s"}`,
                };
            case "node.started":
                return { ...base, nodeId: event.nodeId, summary: "Started" };
            case "node.waiting":
                return {
                    ...base,
                    nodeId: event.nodeId,
                    summary: "Waiting for approval",
                };
            case "approval.decided":
                return {
                    ...base,
                    nodeId: event.nodeId,
                    summary:
                        event.payload.decision === "approved"
                            ? "Approved"
                            : "Rejected",
                };
            case "run.paused":
                return {
                    ...base,
                    summary:
                        event.payload.reason === "approval"
                            ? "Run paused for approval"
                            : "Run paused",
                };
            case "run.resumed":
                return { ...base, summary: "Run resumed" };
            case "node.completed":
                return {
                    ...base,
                    nodeId: event.nodeId,
                    summary: event.payload.branch
                        ? `Completed, took the ${event.payload.branch} branch`
                        : "Completed",
                };
            case "node.failed":
                return {
                    ...base,
                    nodeId: event.nodeId,
                    summary: "Failed",
                    failure: event.payload.error,
                };
            case "node.skipped":
                return {
                    ...base,
                    nodeId: event.nodeId,
                    summary: skipText[event.payload.reason],
                };
            case "run.succeeded":
                return { ...base, summary: "Run succeeded" };
            case "run.failed":
                return {
                    ...base,
                    // The node whose failure ended the run.
                    nodeId: event.payload.nodeId,
                    summary: "Run failed",
                    failure: event.payload.error,
                };
        }
    });
}
