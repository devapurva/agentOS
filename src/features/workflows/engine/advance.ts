/**
 * The one loop that moves a run forward, whether the run is new or resumed
 * from its history. It starts at a cursor with the results already known, so
 * a resumed run never repeats a finished node.
 */
import {
    handlerResultSchema,
    type ApprovalDecision,
    type NodeFailure,
    type NodeOutput,
    type WorkflowEvent,
} from "@/features/workflows/engine/events";
import { boundNodeError } from "@/features/workflows/engine/errors";
import { compareIds } from "@/features/workflows/engine/order";
import type { RunnableNode } from "@/features/workflows/engine/readiness";
import {
    APPROVAL_REJECTED_CODE,
    ENGINE_MAX_TEXT_LENGTH,
    NodeExecutionError,
    type HandlerResult,
    type NodeHandlers,
    type PauseCheck,
    type RunResult,
} from "@/features/workflows/engine/types";
import type {
    ConditionHandle,
    ConditionNodeConfig,
    WorkflowEdge,
} from "@/features/workflows/workflows-data";
import { isStorableText } from "@/features/workflows/workflows-schema";

const JOIN_SEPARATOR = "\n\n";

export type NodeResult = HandlerResult & { branch?: ConditionHandle };

/** An event without the fields that emit() fills in. */
export type EventDraft = WorkflowEvent extends infer Event
    ? Event extends WorkflowEvent
        ? Omit<Event, "runId" | "seq" | "timestamp">
        : never
    : never;

export function evaluateCondition(
    input: string,
    { operator, value }: ConditionNodeConfig,
): boolean {
    switch (operator) {
        case "contains":
            return input.includes(value);
        case "equals":
            return input === value;
        case "not_equals":
            return input !== value;
    }
}

/**
 * The edges that were taken into a node: those whose source succeeded and,
 * for a condition, chose the edge's branch. In a fixed order.
 */
export function selectIncoming(
    nodeId: string,
    edges: readonly WorkflowEdge[],
    results: ReadonlyMap<string, NodeResult>,
) {
    return edges
        .filter((edge) => {
            const source = results.get(edge.source);
            return (
                edge.target === nodeId &&
                source !== undefined &&
                source.branch === edge.sourceHandle
            );
        })
        .sort((a, b) => compareIds(a.source, b.source));
}

/** What a node receives, or null if it is not reached and so is skipped. */
export function gatherInput(
    node: RunnableNode,
    edges: readonly WorkflowEdge[],
    results: ReadonlyMap<string, NodeResult>,
    runInput: string,
): string | null {
    if (node.type === "input") return runInput;
    const incoming = selectIncoming(node.id, edges, results);
    if (incoming.length === 0) return null;
    return incoming
        .map((edge) => (results.get(edge.source) as NodeResult).output)
        .join(JOIN_SEPARATOR);
}

function abortError(signal: AbortSignal) {
    const reason: unknown = signal.reason;
    const timedOut =
        typeof reason === "object" &&
        reason !== null &&
        "name" in reason &&
        reason.name === "TimeoutError";
    return timedOut
        ? new NodeExecutionError("RUN_TIMEOUT", "The run took too long.")
        : new NodeExecutionError("RUN_CANCELLED", "The run was cancelled.");
}

/**
 * Starts the work unless the signal has aborted, and stops waiting for it as
 * soon as it does. Whatever the work does afterwards is ignored.
 */
function runUnlessAborted<T>(
    signal: AbortSignal,
    work: () => Promise<T>,
): Promise<T> {
    return new Promise<T>((resolve, reject) => {
        if (signal.aborted) {
            reject(abortError(signal));
            return;
        }
        const onAbort = () => reject(abortError(signal));
        // Registered before the work starts, so an abort always rejects first,
        // even one made by the handler itself. Later settlements do nothing.
        signal.addEventListener("abort", onAbort, { once: true });
        // The inner promise also turns a synchronous throw into a rejection.
        new Promise<T>((settle) => settle(work()))
            .then(resolve, reject)
            .finally(() => signal.removeEventListener("abort", onAbort));
    });
}

async function executeNode(
    runId: string,
    node: Exclude<RunnableNode, { type: "approval" }>,
    input: string,
    handlers: NodeHandlers,
    signal: AbortSignal,
): Promise<NodeResult> {
    switch (node.type) {
        case "input":
        case "output":
            return { output: input };
        case "condition":
            return {
                output: input,
                branch: evaluateCondition(input, node.config)
                    ? "true"
                    : "false",
            };
        case "agent":
        case "tool": {
            const request = { runId, nodeId: node.id, input };
            const result = await runUnlessAborted(signal, () =>
                node.type === "agent"
                    ? handlers.agent(
                          { ...request, config: { ...node.config } },
                          { signal },
                      )
                    : handlers.tool(
                          { ...request, config: { ...node.config } },
                          { signal },
                      ),
            );
            // Anything malformed would make the history impossible to replay.
            const parsed = handlerResultSchema.safeParse(result);
            if (!parsed.success) {
                throw new NodeExecutionError(
                    "INVALID_OUTPUT",
                    "The node returned an invalid result.",
                );
            }
            return parsed.data;
        }
    }
}

function describeError(error: unknown) {
    // Only a NodeExecutionError is trusted for its code, and even its message
    // is cleaned and cut: a handler decides what is said, not how much.
    return boundNodeError(
        error instanceof NodeExecutionError
            ? { code: error.code, message: error.message }
            : null,
    );
}

/** What is known of a run when the loop takes over. */
export type Progress = {
    runInput: string;
    /** Only nodes that succeeded have an entry. */
    results: Map<string, NodeResult>;
    outputs: NodeOutput[];
    failure?: NodeFailure;
    /** The first node, in execution order, that is not finished. */
    cursor: number;
    /** The node at the cursor started earlier and never finished. */
    inFlight?: boolean;
    /** The decision recorded for the approval node at the cursor. */
    decision?: ApprovalDecision;
};

export type AdvanceContext = {
    runId: string;
    /** In execution order. */
    nodes: readonly RunnableNode[];
    edges: readonly WorkflowEdge[];
    handlers: NodeHandlers;
    signal: AbortSignal;
    shouldPause?: PauseCheck;
    emit: (draft: EventDraft) => Promise<void>;
};

/**
 * Carries a run from the cursor to its end, or to the next pause. A node runs
 * when at least one incoming edge was taken (the input node always runs),
 * otherwise it is skipped. The first failure ends the run, and so does an
 * abort noticed before a node starts or while a handler is working.
 *
 * A pause is requested only before a node that would run, so it never
 * interrupts work, never leaves a node half done and never hides the end of a
 * finished run. An approval node pauses the run on its own.
 */
export async function advance(
    { runId, nodes, edges, handlers, signal, shouldPause, emit }: AdvanceContext,
    progress: Progress,
): Promise<RunResult> {
    const { results, outputs, runInput } = progress;
    const fail = async (nodeId: string, error: unknown) => {
        progress.failure = { nodeId, error: describeError(error) };
        await emit({
            type: "node.failed",
            nodeId,
            payload: { error: { ...progress.failure.error } },
        });
    };

    for (let index = progress.cursor; index < nodes.length; index++) {
        const node = nodes[index];
        const resumed = index === progress.cursor;
        const nodeInput = gatherInput(node, edges, results, runInput);

        if (progress.failure || nodeInput === null) {
            await emit({
                type: "node.skipped",
                nodeId: node.id,
                payload: {
                    reason: progress.failure ? "run_failed" : "branch_not_taken",
                },
            });
            continue;
        }

        // The approval was decided while the run was away, and is applied now.
        if (resumed && progress.decision) {
            if (progress.decision === "approved") {
                const result = { output: nodeInput };
                results.set(node.id, result);
                await emit({
                    type: "node.completed",
                    nodeId: node.id,
                    payload: { ...result },
                });
            } else {
                await fail(
                    node.id,
                    new NodeExecutionError(
                        APPROVAL_REJECTED_CODE,
                        "The approval was rejected.",
                    ),
                );
            }
            continue;
        }

        // Checked before the node starts, so neither the event history nor a
        // handler ever receives an oversized input.
        const blocked = signal.aborted
            ? abortError(signal)
            : nodeInput.length > ENGINE_MAX_TEXT_LENGTH
              ? new NodeExecutionError(
                    "INPUT_TOO_LARGE",
                    `The node input is longer than ${ENGINE_MAX_TEXT_LENGTH} characters.`,
                )
              : null;
        if (blocked) {
            await fail(node.id, blocked);
            continue;
        }

        // An in-flight node is taken up again before anything else, so the
        // run is not paused with a node half done.
        if (
            !(resumed && progress.inFlight) &&
            shouldPause &&
            (await shouldPause({ runId, nextNodeId: node.id }))
        ) {
            await emit({ type: "run.paused", payload: { reason: "manual" } });
            return { status: "paused", reason: "manual", nodeId: node.id };
        }

        await emit({
            type: "node.started",
            nodeId: node.id,
            payload: { input: nodeInput },
        });

        if (node.type === "approval") {
            await emit({ type: "node.waiting", nodeId: node.id, payload: {} });
            await emit({
                type: "run.paused",
                payload: { reason: "approval" },
            });
            return { status: "paused", reason: "approval", nodeId: node.id };
        }

        let result: NodeResult;
        try {
            result = await executeNode(
                runId,
                node,
                nodeInput,
                handlers,
                signal,
            );
            if (result.output.length > ENGINE_MAX_TEXT_LENGTH) {
                throw new NodeExecutionError(
                    "OUTPUT_TOO_LARGE",
                    `The node output is longer than ${ENGINE_MAX_TEXT_LENGTH} characters.`,
                );
            }
            if (!isStorableText(result.output)) {
                throw new NodeExecutionError(
                    "INVALID_OUTPUT",
                    "The node output contains characters that can't be saved.",
                );
            }
        } catch (error) {
            await fail(node.id, error);
            continue;
        }

        results.set(node.id, result);
        if (node.type === "output") {
            outputs.push({ nodeId: node.id, output: result.output });
        }
        await emit({
            type: "node.completed",
            nodeId: node.id,
            payload: { ...result },
        });
    }

    const { failure } = progress;
    if (failure) {
        await emit({ type: "run.failed", payload: structuredClone(failure) });
        return { status: "failed", failure };
    }

    // Readiness guarantees an output. Never record success without one.
    if (outputs.length === 0) {
        throw new Error("The run finished without producing an output.");
    }
    outputs.sort((a, b) => compareIds(a.nodeId, b.nodeId));
    await emit({
        type: "run.succeeded",
        payload: { outputs: structuredClone(outputs) },
    });
    return { status: "succeeded", outputs };
}
