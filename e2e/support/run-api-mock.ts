/**
 * Answers the run API from the test, so no run ever reaches the server, the
 * database or a model. Shapes follow the API's `{ data, error }` envelope.
 */
import type { Page, Route } from "@playwright/test";
import type { FlowIds } from "./workflows";

export const RUN_ID = "a1111111-1111-4111-8111-111111111111";

export type Reply =
    | { status: number; data: unknown }
    | {
          status: number;
          error: { code: string; message: string; issues?: { message: string }[] };
      };

export type RunApiHandlers = {
    /** GET /runs: the running run, if any. Defaults to none. */
    active?: () => Reply;
    /** POST /runs. */
    start?: (body: { expectedRevision: number; input: string }) => Reply;
    /** GET /runs/:runId. */
    get?: (query: { afterSeq: number; call: number }) => Reply;
    /** POST /runs/:runId/cancel. */
    cancel?: () => Reply;
};

export type CapturedRequest = { method: string; path: string };

export async function mockRunApi(page: Page, workflowId: string, handlers: RunApiHandlers) {
    const requests: CapturedRequest[] = [];
    const unhandled: CapturedRequest[] = [];
    let getCalls = 0;

    const pattern = new RegExp(`/api/workflows/${workflowId}/runs(?:[/?]|$)`);
    await page.route(pattern, async (route: Route) => {
        const request = route.request();
        const url = new URL(request.url());
        const method = request.method();
        const path = url.pathname.replace(`/api/workflows/${workflowId}/runs`, "") || "/";
        requests.push({ method, path });

        let reply: Reply | undefined;
        if (path === "/" && method === "GET") {
            reply = handlers.active ? handlers.active() : { status: 200, data: { run: null } };
        } else if (path === "/" && method === "POST") {
            reply = handlers.start?.(request.postDataJSON());
        } else if (path.endsWith("/cancel") && method === "POST") {
            reply = handlers.cancel?.();
        } else if (/^\/[^/]+$/.test(path) && method === "GET") {
            getCalls += 1;
            reply = handlers.get?.({
                afterSeq: Number(url.searchParams.get("afterSeq") ?? 0),
                call: getCalls,
            });
        }

        if (!reply) {
            unhandled.push({ method, path });
            await route.fulfill({
                status: 501,
                contentType: "application/json",
                body: JSON.stringify({
                    data: null,
                    error: { code: "NOT_MOCKED", message: "Not mocked by this test." },
                }),
            });
            return;
        }
        await route.fulfill({
            status: reply.status,
            contentType: "application/json",
            headers: { "Cache-Control": "no-store" },
            body: JSON.stringify(
                "error" in reply
                    ? { data: null, error: reply.error }
                    : { data: reply.data, error: null },
            ),
        });
    });

    return { requests, unhandled };
}

export const problem = (
    status: number,
    code: string,
    issues?: string[],
): Reply => ({
    status,
    error: {
        code,
        message: code,
        ...(issues ? { issues: issues.map((message) => ({ message })) } : {}),
    },
});

// ---- runs and events ------------------------------------------------------

const at = (seq: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, seq)).toISOString();

type Status = "running" | "succeeded" | "failed" | "cancelled";

export function runSummary(
    workflowId: string,
    revision: number,
    status: Status,
    lastSeq: number,
    extra: Record<string, unknown> = {},
) {
    return {
        id: RUN_ID,
        workflowId,
        workflowName: "E2E workflow",
        workflowRevision: revision,
        status,
        outputs: null,
        errorCode: null,
        errorMessage: null,
        cancelRequestedAt: null,
        heartbeatAt: at(lastSeq),
        lastSeq,
        createdAt: at(0),
        startedAt: at(0),
        completedAt: status === "running" ? null : at(lastSeq),
        ...extra,
    };
}

type Draft = { type: string; nodeId?: string; payload: Record<string, unknown> };

/** A full event list, numbered from 1, for Input → Tool → Output. */
export function successfulEvents(ids: FlowIds, input: string, toolOutput: string) {
    const drafts: Draft[] = [
        { type: "run.started", payload: { input, nodeIds: [ids.input, ids.tool, ids.output] } },
        { type: "node.started", nodeId: ids.input, payload: { input } },
        { type: "node.completed", nodeId: ids.input, payload: { output: input } },
        { type: "node.started", nodeId: ids.tool, payload: { input } },
        { type: "node.completed", nodeId: ids.tool, payload: { output: toolOutput } },
        { type: "node.started", nodeId: ids.output, payload: { input: toolOutput } },
        { type: "node.completed", nodeId: ids.output, payload: { output: toolOutput } },
        {
            type: "run.succeeded",
            payload: { outputs: [{ nodeId: ids.output, output: toolOutput }] },
        },
    ];
    return drafts.map((draft, index) => ({
        ...draft,
        runId: RUN_ID,
        seq: index + 1,
        timestamp: at(index + 1),
    }));
}

export const eventsAfter = <T extends { seq: number }>(events: T[], afterSeq: number) =>
    events.filter((event) => event.seq > afterSeq);
