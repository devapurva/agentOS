/**
 * Contracts of the workflow execution engine.
 *
 * The engine is pure: it may not import React, Next.js, Zustand, Supabase or
 * anything that needs a browser or a server. Work with the outside world is
 * done by handlers and the event sink that the caller passes in.
 */
import type { ExecutionStatus } from "@/features/executions/executions-data";
import type { ReadinessIssue } from "@/features/workflows/engine/readiness";
import type {
    ApprovalDecision,
    NodeFailure,
    NodeOutput,
    PauseReason,
    SkipReason,
    WorkflowEvent,
} from "@/features/workflows/engine/events";
import type {
    AgentNodeConfig,
    ConditionHandle,
    ToolNodeConfig,
} from "@/features/workflows/workflows-data";
import type { AIUsage } from "@/lib/ai/types";

/** Applies to the run input and to every node output, in UTF-16 units. */
export const ENGINE_MAX_TEXT_LENGTH = 16_000;
export const ENGINE_MAX_AGENT_NODES = 5;

export type HandlerRequest<Config> = {
    runId: string;
    nodeId: string;
    input: string;
    config: Config;
};

export type HandlerResult = { output: string; usage?: AIUsage | null };

export type HandlerContext = {
    /**
     * Aborts when the run is cancelled or out of time. The engine then stops
     * waiting and ignores the result, but only the handler can stop the work
     * it started, such as a request to a provider.
     */
    signal: AbortSignal;
};

/**
 * Work the engine cannot do itself. Throw NodeExecutionError to record a
 * specific, user-safe failure; anything else is recorded generically.
 */
export type NodeHandlers = {
    agent: (
        request: HandlerRequest<AgentNodeConfig>,
        context: HandlerContext,
    ) => Promise<HandlerResult>;
    tool: (
        request: HandlerRequest<ToolNodeConfig>,
        context: HandlerContext,
    ) => Promise<HandlerResult>;
};

export class NodeExecutionError extends Error {
    constructor(
        readonly code: string,
        message: string,
    ) {
        super(message);
        this.name = "NodeExecutionError";
    }
}

/**
 * Failures the engine can record for a node it never started. Replay accepts
 * a pending node failing only with one of these.
 */
export const preStartFailureCodes = [
    "INPUT_TOO_LARGE",
    "RUN_TIMEOUT",
    "RUN_CANCELLED",
] as const;

/** The failure recorded for a node whose approval was rejected. */
export const APPROVAL_REJECTED_CODE = "APPROVAL_REJECTED";

export type PauseCheckRequest = {
    runId: string;
    /** The node that would start next if the run is not paused. */
    nextNodeId: string;
};

/**
 * Whether a pause has been requested. Asked only at a node boundary, just
 * before a node would start, and never while a node is working. If it
 * rejects, the run stops where it is and the run function rejects with that
 * error: the history then ends at a boundary, and the run can be resumed.
 */
export type PauseCheck = (request: PauseCheckRequest) => boolean | Promise<boolean>;

export type RunWorkflowOptions = {
    runId: string;
    /** Untrusted: validated, including node config, before anything runs. */
    definition: unknown;
    /** Untrusted: a string within the length limit. */
    input: unknown;
    handlers: NodeHandlers;
    /**
     * Ends the run as failed. An abort whose reason is a TimeoutError, as
     * from AbortSignal.timeout(), is recorded as RUN_TIMEOUT and any other as
     * RUN_CANCELLED. The caller owns any timer.
     */
    signal?: AbortSignal;
    /**
     * Receives every event in order and is awaited before the engine goes on.
     * If it rejects, the run stops and runWorkflow rejects with that error.
     */
    onEvent: (event: WorkflowEvent) => void | Promise<void>;
    now: () => Date;
    /** Asked before each node that would run. Without it a run is never paused. */
    shouldPause?: PauseCheck;
    /**
     * Lets the workflow contain approval nodes. Without it they are rejected
     * as unsupported, as before, because only a caller that can persist the
     * pause and resume the run later can offer them.
     */
    allowApprovals?: boolean;
};

export type ResumeWorkflowOptions = Omit<
    RunWorkflowOptions,
    "input" | "runId"
> & {
    runId: string;
    /**
     * The run's complete history from its first event, in order, exactly as
     * stored, including any approval decision recorded while it was paused.
     * Untrusted: validated against the definition before anything runs.
     */
    events: readonly unknown[];
};

export type RunResult =
    /** Nothing ran and no events were emitted. */
    | { status: "rejected"; issues: ReadinessIssue[] }
    | { status: "succeeded"; outputs: NodeOutput[] }
    | { status: "failed"; failure: NodeFailure }
    /**
     * The run stopped at a node boundary, or at an approval, and can be
     * resumed. Nothing failed and no node was skipped. For an approval,
     * nodeId is the node waiting for a decision; for a manual pause, the node
     * that would have started next.
     */
    | { status: "paused"; reason: PauseReason; nodeId: string };

export type ResumeResult =
    | RunResult
    /** Nothing ran and no events were emitted. */
    | {
          status: "not_resumable";
          reason: "finished" | "approval_pending";
      };

export type RunStatus =
    | Extract<ExecutionStatus, "running" | "succeeded" | "failed">
    | "paused";

export type NodeStatus =
    | "pending"
    | "running"
    /** An approval node that is waiting for, or has just received, a decision. */
    | "waiting"
    | "succeeded"
    | "failed"
    | "skipped";

export type NodeState = {
    status: NodeStatus;
    input?: string;
    output?: string;
    branch?: ConditionHandle;
    usage?: AIUsage | null;
    error?: { code: string; message: string };
    skipReason?: SkipReason;
    decision?: ApprovalDecision;
};

export type RunState = {
    runId: string;
    /**
     * "running" also covers a history that stops before a terminal event.
     * "paused" is a run whose last event is a pause, whether or not an
     * approval decision has been recorded since.
     */
    status: RunStatus;
    pauseReason?: PauseReason;
    input: string;
    nodes: Record<string, NodeState>;
    outputs?: NodeOutput[];
    failure?: NodeFailure;
};
