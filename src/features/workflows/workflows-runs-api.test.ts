/**
 * Exercises the four route handlers against the real migrations in PGlite, with
 * the Supabase client imitated by the shared stand-in. The SQL itself is
 * covered by workflows-database.test.ts; this file checks what the HTTP layer
 * does with it: who may call, what it answers, and what it never writes.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import {
    afterAll,
    afterEach,
    beforeAll,
    beforeEach,
    describe,
    expect,
    it,
    vi,
} from "vitest";

vi.mock("server-only", () => ({}));

const mocks = vi.hoisted(() => ({
    client: null as unknown,
    createError: null as unknown,
    afterCallbacks: [] as (() => unknown)[],
}));

vi.mock("next/server", async (original) => ({
    ...(await original<typeof import("next/server")>()),
    after: (callback: () => unknown) => {
        mocks.afterCallbacks.push(callback);
    },
}));
vi.mock("@/lib/supabase/server", () => ({
    createSupabaseServerClient: async () => {
        if (mocks.createError) throw mocks.createError;
        return mocks.client;
    },
}));

import * as engine from "@/features/workflows/engine/test-helpers";
import { createClientFactory } from "@/features/workflows/test-support/pglite-supabase-client";
import type { WorkflowsSupabaseClient } from "@/features/workflows/workflows-repository";
import {
    EXECUTION_ENABLED_VARIABLE,
    activeRunHandler,
    cancelRunHandler,
    decideApprovalHandler,
    getRunHandler,
    pauseRunHandler,
    recoverRunHandler,
    resumeRunHandler,
    startRunHandler,
} from "@/features/workflows/workflows-runs-api";
import {
    appendWorkflowRunEvent,
    claimWorkflowRunExecution,
    startWorkflowRun,
} from "@/features/workflows/workflows-runs-repository";

const migrations = [
    "20261222000000_database_foundation.sql",
    "20261229000000_activity_events.sql",
    "20261230000000_workflows.sql",
    "20261231000000_workflow_node_config.sql",
    "20270101000000_workflow_runs.sql",
    "20270102000000_workflow_run_concurrency_limit.sql",
    "20270103000000_workflow_run_pause_resume.sql",
];
const STAND_INS = `
    create role anon nologin;
    create role authenticated nologin;
    create role service_role nologin bypassrls;
    create schema auth;
    create table auth.users (id uuid primary key);
    create function auth.uid() returns uuid language sql stable as
        $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema auth, public to anon, authenticated;
    alter default privileges in schema public
        grant all on functions to anon, authenticated;
`;

const OWNER = "a1111111-1111-4111-8111-111111111111";
const OTHER = "b1111111-1111-4111-8111-111111111111";
const OTHERS_AGENT = "c3333333-3333-4333-8333-333333333333";

const agentConfiguration = {
    category: "Support",
    systemInstructions: "You answer politely.",
    temperature: 0.4,
    maxOutputTokens: 512,
    responseStyle: "Concise",
    structuredResponses: false,
    webResearch: false,
    conversationContext: false,
};

const db = new PGlite();
const clientFor = createClientFactory(db);

beforeAll(async () => {
    await db.exec(STAND_INS);
    for (const file of migrations) {
        await db.exec(
            readFileSync(
                path.resolve(
                    import.meta.dirname,
                    "../../../supabase/migrations",
                    file,
                ),
                "utf8",
            ),
        );
    }
    await db.query("insert into auth.users (id) values ($1), ($2)", [
        OWNER,
        OTHER,
    ]);
    for (const [id, user] of [
        [engine.AGENT_ID, OWNER],
        [OTHERS_AGENT, OTHER],
    ]) {
        await db.query(
            `insert into public.agents
                 (id, user_id, name, icon_id, status, provider, model,
                  configuration)
             values ($1, $2, 'Agent', 'bot', 'Active', 'Google',
                     'Gemini 2.0 Flash', $3::text::jsonb)`,
            [id, user, JSON.stringify(agentConfiguration)],
        );
    }
}, 60_000);

afterAll(() => db.close());

const signIn = (user: string | null) => {
    mocks.client = clientFor(user);
};

beforeEach(() => {
    vi.stubEnv(EXECUTION_ENABLED_VARIABLE, "true");
    // The mock provider answers locally. Nothing here can reach Gemini.
    vi.stubEnv("AI_PROVIDER", "mock");
    vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.createError = null;
    mocks.afterCallbacks = [];
    signIn(OWNER);
    return db.exec("delete from public.workflow_runs");
});

afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
});

// --- Builders -------------------------------------------------------------

const toolOnly = engine.configured(
    engine.definition(
        [
            engine.node("in", "input"),
            engine.node("up", "tool"),
            engine.node("out", "output"),
        ],
        [engine.edge("in", "up"), engine.edge("up", "out")],
    ),
    { up: { toolId: "uppercase" } },
);

async function newWorkflow(definition: unknown = toolOnly, user = OWNER) {
    const { rows } = await db.query<{ id: string }>(
        `insert into public.workflows (user_id, name, definition)
         values ($1, 'Flow', $2::text::jsonb) returning id`,
        [user, JSON.stringify(definition)],
    );
    return rows[0].id;
}

const url = (path: string) => `http://localhost/api/workflows/${path}`;
const body = (override: Record<string, unknown> = {}) => ({
    expectedRevision: 1,
    idempotencyKey: crypto.randomUUID(),
    input: "hi",
    ...override,
});

async function start(
    workflowId: string,
    payload: unknown = body(),
    init: RequestInit = {},
) {
    const response = await startRunHandler(
        new Request(url(`${workflowId}/runs`), {
            method: "POST",
            body: typeof payload === "string" ? payload : JSON.stringify(payload),
            ...init,
        }),
        { params: Promise.resolve({ id: workflowId }) },
    );
    return { response, json: (await response.clone().json()) as Json };
}

type Json = {
    data: Record<string, unknown> | null;
    error: { code: string; message: string; [key: string]: unknown } | null;
};

const runParams = (id: string, runId: string) => ({
    params: Promise.resolve({ id, runId }),
});

async function read(workflowId: string, runId: string, query = "") {
    const response = await getRunHandler(
        new Request(url(`${workflowId}/runs/${runId}${query}`)),
        runParams(workflowId, runId),
    );
    return { response, json: (await response.json()) as Json };
}
async function act(
    handler: typeof cancelRunHandler,
    workflowId: string,
    runId: string,
) {
    const response = await handler(
        new Request(url(`${workflowId}/runs/${runId}/x`), { method: "POST" }),
        runParams(workflowId, runId),
    );
    return { response, json: (await response.json()) as Json };
}
async function active(workflowId: string) {
    const response = await activeRunHandler(
        new Request(url(`${workflowId}/runs`)),
        { params: Promise.resolve({ id: workflowId }) },
    );
    return { response, json: (await response.json()) as Json };
}
const cancel = (w: string, r: string) => act(cancelRunHandler, w, r);
const pause = (w: string, r: string) => act(pauseRunHandler, w, r);
const resume = (w: string, r: string) => act(resumeRunHandler, w, r);
async function decide(w: string, r: string, payload: unknown) {
    const response = await decideApprovalHandler(
        new Request(url(`${w}/runs/${r}/approval`), {
            method: "POST",
            body: typeof payload === "string" ? payload : JSON.stringify(payload),
        }),
        runParams(w, r),
    );
    return { response, json: (await response.json()) as Json };
}

/** A run that has started and is waiting at the approval node "ok". */
async function approvalRun() {
    const workflowId = await newWorkflow(engine.approving);
    const { json } = await start(workflowId);
    await finishBackgroundWork();
    mocks.afterCallbacks = [];
    return { workflowId, runId: json.data?.runId as string };
}
const recover = (w: string, r: string) => act(recoverRunHandler, w, r);

/** Runs what the handler gave to after(), as the platform would. */
const finishBackgroundWork = () =>
    Promise.all(mocks.afterCallbacks.map((callback) => callback()));

/** A run left running by an executor that is not there, with its first event. */
async function strandedRun(workflowId: string, user = OWNER) {
    const client = clientFor(user);
    const { runId } = await startWorkflowRun(client, {
        workflowId,
        expectedRevision: 1,
        input: "hi",
        idempotencyKey: crypto.randomUUID(),
    });
    const claim = await claimWorkflowRunExecution(
        client,
        runId,
        crypto.randomUUID(),
    );
    if (claim.outcome !== "claimed") throw new Error("Not claimed.");
    await appendWorkflowRunEvent(
        client,
        runId,
        {
            runId,
            seq: 1,
            timestamp: "2026-01-01T00:00:00.000Z",
            type: "run.started",
            payload: { input: "hi", nodeIds: ["in", "up", "out"] },
        },
        claim.lease,
    );
    return runId;
}

const goStale = (runId: string, interval = "16 minutes") =>
    db.query(
        `update public.workflow_runs
         set heartbeat_at = clock_timestamp() - $2::interval,
             lease_expires_at = case when lease_token is null then null
                 else clock_timestamp() - interval '1 second' end
         where id = $1`,
        [runId, interval],
    );

const row = async (runId: string) =>
    (
        await db.query<Record<string, unknown>>(
            "select * from public.workflow_runs where id = $1",
            [runId],
        )
    ).rows[0];

/** A fingerprint of everything a read could have written. */
const fingerprint = async () =>
    (
        await db.query<{ hash: string }>(
            `select md5(
                 coalesce((select string_agg(r::text, '|' order by id)
                           from public.workflow_runs r), '')
              || coalesce((select string_agg(e::text, '|' order by run_id, seq)
                           from public.workflow_run_events e), '')
             ) as hash`,
        )
    ).rows[0].hash;

// --- Tests ----------------------------------------------------------------

describe("POST /api/workflows/[id]/runs", () => {
    it("starts a run: 202 with the run ID, and executes it after the response", async () => {
        const workflowId = await newWorkflow();

        const { response, json } = await start(workflowId);

        expect(response.status).toBe(202);
        expect(json).toEqual({
            data: { runId: expect.any(String), status: "running" },
            error: null,
        });
        expect(response.headers.get("cache-control")).toBe("no-store");
        expect(mocks.afterCallbacks).toHaveLength(1);

        await finishBackgroundWork();
        const stored = await row(json.data?.runId as string);
        expect(stored).toMatchObject({
            status: "succeeded",
            user_id: OWNER,
            outputs: [{ nodeId: "out", output: "HI" }],
        });
    });

    it("keeps running when the client disconnects", async () => {
        const workflowId = await newWorkflow();
        const controller = new AbortController();

        const { json } = await start(workflowId, body(), {
            signal: controller.signal,
        });
        controller.abort();
        await finishBackgroundWork();

        expect(await row(json.data?.runId as string)).toMatchObject({
            status: "succeeded",
        });
    });

    it("answers a repeated key with 200 and the persisted status, executing nothing", async () => {
        const workflowId = await newWorkflow();
        const payload = body();
        const first = await start(workflowId, payload);
        await finishBackgroundWork();
        mocks.afterCallbacks = [];

        const { response, json } = await start(workflowId, payload);

        expect(response.status).toBe(200);
        expect(json.data).toEqual({
            runId: first.json.data?.runId,
            status: "succeeded",
        });
        expect(mocks.afterCallbacks).toHaveLength(0);
        const { rows } = await db.query("select 1 from public.workflow_runs");
        expect(rows).toHaveLength(1);
    });

    it("uses the real agent handler, for the signed-in user's agents", async () => {
        const workflowId = await newWorkflow(engine.linear);

        const { response } = await start(workflowId);
        expect(response.status).toBe(202);
        await finishBackgroundWork();

        // The real handler found the owner's agent and ran it through the
        // mock provider, then the simulated tool upper-cased the answer.
        const { rows } = await db.query<{ status: string; outputs: unknown }>(
            "select status, outputs from public.workflow_runs",
        );
        expect(rows).toEqual([
            {
                status: "succeeded",
                outputs: [
                    {
                        nodeId: "out",
                        output: expect.stringContaining("YOU ASKED"),
                    },
                ],
            },
        ]);
    });

    it("refuses another user's agent before creating a run: 422", async () => {
        const workflowId = await newWorkflow(
            engine.configured(engine.linear, {
                ai: { agentId: OTHERS_AGENT },
                up: { toolId: "uppercase" },
            }),
        );

        const { response, json } = await start(workflowId);

        expect(response.status).toBe(422);
        expect(json.error).toMatchObject({ code: "WORKFLOW_NOT_READY" });
        expect(
            (await db.query("select 1 from public.workflow_runs")).rows,
        ).toHaveLength(0);
        expect(mocks.afterCallbacks).toHaveLength(0);
    });

    it("answers 409 for a workflow that is already running", async () => {
        const workflowId = await newWorkflow();
        await strandedRun(workflowId);

        const { response, json } = await start(workflowId);

        expect(response.status).toBe(409);
        expect(json.error?.code).toBe("ALREADY_RUNNING");
    });

    it("answers 409 at the per-user limit", async () => {
        for (let i = 0; i < 3; i += 1) await strandedRun(await newWorkflow());

        const { response, json } = await start(await newWorkflow());

        expect(response.status).toBe(409);
        expect(json.error?.code).toBe("TOO_MANY_RUNS");
        expect(mocks.afterCallbacks).toHaveLength(0);
    });

    it("answers 409 for a workflow that changed", async () => {
        const workflowId = await newWorkflow();

        const { response, json } = await start(
            workflowId,
            body({ expectedRevision: 7 }),
        );

        expect(response.status).toBe(409);
        expect(json.error?.code).toBe("WORKFLOW_CHANGED");
    });

    it("answers 404 for another user's workflow, as for a missing one", async () => {
        const foreign = await newWorkflow(toolOnly, OTHER);

        const mine = await start(foreign);
        const missing = await start(crypto.randomUUID());

        expect(mine.response.status).toBe(404);
        expect(missing.response.status).toBe(404);
        expect(mine.json.error?.code).toBe(missing.json.error?.code);
        expect(
            (await db.query("select 1 from public.workflow_runs")).rows,
        ).toHaveLength(0);
    });

    it("answers 404 for an ID that is not a UUID", async () => {
        expect((await start("not-a-uuid")).response.status).toBe(404);
    });

    it.each([
        ["malformed JSON", "{nope"],
        ["no body", ""],
        ["an array", "[]"],
        ["a missing revision", { idempotencyKey: crypto.randomUUID(), input: "x" }],
        ["a revision of zero", body({ expectedRevision: 0 })],
        ["a fractional revision", body({ expectedRevision: 1.5 })],
        ["a string revision", body({ expectedRevision: "1" })],
        ["a missing key", { expectedRevision: 1, input: "x" }],
        ["a key that is not a UUID", body({ idempotencyKey: "abc" })],
        ["a numeric input", body({ input: 5 })],
        ["a user ID from the client", body({ userId: OTHER })],
        ["an unknown field", body({ extra: true })],
    ])("answers 400 for %s", async (_name, payload) => {
        const { response, json } = await start(await newWorkflow(), payload);

        expect(response.status).toBe(400);
        expect(json.error?.code).toBe("INVALID_REQUEST");
        expect(
            (await db.query("select 1 from public.workflow_runs")).rows,
        ).toHaveLength(0);
    });

    it.each([
        ["too long", "x".repeat(16_001)],
        ["a lone surrogate", "bad \ud800"],
    ])("answers 400 for an input that is %s", async (_name, input) => {
        const { response, json } = await start(
            await newWorkflow(),
            body({ input }),
        );

        expect(response.status).toBe(400);
        expect(json.error?.code).toBe("INVALID_INPUT");
    });

    it("answers 413 for a body beyond the limit", async () => {
        const { response } = await start(
            await newWorkflow(),
            body({ input: "x".repeat(70_000) }),
        );

        expect(response.status).toBe(413);
    });

    it("is switched off unless explicitly enabled", async () => {
        vi.stubEnv(EXECUTION_ENABLED_VARIABLE, "");
        const workflowId = await newWorkflow();

        for (const value of ["", "false", "1", "TRUE"]) {
            vi.stubEnv(EXECUTION_ENABLED_VARIABLE, value);
            const { response, json } = await start(workflowId);
            expect(response.status).toBe(503);
            expect(json.error?.code).toBe("EXECUTION_DISABLED");
        }
        expect(
            (await db.query("select 1 from public.workflow_runs")).rows,
        ).toHaveLength(0);
    });

    it("answers 401 without a session, creating nothing", async () => {
        signIn(null);

        const { response, json } = await start(await newWorkflow());

        expect(response.status).toBe(401);
        expect(json.error?.code).toBe("UNAUTHENTICATED");
        expect(
            (await db.query("select 1 from public.workflow_runs")).rows,
        ).toHaveLength(0);
    });

    it("never reveals a database error: 500 with a fixed message", async () => {
        const inner = clientFor(OWNER);
        mocks.client = new Proxy(inner, {
            get: (target, property) =>
                property === "rpc"
                    ? async () => ({
                          data: null,
                          error: {
                              code: "XX000",
                              message: "secret db detail postgres://u:p@host",
                          },
                      })
                    : Reflect.get(target, property),
        });

        const { response, json } = await start(await newWorkflow());

        expect(response.status).toBe(500);
        expect(JSON.stringify(json)).not.toMatch(/secret|postgres|host/);
        expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toMatch(
            /secret|postgres/,
        );
    });
});

describe("authentication failures, on every route", () => {
    const calls = {
        active: async () => active(crypto.randomUUID()),
        start: async () => start(await newWorkflow()),
        read: async () => read(crypto.randomUUID(), crypto.randomUUID()),
        cancel: async () => cancel(crypto.randomUUID(), crypto.randomUUID()),
        recover: async () => recover(crypto.randomUUID(), crypto.randomUUID()),
    };

    it.each(Object.keys(calls) as (keyof typeof calls)[])(
        "%s: 401 when the session is not valid",
        async (name) => {
            mocks.client = {
                auth: {
                    getUser: async () => ({
                        data: { user: null },
                        error: { status: 401, message: "jwt expired: secret" },
                    }),
                },
            } as unknown as WorkflowsSupabaseClient;

            const { response, json } = await calls[name]();

            expect(response.status).toBe(401);
            expect(JSON.stringify(json)).not.toContain("secret");
        },
    );

    it.each(Object.keys(calls) as (keyof typeof calls)[])(
        "%s: 401 for a caller who names nobody",
        async (name) => {
            signIn(null);
            expect((await calls[name]()).response.status).toBe(401);
        },
    );

    it.each(Object.keys(calls) as (keyof typeof calls)[])(
        "%s: 503 when authentication is unavailable",
        async (name) => {
            mocks.createError = new Error("cookies exploded: secret");

            const { response, json } = await calls[name]();

            expect(response.status).toBe(503);
            expect(JSON.stringify(json)).not.toContain("secret");
        },
    );
});

describe("GET /api/workflows/[id]/runs", () => {
    it("returns null when nothing is running", async () => {
        const { response, json } = await active(await newWorkflow());

        expect(response.status).toBe(200);
        expect(response.headers.get("cache-control")).toBe("no-store");
        expect(json).toEqual({ data: { run: null }, error: null });
    });

    it("returns the running run with only what reconnecting needs", async () => {
        const workflowId = await newWorkflow();
        const runId = await strandedRun(workflowId);

        const { response, json } = await active(workflowId);

        expect(response.status).toBe(200);
        expect(json.data).toEqual({
            run: {
                runId,
                status: "running",
                workflowRevision: 1,
                startedAt: expect.stringMatching(/Z$/),
            },
        });
        // Neither the definition nor the input is in the answer.
        const text = JSON.stringify(json);
        expect(text).not.toMatch(/definition|"input"|nodes|edges|"hi"/);
    });

    it("returns null once the run has ended", async () => {
        const workflowId = await newWorkflow();
        await start(workflowId);
        await finishBackgroundWork();

        expect((await active(workflowId)).json.data).toEqual({ run: null });
    });

    it("still returns a run that looks stale, and never recovers it", async () => {
        const workflowId = await newWorkflow();
        const runId = await strandedRun(workflowId);
        await goStale(runId, "5 hours");
        const before = await fingerprint();

        const { json } = await active(workflowId);

        expect(json.data?.run).toMatchObject({ runId, status: "running" });
        expect(await fingerprint()).toBe(before);
        expect(await row(runId)).toMatchObject({ status: "running" });
    });

    it("lets the owner find a run that the browser lost, and read it", async () => {
        const workflowId = await newWorkflow();
        const runId = await strandedRun(workflowId);

        const found = (await active(workflowId)).json.data?.run as { runId: string };
        const { response, json } = await read(workflowId, found.runId);

        expect(found.runId).toBe(runId);
        expect(response.status).toBe(200);
        expect(json.data?.run).toMatchObject({ id: runId, status: "running" });
    });

    it("never shows another user's run: 404 for their workflow, as for a missing one", async () => {
        const theirs = await newWorkflow(toolOnly, OTHER);
        await strandedRun(theirs, OTHER);

        const foreign = await active(theirs);
        const missing = await active(crypto.randomUUID());

        expect(foreign.response.status).toBe(404);
        expect(foreign.json).toEqual(missing.json);
        expect(JSON.stringify(foreign.json)).not.toContain("runId");
    });

    it("answers 404 for an ID that is not a UUID", async () => {
        expect((await active("nope")).response.status).toBe(404);
    });

    it("writes nothing", async () => {
        const workflowId = await newWorkflow();
        await strandedRun(workflowId);
        const before = await fingerprint();

        await active(workflowId);
        await active(crypto.randomUUID());

        expect(await fingerprint()).toBe(before);
    });

    it("answers 500 without database details", async () => {
        const workflowId = await newWorkflow();
        const chain: object = new Proxy(function () {}, {
            get: (_target, property) =>
                property === "overrideTypes"
                    ? async () => ({
                          data: null,
                          error: { code: "XX000", message: "secret db detail" },
                      })
                    : chain,
        });
        mocks.client = new Proxy(clientFor(OWNER), {
            get: (target, property) =>
                property === "from" ? () => chain : Reflect.get(target, property),
        });

        const { response, json } = await active(workflowId);

        expect(response.status).toBe(500);
        expect(JSON.stringify(json)).not.toContain("secret");
    });

    it("lets the browser reconnect when starting is refused as already running", async () => {
        const workflowId = await newWorkflow();
        const runId = await strandedRun(workflowId);

        const refused = await start(workflowId);
        const found = await active(workflowId);

        expect(refused.response.status).toBe(409);
        expect(refused.json.error?.code).toBe("ALREADY_RUNNING");
        expect(found.json.data?.run).toMatchObject({ runId });
    });
});

describe("the per-user rate limit over HTTP", () => {
    it("answers 429 after ten runs in the window, creating nothing", async () => {
        for (let i = 0; i < 10; i += 1) {
            const { response } = await start(await newWorkflow());
            expect(response.status).toBe(202);
            await finishBackgroundWork();
            mocks.afterCallbacks = [];
        }

        const { response, json } = await start(await newWorkflow());

        expect(response.status).toBe(429);
        expect(json.error?.code).toBe("RATE_LIMITED");
        expect(mocks.afterCallbacks).toHaveLength(0);
        expect(
            (await db.query("select 1 from public.workflow_runs")).rows,
        ).toHaveLength(10);
    });

    it("does not count a retry of a request that already created its run", async () => {
        const workflowId = await newWorkflow();
        const payload = body();
        await start(workflowId, payload);
        await finishBackgroundWork();
        mocks.afterCallbacks = [];
        for (let i = 0; i < 9; i += 1) {
            await start(await newWorkflow());
            await finishBackgroundWork();
            mocks.afterCallbacks = [];
        }

        const retry = await start(workflowId, payload);

        expect(retry.response.status).toBe(200);
        expect(
            (await db.query("select 1 from public.workflow_runs")).rows,
        ).toHaveLength(10);
    });
});

describe("GET /api/workflows/[id]/runs/[runId]", () => {
    async function finishedRun() {
        const workflowId = await newWorkflow();
        const { json } = await start(workflowId);
        await finishBackgroundWork();
        return { workflowId, runId: json.data?.runId as string };
    }

    it("returns the persisted run and all its events", async () => {
        const { workflowId, runId } = await finishedRun();

        const { response, json } = await read(workflowId, runId);

        expect(response.status).toBe(200);
        expect(response.headers.get("cache-control")).toBe("no-store");
        expect(json.data?.run).toMatchObject({
            id: runId,
            workflowId,
            status: "succeeded",
            outputs: [{ nodeId: "out", output: "HI" }],
            lastSeq: 8,
        });
        const events = json.data?.events as { seq: number; type: string }[];
        expect(events.map(({ seq }) => seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
        expect(events[0].type).toBe("run.started");
        expect(events.at(-1)?.type).toBe("run.succeeded");
        // Neither the definition nor the input are part of the answer.
        expect(JSON.stringify(json)).not.toContain('"definition"');
    });

    it.each([
        ["0", 8],
        ["3", 5],
        ["7", 1],
        ["8", 0],
        ["448", 0],
    ])("returns only the events after afterSeq=%s", async (afterSeq, count) => {
        const { workflowId, runId } = await finishedRun();

        const { json } = await read(workflowId, runId, `?afterSeq=${afterSeq}`);

        const events = json.data?.events as { seq: number }[];
        expect(events).toHaveLength(count);
        expect(events.every(({ seq }) => seq > Number(afterSeq))).toBe(true);
    });

    it.each(["-1", "1.5", "abc", "", "449", "1e2", "0x10", "99999999999"])(
        "answers 400 for afterSeq=%j",
        async (afterSeq) => {
            const { workflowId, runId } = await finishedRun();

            const { response, json } = await read(
                workflowId,
                runId,
                `?afterSeq=${encodeURIComponent(afterSeq)}`,
            );

            expect(response.status).toBe(400);
            expect(json.error?.code).toBe("INVALID_REQUEST");
        },
    );

    it("answers 404 for another user's run, as for a missing one", async () => {
        const { workflowId, runId } = await finishedRun();
        signIn(OTHER);

        const foreign = await read(workflowId, runId);
        const missing = await read(workflowId, crypto.randomUUID());

        expect(foreign.response.status).toBe(404);
        expect(foreign.json).toEqual(missing.json);
    });

    it("answers 404 when the run belongs to another workflow, or the IDs are malformed", async () => {
        const { runId } = await finishedRun();

        expect((await read(await newWorkflow(), runId)).response.status).toBe(404);
        expect((await read("nope", runId)).response.status).toBe(404);
        expect((await read(crypto.randomUUID(), "nope")).response.status).toBe(404);
    });

    it("reports the stored status, whatever the events say", async () => {
        const workflowId = await newWorkflow();
        const runId = await strandedRun(workflowId);
        await goStale(runId);
        await recover(workflowId, runId);

        const { json } = await read(workflowId, runId);

        // The events stop at run.started, as they do after a recovery. A replay
        // would call this run running; the database says failed.
        expect(json.data?.run).toMatchObject({
            status: "failed",
            errorCode: "RUN_INTERRUPTED",
        });
        expect(json.data?.events).toHaveLength(1);
    });

    it("never shows an event newer than the run it sits beside", async () => {
        const workflowId = await newWorkflow();
        const runId = await strandedRun(workflowId);
        // An event that the run's own counter does not yet cover.
        await db.query(
            `insert into public.workflow_run_events
                 (run_id, user_id, seq, type, node_id, payload, created_at)
             values ($1, $2, 2, 'node.started', 'in',
                     '{"input":"hi"}'::jsonb, now())`,
            [runId, OWNER],
        );

        const { json } = await read(workflowId, runId);

        expect((json.data?.events as unknown[]).length).toBe(1);
    });

    it("writes nothing, and never recovers a stale run", async () => {
        const workflowId = await newWorkflow();
        const runId = await strandedRun(workflowId);
        await goStale(runId, "3 hours");
        const before = await fingerprint();

        for (const query of ["", "?afterSeq=0", "?afterSeq=1"]) {
            const { response } = await read(workflowId, runId, query);
            expect(response.status).toBe(200);
        }
        await read(workflowId, runId, "?afterSeq=bad");

        expect(await fingerprint()).toBe(before);
        expect(await row(runId)).toMatchObject({ status: "running" });
    });

    it("answers 500 without database details", async () => {
        const workflowId = await newWorkflow();
        const runId = await strandedRun(workflowId);
        const chain: object = new Proxy(function () {}, {
            get: (_target, property) =>
                property === "overrideTypes"
                    ? async () => ({
                          data: null,
                          error: { code: "XX000", message: "secret db detail" },
                      })
                    : chain,
        });
        mocks.client = new Proxy(clientFor(OWNER), {
            get: (target, property) =>
                property === "from" ? () => chain : Reflect.get(target, property),
        });

        const { response, json } = await read(workflowId, runId);

        expect(response.status).toBe(500);
        expect(JSON.stringify(json)).not.toContain("secret");
    });
});

describe("POST /api/workflows/[id]/runs/[runId]/cancel", () => {
    it("records the request and leaves the run to stop itself: 202", async () => {
        const workflowId = await newWorkflow();
        const runId = await strandedRun(workflowId);

        const { response, json } = await cancel(workflowId, runId);

        expect(response.status).toBe(202);
        expect(json.data).toEqual({
            runId,
            status: "running",
            cancelRequested: true,
        });
        const stored = await row(runId);
        expect(stored.status).toBe("running");
        expect(stored.cancel_requested_at).not.toBeNull();
    });

    it("keeps the time of the first request when repeated", async () => {
        const workflowId = await newWorkflow();
        const runId = await strandedRun(workflowId);
        await cancel(workflowId, runId);
        const first = (await row(runId)).cancel_requested_at;

        const again = await cancel(workflowId, runId);

        expect(again.response.status).toBe(202);
        expect((await row(runId)).cancel_requested_at).toEqual(first);
    });

    it("answers a finished run with 200 and changes nothing", async () => {
        const workflowId = await newWorkflow();
        const { json: started } = await start(workflowId);
        await finishBackgroundWork();
        const runId = started.data?.runId as string;
        const before = await fingerprint();

        const { response, json } = await cancel(workflowId, runId);

        expect(response.status).toBe(200);
        expect(json.data).toEqual({
            runId,
            status: "succeeded",
            cancelRequested: false,
        });
        expect(await fingerprint()).toBe(before);
    });

    it("answers 404 for another user's run, changing nothing", async () => {
        const workflowId = await newWorkflow();
        const runId = await strandedRun(workflowId);
        signIn(OTHER);
        const before = await fingerprint();

        const { response } = await cancel(workflowId, runId);

        expect(response.status).toBe(404);
        expect(await fingerprint()).toBe(before);
    });

    it("answers 404 for a missing run, another workflow or a malformed ID", async () => {
        const workflowId = await newWorkflow();
        const runId = await strandedRun(workflowId);

        expect((await cancel(workflowId, crypto.randomUUID())).response.status).toBe(404);
        expect((await cancel(await newWorkflow(), runId)).response.status).toBe(404);
        expect((await cancel(workflowId, "nope")).response.status).toBe(404);
        expect((await row(runId)).cancel_requested_at).toBeNull();
    });

    it("answers 500 without database details", async () => {
        const workflowId = await newWorkflow();
        const runId = await strandedRun(workflowId);
        mocks.client = new Proxy(clientFor(OWNER), {
            get: (target, property) =>
                property === "rpc"
                    ? async () => ({
                          data: null,
                          error: { code: "XX000", message: "secret db detail" },
                      })
                    : Reflect.get(target, property),
        });

        const { response, json } = await cancel(workflowId, runId);

        expect(response.status).toBe(500);
        expect(JSON.stringify(json)).not.toContain("secret");
    });
});

describe("POST /api/workflows/[id]/runs/[runId]/recover", () => {
    it("fails a stale run as interrupted, and frees its capacity", async () => {
        const workflowId = await newWorkflow();
        const runId = await strandedRun(workflowId);
        await goStale(runId);

        const { response, json } = await recover(workflowId, runId);

        expect(response.status).toBe(200);
        expect(json.data).toEqual({ runId, status: "failed", recovered: true });
        expect(await row(runId)).toMatchObject({
            status: "failed",
            error_code: "RUN_INTERRUPTED",
        });
        // The workflow is no longer blocked by it.
        const next = await start(workflowId);
        expect(next.response.status).toBe(202);
        await finishBackgroundWork();
    });

    it("releases a slot of the per-user limit", async () => {
        const runs: string[] = [];
        for (let i = 0; i < 3; i += 1) {
            const workflowId = await newWorkflow();
            runs.push(await strandedRun(workflowId));
        }
        const refused = await start(await newWorkflow());
        expect(refused.json.error?.code).toBe("TOO_MANY_RUNS");

        await goStale(runs[0]);
        const { rows } = await db.query<{ workflow_id: string }>(
            "select workflow_id from public.workflow_runs where id = $1",
            [runs[0]],
        );
        await recover(rows[0].workflow_id, runs[0]);

        expect((await start(await newWorkflow())).response.status).toBe(202);
        await finishBackgroundWork();
    });

    it.each(["0 seconds", "1 minute", "14 minutes"])(
        "refuses to recover a run silent for only %s: it stays running",
        async (silence) => {
            const workflowId = await newWorkflow();
            const runId = await strandedRun(workflowId);
            await goStale(runId, silence);
            const before = await fingerprint();

            const { response, json } = await recover(workflowId, runId);

            expect(response.status).toBe(200);
            expect(json.data).toEqual({
                runId,
                status: "running",
                recovered: false,
            });
            expect(await fingerprint()).toBe(before);
        },
    );

    it("does not recover a finished run, and says so", async () => {
        const workflowId = await newWorkflow();
        const { json: started } = await start(workflowId);
        await finishBackgroundWork();
        const runId = started.data?.runId as string;
        const before = await fingerprint();

        const { json } = await recover(workflowId, runId);

        expect(json.data).toEqual({
            runId,
            status: "succeeded",
            recovered: false,
        });
        expect(await fingerprint()).toBe(before);
    });

    it("says recovered only once", async () => {
        const workflowId = await newWorkflow();
        const runId = await strandedRun(workflowId);
        await goStale(runId);

        const first = await recover(workflowId, runId);
        const second = await recover(workflowId, runId);

        expect(first.json.data?.recovered).toBe(true);
        expect(second.json.data).toEqual({
            runId,
            status: "failed",
            recovered: false,
        });
    });

    it("does not start the workflow again", async () => {
        const workflowId = await newWorkflow();
        const runId = await strandedRun(workflowId);
        await goStale(runId);

        await recover(workflowId, runId);

        expect(mocks.afterCallbacks).toHaveLength(0);
        expect(
            (await db.query("select 1 from public.workflow_runs")).rows,
        ).toHaveLength(1);
    });

    it("answers 404 for another user's stale run, leaving it running", async () => {
        const workflowId = await newWorkflow();
        const runId = await strandedRun(workflowId);
        await goStale(runId);
        signIn(OTHER);

        const { response } = await recover(workflowId, runId);

        expect(response.status).toBe(404);
        expect(await row(runId)).toMatchObject({ status: "running" });
    });

    it("answers 404 for a missing run or another workflow", async () => {
        const workflowId = await newWorkflow();
        const runId = await strandedRun(workflowId);
        await goStale(runId);

        expect((await recover(workflowId, crypto.randomUUID())).response.status).toBe(404);
        expect((await recover(await newWorkflow(), runId)).response.status).toBe(404);
        expect(await row(runId)).toMatchObject({ status: "running" });
    });

    it("answers 500 without database details", async () => {
        const workflowId = await newWorkflow();
        const runId = await strandedRun(workflowId);
        mocks.client = new Proxy(clientFor(OWNER), {
            get: (target, property) =>
                property === "rpc"
                    ? async () => ({
                          data: null,
                          error: { code: "XX000", message: "secret db detail" },
                      })
                    : Reflect.get(target, property),
        });

        const { response, json } = await recover(workflowId, runId);

        expect(response.status).toBe(500);
        expect(JSON.stringify(json)).not.toContain("secret");
    });
});

describe("pausing, approving and resuming a run", () => {
    it("starts a workflow with an approval and leaves it paused and active", async () => {
        const { workflowId, runId } = await approvalRun();

        expect(await row(runId)).toMatchObject({
            status: "paused",
            pause_reason: "approval",
            waiting_node_id: "ok",
            approval_decision: null,
        });
        const { json } = await active(workflowId);
        expect(json.data).toEqual({
            run: {
                runId,
                status: "paused",
                workflowRevision: 1,
                startedAt: expect.any(String),
            },
        });
        const read_ = await read(workflowId, runId);
        expect(read_.json.data?.run).toMatchObject({
            status: "paused",
            pauseReason: "approval",
            waitingNodeId: "ok",
            approvalDecision: null,
        });
        // Never the lease, whatever the run is doing.
        expect(JSON.stringify(read_.json)).not.toMatch(/lease|token|claim/i);
    });

    it("refuses a workflow with more approval nodes than a run has room for", async () => {
        const ids = ["a1", "a2", "a3", "a4", "a5", "a6"];
        const many = engine.definition(
            [
                engine.node("in", "input"),
                ...ids.map((id) => engine.node(id, "approval")),
                engine.node("out", "output"),
            ],
            [
                engine.edge("in", "a1"),
                ...ids.slice(1).map((id, i) => engine.edge(ids[i], id)),
                engine.edge("a6", "out"),
            ],
        );
        const workflowId = await newWorkflow(many);
        const before = await fingerprint();

        const { response, json } = await start(workflowId);

        expect(response.status).toBe(422);
        expect(json.error?.code).toBe("TOO_MANY_APPROVALS");
        // Nothing was created for it.
        expect(await fingerprint()).toEqual(before);
        expect(mocks.afterCallbacks).toHaveLength(0);
    });

    describe("pause", () => {
        it("records the request for a run that is being executed: 202", async () => {
            const workflowId = await newWorkflow();
            const runId = await strandedRun(workflowId);

            const { response, json } = await pause(workflowId, runId);

            expect(response.status).toBe(202);
            expect(json.data).toEqual({ runId, status: "running", pauseRequested: true });
            expect((await row(runId)).pause_requested_at).not.toBeNull();
        });

        it("leaves a paused or finished run alone: 200", async () => {
            const { workflowId, runId } = await approvalRun();
            const paused = await pause(workflowId, runId);
            expect(paused.response.status).toBe(200);
            expect(paused.json.data).toEqual({
                runId,
                status: "paused",
                pauseRequested: false,
            });

            await cancel(workflowId, runId);
            const ended = await pause(workflowId, runId);
            expect(ended.json.data).toMatchObject({
                status: "cancelled",
                pauseRequested: false,
            });
        });

        it("does not claim a pause was recorded when a stop was already requested", async () => {
            const workflowId = await newWorkflow();
            const runId = await strandedRun(workflowId);
            expect((await cancel(workflowId, runId)).response.status).toBe(202);

            const { response, json } = await pause(workflowId, runId);

            expect(response.status).toBe(200);
            expect(json.data).toEqual({ runId, status: "running", pauseRequested: false });
            expect((await row(runId)).pause_requested_at).toBeNull();
        });

        it("answers a repeated request as recorded: 202", async () => {
            const workflowId = await newWorkflow();
            const runId = await strandedRun(workflowId);
            await pause(workflowId, runId);

            const again = await pause(workflowId, runId);

            expect(again.response.status).toBe(202);
            expect(again.json.data).toEqual({ runId, status: "running", pauseRequested: true });
        });

        it("answers 409 RUN_BUDGET_EXHAUSTED when the run has used all its pauses", async () => {
            const workflowId = await newWorkflow();
            const runId = await strandedRun(workflowId);
            await db.query("update public.workflow_runs set pause_count = 10 where id = $1", [runId]);

            const { response, json } = await pause(workflowId, runId);

            expect(response.status).toBe(409);
            expect(json.error?.code).toBe("RUN_BUDGET_EXHAUSTED");
            expect((await row(runId)).pause_requested_at).toBeNull();
        });

        it("answers 409 RUN_LIMIT_EXCEEDED when there is no room to pause", async () => {
            const workflowId = await newWorkflow();
            const runId = await strandedRun(workflowId);
            await db.query(
                "update public.workflow_runs set event_bytes = 25000000 where id = $1",
                [runId],
            );

            const { response, json } = await pause(workflowId, runId);

            expect(response.status).toBe(409);
            expect(json.error?.code).toBe("RUN_LIMIT_EXCEEDED");
        });

        it("answers 404 for a run that is not the caller's or does not belong here", async () => {
            const workflowId = await newWorkflow();
            const runId = await strandedRun(workflowId);
            signIn(OTHER);
            expect((await pause(workflowId, runId)).response.status).toBe(404);
            signIn(OWNER);
            expect((await pause(await newWorkflow(), runId)).response.status).toBe(404);
            signIn(null);
            expect((await pause(workflowId, runId)).response.status).toBe(401);
        });
    });

    describe("approval", () => {
        it.each([
            ["not JSON", "nope"],
            ["no decision", { nodeId: "ok" }],
            ["an unknown decision", { nodeId: "ok", decision: "maybe" }],
            ["an empty node", { nodeId: "", decision: "approved" }],
            ["an extra key", { nodeId: "ok", decision: "approved", by: "me" }],
        ])("answers 400 for %s", async (_name, payload) => {
            const { workflowId, runId } = await approvalRun();
            const { response, json } = await decide(workflowId, runId, payload);
            expect(response.status).toBe(400);
            expect(json.error?.code).toBe("INVALID_REQUEST");
            expect((await row(runId)).approval_decision).toBeNull();
        });

        it("records a decision, repeats it harmlessly and refuses a different one", async () => {
            const { workflowId, runId } = await approvalRun();
            const approve = { nodeId: "ok", decision: "approved" };

            const first = await decide(workflowId, runId, approve);
            expect(first.response.status).toBe(200);
            expect(first.json.data).toEqual({ runId, nodeId: "ok", decision: "approved" });
            const again = await decide(workflowId, runId, approve);
            expect(again.response.status).toBe(200);

            const conflict = await decide(workflowId, runId, { ...approve, decision: "rejected" });
            expect(conflict.response.status).toBe(409);
            expect(conflict.json.error?.code).toBe("APPROVAL_ALREADY_DECIDED");
            expect(await row(runId)).toMatchObject({
                status: "paused",
                approval_decision: "approved",
            });
            // It is recorded, not acted on: the run waits to be resumed.
            expect(mocks.afterCallbacks).toHaveLength(0);
        });

        it("refuses a node that is not waiting, and hides the run from others", async () => {
            const { workflowId, runId } = await approvalRun();
            const wrong = await decide(workflowId, runId, { nodeId: "in", decision: "approved" });
            expect(wrong.response.status).toBe(409);
            expect(wrong.json.error?.code).toBe("APPROVAL_NOT_WAITING");

            signIn(OTHER);
            expect(
                (await decide(workflowId, runId, { nodeId: "ok", decision: "approved" })).response.status,
            ).toBe(404);
            signIn(null);
            expect(
                (await decide(workflowId, runId, { nodeId: "ok", decision: "approved" })).response.status,
            ).toBe(401);
        });
    });

    describe("resume", () => {
        it("does not run a run whose approval has no decision: 200", async () => {
            const { workflowId, runId } = await approvalRun();
            const events = (await row(runId)).last_seq;

            const { response, json } = await resume(workflowId, runId);

            expect(response.status).toBe(200);
            expect(json.data).toEqual({
                runId,
                status: "paused",
                approvalPending: true,
            });
            expect(mocks.afterCallbacks).toHaveLength(0);
            expect((await row(runId)).last_seq).toBe(events);
        });

        it("continues an approved run in the background: 202, then it succeeds", async () => {
            const { workflowId, runId } = await approvalRun();
            await decide(workflowId, runId, { nodeId: "ok", decision: "approved" });

            const { response, json } = await resume(workflowId, runId);

            expect(response.status).toBe(202);
            expect(json.data).toEqual({ runId, status: "running", mode: "paused" });
            expect(mocks.afterCallbacks).toHaveLength(1);
            await finishBackgroundWork();
            expect(await row(runId)).toMatchObject({ status: "succeeded", lease_token: null });
        });

        it("ends a rejected run as failed", async () => {
            const { workflowId, runId } = await approvalRun();
            await decide(workflowId, runId, { nodeId: "ok", decision: "rejected" });
            await resume(workflowId, runId);
            await finishBackgroundWork();

            expect(await row(runId)).toMatchObject({
                status: "failed",
                error_code: "APPROVAL_REJECTED",
            });
        });

        it("refuses a run that is being executed: 409", async () => {
            const workflowId = await newWorkflow();
            const runId = await strandedRun(workflowId);

            const { response, json } = await resume(workflowId, runId);

            expect(response.status).toBe(409);
            expect(json.error?.code).toBe("RUN_BEING_EXECUTED");
            expect(mocks.afterCallbacks).toHaveLength(0);
        });

        it("answers 409 RUN_BUDGET_EXHAUSTED when the run has used all its recoveries", async () => {
            const workflowId = await newWorkflow();
            const runId = await strandedRun(workflowId);
            await goStale(runId, "1 minute");
            await db.query("update public.workflow_runs set recovery_count = 3 where id = $1", [runId]);

            const { response, json } = await resume(workflowId, runId);

            expect(response.status).toBe(409);
            expect(json.error?.code).toBe("RUN_BUDGET_EXHAUSTED");
            expect(mocks.afterCallbacks).toHaveLength(0);
        });

        it("recovers a run whose executor stopped", async () => {
            const workflowId = await newWorkflow();
            const runId = await strandedRun(workflowId);
            await goStale(runId, "1 minute");

            const { response, json } = await resume(workflowId, runId);

            expect(response.status).toBe(202);
            expect(json.data).toMatchObject({ mode: "interrupted" });
            await finishBackgroundWork();
            expect(await row(runId)).toMatchObject({ status: "succeeded", recovery_count: 1 });
        });

        it("refuses an ended run: 409", async () => {
            const { workflowId, runId } = await approvalRun();
            await cancel(workflowId, runId);

            const { response, json } = await resume(workflowId, runId);

            expect(response.status).toBe(409);
            expect(json.error?.code).toBe("RUN_ENDED");
        });

        it("answers 503 while execution is off, 404 for another user's run, and 401 signed out", async () => {
            const { workflowId, runId } = await approvalRun();
            vi.stubEnv(EXECUTION_ENABLED_VARIABLE, "false");
            const off = await resume(workflowId, runId);
            expect(off.response.status).toBe(503);
            expect(off.json.error?.code).toBe("EXECUTION_DISABLED");
            vi.stubEnv(EXECUTION_ENABLED_VARIABLE, "true");

            signIn(OTHER);
            expect((await resume(workflowId, runId)).response.status).toBe(404);
            signIn(null);
            expect((await resume(workflowId, runId)).response.status).toBe(401);
            expect(mocks.afterCallbacks).toHaveLength(0);
        });
    });
});
