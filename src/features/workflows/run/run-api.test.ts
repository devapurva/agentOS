import { describe, expect, it, vi } from "vitest";
import { events, nodeStarted, runStarted, runSummary } from "@/features/workflows/run/fixtures";
import { createRunApi } from "@/features/workflows/run/run-api";

const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json" },
    });

function apiWith(response: Response | Error) {
    const fetchMock = vi.fn(async () => {
        if (response instanceof Error) throw response;
        return response;
    });
    return { api: createRunApi(fetchMock as unknown as typeof fetch), fetchMock };
}

const WORKFLOW = "e1111111-1111-4111-8111-111111111111";

describe("start", () => {
    it("posts the request as JSON to the workflow's runs route", async () => {
        const { api, fetchMock } = apiWith(
            json(202, { data: { runId: "r1", status: "running" }, error: null }),
        );
        const request = { expectedRevision: 3, idempotencyKey: "k", input: "hi" };

        const result = await api.start(WORKFLOW, request);

        expect(result).toEqual({
            kind: "ok",
            httpStatus: 202,
            value: { runId: "r1", status: "running" },
        });
        const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
        expect(url).toBe(`/api/workflows/${WORKFLOW}/runs`);
        expect(init.method).toBe("POST");
        expect(JSON.parse(init.body as string)).toEqual(request);
        expect(init.credentials).toBe("same-origin");
    });

    it("keeps the status of an existing run, 200, apart from a new one", async () => {
        const { api } = apiWith(
            json(200, { data: { runId: "r1", status: "succeeded" }, error: null }),
        );

        expect(await api.start(WORKFLOW, { expectedRevision: 1, idempotencyKey: "k", input: "" })).toMatchObject({
            httpStatus: 200,
            value: { status: "succeeded" },
        });
    });

    it("reports a refusal with its code and issue messages only", async () => {
        const { api } = apiWith(
            json(422, {
                data: null,
                error: {
                    code: "WORKFLOW_NOT_READY",
                    message: "server words",
                    issues: [{ code: "x", message: "Add an output." }, "bad", { code: "y" }],
                },
            }),
        );

        const result = await api.start(WORKFLOW, { expectedRevision: 1, idempotencyKey: "k", input: "" });

        expect(result).toEqual({
            kind: "problem",
            problem: {
                httpStatus: 422,
                code: "WORKFLOW_NOT_READY",
                issues: ["Add an output."],
            },
        });
    });

    it("reports a failed request as network, with no details", async () => {
        const { api } = apiWith(new TypeError("fetch failed: secret-host"));

        const result = await api.start(WORKFLOW, { expectedRevision: 1, idempotencyKey: "k", input: "" });

        expect(result.kind).toBe("network");
        expect(JSON.stringify(result)).not.toContain("secret-host");
    });

    it("treats a response that is not JSON as a problem, not a crash", async () => {
        const { api } = apiWith(new Response("<html>Bad gateway</html>", { status: 502 }));

        expect(await api.start(WORKFLOW, { expectedRevision: 1, idempotencyKey: "k", input: "" })).toEqual({
            kind: "problem",
            problem: { httpStatus: 502, code: "BAD_RESPONSE", issues: [] },
        });
    });

    it("treats a success with the wrong shape as a problem", async () => {
        const { api } = apiWith(json(202, { data: { runId: 5 }, error: null }));

        expect((await api.start(WORKFLOW, { expectedRevision: 1, idempotencyKey: "k", input: "" })).kind).toBe("problem");
    });
});

describe("get", () => {
    it("asks for the events after a sequence number", async () => {
        const held = events(runStarted("a"), nodeStarted("a"));
        const { api, fetchMock } = apiWith(
            json(200, { data: { run: runSummary({ lastSeq: 2 }), events: held }, error: null }),
        );

        const result = await api.get(WORKFLOW, "r 1", 7);

        const [url] = fetchMock.mock.calls[0] as unknown as [string];
        expect(url).toBe(`/api/workflows/${WORKFLOW}/runs/r%201?afterSeq=7`);
        expect(result).toMatchObject({ kind: "ok", value: { events: held } });
    });

    it("refuses an event without a sequence number", async () => {
        const { api } = apiWith(
            json(200, { data: { run: runSummary(), events: [{ type: "x" }] }, error: null }),
        );

        expect((await api.get(WORKFLOW, "r", 0)).kind).toBe("problem");
    });

    it("passes the abort signal on", async () => {
        const { api, fetchMock } = apiWith(
            json(200, { data: { run: runSummary(), events: [] }, error: null }),
        );
        const controller = new AbortController();

        await api.get(WORKFLOW, "r", 0, controller.signal);

        expect((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].signal).toBe(
            controller.signal,
        );
    });
});

describe("cancel and recover", () => {
    it("post to their routes and read the outcome", async () => {
        const cancel = apiWith(
            json(202, { data: { runId: "r", status: "running", cancelRequested: true }, error: null }),
        );
        expect(await cancel.api.cancel(WORKFLOW, "r")).toMatchObject({
            value: { status: "running", cancelRequested: true },
        });
        const [cancelUrl, cancelInit] = cancel.fetchMock.mock.calls[0] as unknown as [string, RequestInit];
        expect(cancelUrl).toBe(`/api/workflows/${WORKFLOW}/runs/r/cancel`);
        expect(cancelInit.method).toBe("POST");

        const recover = apiWith(
            json(200, { data: { runId: "r", status: "failed", recovered: true }, error: null }),
        );
        expect(await recover.api.recover(WORKFLOW, "r")).toMatchObject({
            value: { status: "failed", recovered: true },
        });
        expect((recover.fetchMock.mock.calls[0] as unknown as [string])[0]).toBe(
            `/api/workflows/${WORKFLOW}/runs/r/recover`,
        );
    });
});

describe("active", () => {
    it("reads the running run, from a route that only reads", async () => {
        const { api, fetchMock } = apiWith(
            json(200, {
                data: {
                    run: {
                        runId: "r1",
                        status: "running",
                        workflowRevision: 2,
                        startedAt: "2026-01-01T00:00:00.000Z",
                    },
                },
                error: null,
            }),
        );

        const result = await api.active(WORKFLOW);

        expect(result).toEqual({
            kind: "ok",
            httpStatus: 200,
            value: {
                run: {
                    runId: "r1",
                    status: "running",
                    workflowRevision: 2,
                    startedAt: "2026-01-01T00:00:00.000Z",
                },
            },
        });
        const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
        expect(url).toBe(`/api/workflows/${WORKFLOW}/runs`);
        expect(init.method).toBe("GET");
        expect(init.body).toBeUndefined();
    });

    it("reads no run as null", async () => {
        const { api } = apiWith(json(200, { data: { run: null }, error: null }));

        expect(await api.active(WORKFLOW)).toMatchObject({ value: { run: null } });
    });

    it("refuses a run of the wrong shape, and reports problems and network failures", async () => {
        expect(
            (await apiWith(json(200, { data: { run: { runId: 1 } }, error: null })).api.active(WORKFLOW)).kind,
        ).toBe("problem");
        expect(
            (await apiWith(json(404, { data: null, error: { code: "WORKFLOW_NOT_FOUND" } })).api.active(WORKFLOW)).kind,
        ).toBe("problem");
        expect((await apiWith(new TypeError("down")).api.active(WORKFLOW)).kind).toBe("network");
    });
});

describe("pause, decide and resume", () => {
    it("posts each to its own route and reads only what the server decided", async () => {
        const pause = apiWith(
            json(202, {
                data: { runId: "r", status: "running", pauseRequested: true },
                error: null,
            }),
        );
        expect(await pause.api.pause(WORKFLOW, "r")).toMatchObject({
            kind: "ok",
            httpStatus: 202,
            value: { status: "running", pauseRequested: true },
        });
        expect((pause.fetchMock.mock.calls[0] as unknown as [string])[0]).toBe(
            `/api/workflows/${WORKFLOW}/runs/r/pause`,
        );

        const decide = apiWith(
            json(200, {
                data: { runId: "r", nodeId: "ok", decision: "approved" },
                error: null,
            }),
        );
        expect(await decide.api.decide(WORKFLOW, "r", "ok", "approved")).toMatchObject({
            value: { nodeId: "ok", decision: "approved" },
        });
        const [url, init] = decide.fetchMock.mock.calls[0] as unknown as [string, RequestInit];
        expect(url).toBe(`/api/workflows/${WORKFLOW}/runs/r/approval`);
        expect(JSON.parse(init.body as string)).toEqual({
            nodeId: "ok",
            decision: "approved",
        });

        const resume = apiWith(
            json(200, {
                data: { runId: "r", status: "paused", approvalPending: true },
                error: null,
            }),
        );
        expect(await resume.api.resume(WORKFLOW, "r")).toMatchObject({
            value: { status: "paused", approvalPending: true },
        });
        expect((resume.fetchMock.mock.calls[0] as unknown as [string])[0]).toBe(
            `/api/workflows/${WORKFLOW}/runs/r/resume`,
        );
    });

    it("treats a resume that says nothing about a pending approval as not pending", async () => {
        const { api } = apiWith(
            json(202, { data: { runId: "r", status: "running", mode: "paused" }, error: null }),
        );
        expect(await api.resume(WORKFLOW, "r")).toMatchObject({
            value: { status: "running", approvalPending: false },
        });
    });

    it.each([
        ["a status it does not know", { status: "later", pauseRequested: true }],
        ["a missing flag", { status: "running" }],
    ])("refuses a pause answer with %s", async (_name, data) => {
        const { api } = apiWith(json(200, { data, error: null }));
        expect(await api.pause(WORKFLOW, "r")).toMatchObject({
            kind: "problem",
            problem: { code: "BAD_RESPONSE" },
        });
    });

    it("refuses a decision that is neither approved nor rejected", async () => {
        const { api } = apiWith(
            json(200, { data: { nodeId: "ok", decision: "maybe" }, error: null }),
        );
        expect(await api.decide(WORKFLOW, "r", "ok", "approved")).toMatchObject({
            kind: "problem",
        });
    });

    it("reports a conflict with its code", async () => {
        const { api } = apiWith(
            json(409, {
                data: null,
                error: { code: "APPROVAL_ALREADY_DECIDED", message: "server words" },
            }),
        );
        expect(await api.decide(WORKFLOW, "r", "ok", "rejected")).toEqual({
            kind: "problem",
            problem: { httpStatus: 409, code: "APPROVAL_ALREADY_DECIDED", issues: [] },
        });
    });

    it("reads a run's pause and approval fields, and refuses ones it does not know", async () => {
        const run = runSummary({
            status: "paused",
            pauseReason: "approval",
            waitingNodeId: "ok",
        });
        const good = apiWith(json(200, { data: { run, events: [] }, error: null }));
        expect(await good.api.get(WORKFLOW, "r", 0)).toMatchObject({
            kind: "ok",
            value: { run: { status: "paused", pauseReason: "approval", waitingNodeId: "ok" } },
        });

        const bad = apiWith(
            json(200, {
                data: { run: { ...run, pauseReason: "nap" }, events: [] },
                error: null,
            }),
        );
        expect(await bad.api.get(WORKFLOW, "r", 0)).toMatchObject({ kind: "problem" });
    });
});
