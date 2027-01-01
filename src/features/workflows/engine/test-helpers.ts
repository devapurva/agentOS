/** Builders shared by the engine tests. */
import { vi } from "vitest";
import type { WorkflowEvent } from "@/features/workflows/engine/events";
import {
    resumeWorkflow,
    runWorkflow,
} from "@/features/workflows/engine/run-workflow";
import { runSimulatedTool } from "@/features/workflows/engine/tools";
import type {
    NodeHandlers,
    ResumeWorkflowOptions,
    RunWorkflowOptions,
} from "@/features/workflows/engine/types";
import type {
    ConditionHandle,
    NodeConfigDraft,
    WorkflowDefinition,
    WorkflowEdge,
    WorkflowNodeType,
} from "@/features/workflows/workflows-data";

export const AGENT_ID = "c1111111-1111-4111-8111-111111111111";

export const node = (id: string, type: WorkflowNodeType) => ({
    id,
    type,
    position: { x: 0, y: 0 },
    data: { label: `Node ${id}` },
});

export const edge = (
    source: string,
    target: string,
    sourceHandle?: ConditionHandle,
): WorkflowEdge => ({
    id: `${source}-${sourceHandle ?? ""}-${target}`,
    source,
    target,
    ...(sourceHandle ? { sourceHandle } : {}),
});

export const definition = (
    nodes: ReturnType<typeof node>[],
    edges: WorkflowEdge[],
): WorkflowDefinition => ({ schemaVersion: 1, nodes, edges });

/**
 * A copy with configuration set on the named nodes. Configs are untyped, so
 * that tests can also attach invalid ones.
 */
export const configured = (
    shape: WorkflowDefinition,
    configs: Record<string, unknown>,
): WorkflowDefinition => ({
    ...shape,
    nodes: shape.nodes.map((current) =>
        Object.hasOwn(configs, current.id)
            ? {
                  ...current,
                  data: {
                      ...current.data,
                      config: configs[current.id] as NodeConfigDraft,
                  },
              }
            : current,
    ),
});

export const agent = { agentId: AGENT_ID };
export const contains = (value: string) => ({
    operator: "contains" as const,
    value,
});

/** input -> agent -> tool -> output */
export const linear = configured(
    definition(
        [
            node("in", "input"),
            node("ai", "agent"),
            node("up", "tool"),
            node("out", "output"),
        ],
        [edge("in", "ai"), edge("ai", "up"), edge("up", "out")],
    ),
    { ai: agent, up: { toolId: "uppercase" } },
);

/**
 * input -> condition; true -> yes -> yes2; false -> no; yes2 and no -> join
 * -> output
 */
export const branching = configured(
    definition(
        [
            node("a-in", "input"),
            node("b-if", "condition"),
            node("c-yes", "agent"),
            node("d-yes2", "agent"),
            node("e-no", "agent"),
            node("f-join", "tool"),
            node("g-out", "output"),
        ],
        [
            edge("a-in", "b-if"),
            edge("b-if", "c-yes", "true"),
            edge("c-yes", "d-yes2"),
            edge("b-if", "e-no", "false"),
            edge("d-yes2", "f-join"),
            edge("e-no", "f-join"),
            edge("f-join", "g-out"),
        ],
    ),
    {
        "b-if": contains("urgent"),
        "c-yes": agent,
        "d-yes2": agent,
        "e-no": agent,
        "f-join": { toolId: "uppercase" },
    },
);

export function fakeHandlers() {
    return {
        agent: vi.fn<NodeHandlers["agent"]>(async ({ nodeId, input }) => ({
            output: `${nodeId}(${input})`,
        })),
        tool: vi.fn<NodeHandlers["tool"]>(runSimulatedTool),
    };
}

/** A clock that advances by one second per call. */
export function clock() {
    let tick = 0;
    return () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++));
}

export async function run(options: Partial<RunWorkflowOptions> = {}) {
    const events: WorkflowEvent[] = [];
    const result = await runWorkflow({
        runId: "run-1",
        definition: linear,
        input: "hi",
        handlers: fakeHandlers(),
        onEvent: (event) => {
            events.push(event);
        },
        now: clock(),
        ...options,
    });
    return { result, events };
}

/** "node.started:ai" and so on, for compact order assertions. */
export const trace = (events: readonly WorkflowEvent[]) =>
    events.map((event) =>
        "nodeId" in event ? `${event.type}:${event.nodeId}` : event.type,
    );

/** input -> agent -> approval -> tool -> output */
export const approving = configured(
    definition(
        [
            node("in", "input"),
            node("ai", "agent"),
            node("ok", "approval"),
            node("up", "tool"),
            node("out", "output"),
        ],
        [edge("in", "ai"), edge("ai", "ok"), edge("ok", "up"), edge("up", "out")],
    ),
    { ai: agent, up: { toolId: "uppercase" } },
);

/** The event a person's decision leaves in the history while a run is paused. */
export const decision = (
    events: readonly WorkflowEvent[],
    nodeId: string,
    choice: "approved" | "rejected",
): WorkflowEvent => ({
    runId: "run-1",
    seq: events.length + 1,
    timestamp: "2026-01-01T12:00:00.000Z",
    type: "approval.decided",
    nodeId,
    payload: { decision: choice },
});

/** Resumes a stored history and returns what the resume added to it. */
export async function resume(
    events: readonly unknown[],
    options: Partial<ResumeWorkflowOptions> = {},
) {
    const emitted: WorkflowEvent[] = [];
    const result = await resumeWorkflow({
        runId: "run-1",
        definition: linear,
        events,
        handlers: fakeHandlers(),
        onEvent: (event) => {
            emitted.push(event);
        },
        now: clock(),
        ...options,
    });
    // The engine has already validated the stored part, or thrown.
    return { result, emitted, all: [...events, ...emitted] as WorkflowEvent[] };
}
