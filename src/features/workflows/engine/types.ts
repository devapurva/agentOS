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
    NodeFailure,
    NodeOutput,
    SkipReason,
    WorkflowEvent,
} from "@/features/workflows/engine/events";
import type { ConditionHandle } from "@/features/workflows/workflows-data";
import type { AIUsage } from "@/lib/ai/types";

/** Applies to the run input and to every node output, in UTF-16 units. */
export const ENGINE_MAX_TEXT_LENGTH = 16_000;
export const ENGINE_MAX_AGENT_NODES = 5;
export const ENGINE_MAX_CONDITION_VALUE_LENGTH = 1_000;

export const conditionOperators = ["contains", "equals", "not_equals"] as const;
export type ConditionOperator = (typeof conditionOperators)[number];

/*
 * Node configuration is not part of the persisted definition yet, so it is
 * passed to the engine separately, keyed by node ID.
 */
export type AgentNodeConfig = { agentId: string };
export type ToolNodeConfig = { toolId: string };
export type ConditionNodeConfig = {
    operator: ConditionOperator;
    value: string;
};
export type NodeConfigs = Readonly<
    Record<string, AgentNodeConfig | ToolNodeConfig | ConditionNodeConfig>
>;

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

export type RunWorkflowOptions = {
    runId: string;
    /** Untrusted: validated before anything runs. */
    definition: unknown;
    /** Untrusted: a NodeConfigs object. */
    config: unknown;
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
};

export type RunResult =
    /** Nothing ran and no events were emitted. */
    | { status: "rejected"; issues: ReadinessIssue[] }
    | { status: "succeeded"; outputs: NodeOutput[] }
    | { status: "failed"; failure: NodeFailure };

export type RunStatus = Extract<
    ExecutionStatus,
    "running" | "succeeded" | "failed"
>;

export type NodeStatus =
    | "pending"
    | "running"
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
};

export type RunState = {
    runId: string;
    /** "running" also covers a history that stops before a terminal event. */
    status: RunStatus;
    input: string;
    nodes: Record<string, NodeState>;
    outputs?: NodeOutput[];
    failure?: NodeFailure;
};
