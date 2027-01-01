import {
    handlerResultSchema,
    type NodeFailure,
    type NodeOutput,
    type WorkflowEvent,
} from "@/features/workflows/engine/events";
import { compareIds } from "@/features/workflows/engine/order";
import {
    checkReadiness,
    type RunnableNode,
} from "@/features/workflows/engine/readiness";
import {
    ENGINE_MAX_TEXT_LENGTH,
    NodeExecutionError,
    type ConditionNodeConfig,
    type HandlerResult,
    type NodeHandlers,
    type RunResult,
    type RunWorkflowOptions,
} from "@/features/workflows/engine/types";
import type { ConditionHandle } from "@/features/workflows/workflows-data";
import {
    UNSUPPORTED_TEXT_MESSAGE,
    isStorableText,
} from "@/features/workflows/workflows-schema";

const JOIN_SEPARATOR = "\n\n";

type NodeResult = HandlerResult & { branch?: ConditionHandle };

/** An event without the fields that emit() fills in. */
type EventDraft = WorkflowEvent extends infer Event
    ? Event extends WorkflowEvent
        ? Omit<Event, "runId" | "seq" | "timestamp">
        : never
    : never;

function evaluateCondition(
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
    node: RunnableNode,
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
    // Only messages written to be shown are kept; others may contain secrets.
    return error instanceof NodeExecutionError &&
        isStorableText(error.code) &&
        isStorableText(error.message)
        ? { code: error.code, message: error.message }
        : { code: "NODE_FAILED", message: "The node could not be completed." };
}

/**
 * Runs a workflow one node at a time. A node runs when at least one incoming
 * edge was taken (the input node always runs), otherwise it is skipped. The
 * first failure ends the run, and so does an abort noticed before a node
 * starts or while a handler is working.
 */
export async function runWorkflow({
    runId,
    definition,
    config,
    input,
    handlers,
    onEvent,
    now,
    signal = new AbortController().signal,
}: RunWorkflowOptions): Promise<RunResult> {
    // Replay rejects such a history, so fail before writing any of it.
    if (!runId || !isStorableText(runId)) {
        throw new TypeError("A run needs a valid ID.");
    }

    const readiness = checkReadiness(definition, config);
    if (!readiness.ready) {
        return { status: "rejected", issues: readiness.issues };
    }
    const reject = (
        code: "invalid_input" | "input_too_long",
        message: string,
    ): RunResult => ({ status: "rejected", issues: [{ code, message }] });

    if (typeof input !== "string") {
        return reject("invalid_input", "The input must be text.");
    }
    if (input.length > ENGINE_MAX_TEXT_LENGTH) {
        return reject(
            "input_too_long",
            `The input must be ${ENGINE_MAX_TEXT_LENGTH} characters or fewer.`,
        );
    }
    if (!isStorableText(input)) {
        return reject("invalid_input", UNSUPPORTED_TEXT_MESSAGE);
    }

    const { nodes, edges } = readiness;
    let seq = 0;
    const emit = async (draft: EventDraft) => {
        seq += 1;
        await onEvent({
            ...draft,
            runId,
            seq,
            timestamp: now().toISOString(),
        } as WorkflowEvent);
    };

    await emit({
        type: "run.started",
        payload: { input, nodeIds: nodes.map(({ id }) => id) },
    });

    /** Only nodes that succeeded have an entry. */
    const results = new Map<string, NodeResult>();
    const outputs: NodeOutput[] = [];
    let failure: NodeFailure | undefined;
    const fail = async (nodeId: string, error: unknown) => {
        failure = { nodeId, error: describeError(error) };
        await emit({
            type: "node.failed",
            nodeId,
            payload: { error: { ...failure.error } },
        });
    };

    for (const node of nodes) {
        const incoming = edges
            .filter((edge) => {
                const source = results.get(edge.source);
                return (
                    edge.target === node.id &&
                    source !== undefined &&
                    source.branch === edge.sourceHandle
                );
            })
            .sort((a, b) => compareIds(a.source, b.source));

        if (failure || (node.type !== "input" && incoming.length === 0)) {
            await emit({
                type: "node.skipped",
                nodeId: node.id,
                payload: {
                    reason: failure ? "run_failed" : "branch_not_taken",
                },
            });
            continue;
        }

        const nodeInput =
            node.type === "input"
                ? input
                : incoming
                      .map((edge) => (results.get(edge.source) as NodeResult).output)
                      .join(JOIN_SEPARATOR);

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

        await emit({
            type: "node.started",
            nodeId: node.id,
            payload: { input: nodeInput },
        });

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

    // Assigned inside fail(), which TypeScript's narrowing does not follow.
    const failed = failure as NodeFailure | undefined;
    if (failed) {
        await emit({ type: "run.failed", payload: structuredClone(failed) });
        return { status: "failed", failure: failed };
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
