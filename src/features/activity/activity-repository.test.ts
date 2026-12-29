import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
    ACTIVITY_FEED_LIMIT,
    ActivityQueryError,
    getActivityFeed,
    type ActivitySupabaseClient,
} from "@/features/activity/activity-repository";

const USER_ID = "11111111-1111-4111-8111-111111111111";
const AGENT_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

type Call = { method: string; args: unknown[] };
type Result = { data: unknown; error: unknown };
type Handler = (table: string, calls: Call[]) => Result;
type LoggedQuery = { table: string; calls: Call[] };

/** Chainable, thenable stand-in for a PostgREST query builder. */
function createBuilder(table: string, handler: Handler, log: LoggedQuery[]) {
    const calls: Call[] = [];
    log.push({ table, calls });
    const builder: Record<string, unknown> = {};
    for (const method of [
        "select",
        "eq",
        "in",
        "order",
        "limit",
        "maybeSingle",
        "overrideTypes",
    ]) {
        builder[method] = (...args: unknown[]) => {
            calls.push({ method, args });
            return builder;
        };
    }
    builder.then = (
        resolve: (value: Result) => unknown,
        reject: (reason: unknown) => unknown,
    ) => Promise.resolve(handler(table, calls)).then(resolve, reject);
    return builder;
}

function createClient(
    handler: Handler,
    auth: () => Promise<unknown> = async () => ({
        data: { user: { id: USER_ID } },
        error: null,
    }),
) {
    const log: LoggedQuery[] = [];
    const getUser = vi.fn(auth);
    const client = {
        auth: { getUser },
        from: (table: string) => createBuilder(table, handler, log),
    } as unknown as ActivitySupabaseClient;
    return { client, log, getUser };
}

const callsOf = (calls: Call[], method: string) =>
    calls.filter((call) => call.method === method);
const queryFor = (log: LoggedQuery[], table: string) =>
    log.find((query) => query.table === table)!.calls;

type Data = {
    activity?: unknown[];
    executions?: unknown[];
    profile?: unknown;
};

function serve(data: Data = {}): Handler {
    return (table) => {
        if (table === "activity_events")
            return { data: data.activity ?? [], error: null };
        if (table === "executions")
            return { data: data.executions ?? [], error: null };
        return { data: data.profile ?? null, error: null };
    };
}

const agentRow = (id: string, createdAt: string, type = "agent.created") => ({
    id,
    user_id: USER_ID,
    event_type: type,
    agent_id: AGENT_ID,
    agent_name: "Researcher",
    created_at: createdAt,
});

const executionRow = (overrides: Record<string, unknown> = {}) => ({
    id: "x1",
    agent_id: AGENT_ID,
    status: "succeeded",
    created_at: "2026-12-20T10:00:00.000Z",
    started_at: "2026-12-20T10:00:01.000Z",
    completed_at: "2026-12-20T10:00:05.000Z",
    agent: { name: "Researcher" },
    ...overrides,
});

beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
    vi.restoreAllMocks();
});

describe("authentication and user scoping", () => {
    it("scopes every query to the authenticated user", async () => {
        const { client, log, getUser } = createClient(serve());
        await getActivityFeed(client);

        expect(getUser).toHaveBeenCalledTimes(1);
        expect(callsOf(queryFor(log, "activity_events"), "eq")).toContainEqual({
            method: "eq",
            args: ["user_id", USER_ID],
        });
        expect(callsOf(queryFor(log, "executions"), "eq")).toContainEqual({
            method: "eq",
            args: ["user_id", USER_ID],
        });
        expect(callsOf(queryFor(log, "profiles"), "eq")).toContainEqual({
            method: "eq",
            args: ["id", USER_ID],
        });
    });

    it("queries nothing and reports unauthenticated without a user", async () => {
        const { client, log } = createClient(serve(), async () => ({
            data: { user: null },
            error: null,
        }));
        await expect(getActivityFeed(client)).rejects.toMatchObject({
            kind: "unauthenticated",
        });
        expect(log).toHaveLength(0);
    });

    it.each([400, 401, 403])("treats auth status %i as unauthenticated", async (status) => {
        const { client } = createClient(serve(), async () => ({
            data: { user: null },
            error: { status },
        }));
        await expect(getActivityFeed(client)).rejects.toMatchObject({
            kind: "unauthenticated",
        });
    });

    it("reports other auth failures as query_failed", async () => {
        const server = createClient(serve(), async () => ({
            data: { user: null },
            error: { status: 500 },
        }));
        await expect(getActivityFeed(server.client)).rejects.toMatchObject({
            kind: "query_failed",
        });
        const thrown = createClient(serve(), async () => {
            throw new Error("network");
        });
        await expect(getActivityFeed(thrown.client)).rejects.toMatchObject({
            kind: "query_failed",
        });
    });
});

describe("query shape", () => {
    it("never selects execution content", async () => {
        const { client, log } = createClient(serve());
        await getActivityFeed(client);

        const columns = String(
            callsOf(queryFor(log, "executions"), "select")[0].args[0],
        );
        expect(columns).toBe(
            "id,agent_id,status,created_at,started_at,completed_at,agent:agents!executions_agent_user_fkey(name)",
        );
        for (const forbidden of ["input", "output", "error_message", "task_description"]) {
            expect(columns).not.toContain(forbidden);
        }
    });

    it("selects only the activity event and profile columns", async () => {
        const { client, log } = createClient(serve());
        await getActivityFeed(client);
        expect(callsOf(queryFor(log, "activity_events"), "select")[0].args).toEqual([
            "id,user_id,event_type,agent_id,agent_name,created_at",
        ]);
        expect(callsOf(queryFor(log, "profiles"), "select")[0].args).toEqual([
            "notifications_seen_at",
        ]);
    });

    it("limits executions to statuses the app produces, newest first", async () => {
        const { client, log } = createClient(serve());
        await getActivityFeed(client);
        const calls = queryFor(log, "executions");
        expect(callsOf(calls, "in")[0].args).toEqual([
            "status",
            ["running", "succeeded", "failed"],
        ]);
        expect(callsOf(calls, "order").map((c) => c.args)).toEqual([
            ["created_at", { ascending: false }],
            ["id", { ascending: false }],
        ]);
    });
});

describe("feed contents", () => {
    it("returns an empty feed and null read state when there is no data", async () => {
        const { client } = createClient(serve());
        await expect(getActivityFeed(client)).resolves.toEqual({
            events: [],
            notificationsSeenAt: null,
        });
    });

    it("maps agent events and skips unsupported types", async () => {
        const { client } = createClient(
            serve({
                activity: [
                    agentRow("e1", "2026-12-20T09:00:00.000Z", "agent.updated"),
                    agentRow("e2", "2026-12-20T08:00:00.000Z", "agent.deleted"),
                ],
            }),
        );
        const { events } = await getActivityFeed(client);
        expect(events).toHaveLength(1);
        expect(events[0]).toMatchObject({
            id: "activity:e1",
            type: "agent.updated",
            agentName: "Researcher",
            userId: USER_ID,
        });
    });

    it("keeps both lifecycle events of finished executions", async () => {
        const { client } = createClient(
            serve({
                executions: [
                    executionRow(),
                    executionRow({
                        id: "x2",
                        status: "failed",
                        created_at: "2026-12-20T11:00:00.000Z",
                        started_at: "2026-12-20T11:00:01.000Z",
                        completed_at: "2026-12-20T11:00:03.000Z",
                    }),
                    executionRow({
                        id: "x3",
                        status: "running",
                        completed_at: null,
                    }),
                ],
            }),
        );
        const { events } = await getActivityFeed(client);
        expect(events.map((e) => e.id).sort()).toEqual(
            [
                "execution:x1:execution.started",
                "execution:x1:execution.succeeded",
                "execution:x2:execution.started",
                "execution:x2:execution.failed",
                "execution:x3:execution.started",
            ].sort(),
        );
    });

    it("merges both sources newest first", async () => {
        const { client } = createClient(
            serve({
                activity: [agentRow("e1", "2026-12-20T10:00:03.000Z")],
                executions: [executionRow()],
            }),
        );
        const { events } = await getActivityFeed(client);
        expect(events.map((e) => e.id)).toEqual([
            "execution:x1:execution.succeeded",
            "activity:e1",
            "execution:x1:execution.started",
        ]);
    });

    it("handles missing agent metadata and embed shapes", async () => {
        const { client } = createClient(
            serve({
                executions: [
                    executionRow({ id: "x1", agent: null }),
                    executionRow({ id: "x2", agent: [{ name: "From array" }] }),
                ],
            }),
        );
        const { events } = await getActivityFeed(client);
        expect(events.find((e) => e.executionId === "x1")?.agentName).toBeNull();
        expect(events.find((e) => e.executionId === "x2")?.agentName).toBe(
            "From array",
        );
    });

    it("removes duplicate events", async () => {
        const row = agentRow("e1", "2026-12-20T10:00:00.000Z");
        const { client } = createClient(serve({ activity: [row, row] }));
        expect((await getActivityFeed(client)).events).toHaveLength(1);
    });

    it("never exposes content fields on events", async () => {
        const { client } = createClient(
            serve({
                executions: [
                    executionRow({
                        input: "secret",
                        output: "secret",
                        error_message: "secret",
                    }),
                ],
            }),
        );
        const feed = await getActivityFeed(client);
        expect(JSON.stringify(feed)).not.toContain("secret");
    });
});

describe("notification read state", () => {
    it("returns a valid notifications_seen_at", async () => {
        const { client } = createClient(
            serve({
                profile: { notifications_seen_at: "2026-12-20T10:00:00+00:00" },
            }),
        );
        expect((await getActivityFeed(client)).notificationsSeenAt).toBe(
            "2026-12-20T10:00:00+00:00",
        );
    });

    it.each([null, "garbage"])("maps %j to null", async (value) => {
        const { client } = createClient(
            serve({ profile: { notifications_seen_at: value } }),
        );
        expect((await getActivityFeed(client)).notificationsSeenAt).toBeNull();
    });
});

describe("bounds", () => {
    it("requests and returns at most the feed limit", async () => {
        const many = Array.from({ length: 80 }, (_, i) =>
            agentRow(
                `e${i}`,
                new Date(Date.UTC(2026, 11, 20, 0, 0, i)).toISOString(),
            ),
        );
        const { client, log } = createClient(serve({ activity: many }));
        const { events } = await getActivityFeed(client);

        expect(callsOf(queryFor(log, "activity_events"), "limit")[0].args).toEqual([
            ACTIVITY_FEED_LIMIT,
        ]);
        expect(callsOf(queryFor(log, "executions"), "limit")[0].args).toEqual([
            ACTIVITY_FEED_LIMIT,
        ]);
        expect(events).toHaveLength(ACTIVITY_FEED_LIMIT);
        expect(events[0].id).toBe("activity:e79");
    });

    it("clamps caller limits into 1..ACTIVITY_FEED_LIMIT", async () => {
        const small = createClient(serve());
        await getActivityFeed(small.client, 5);
        expect(callsOf(queryFor(small.log, "executions"), "limit")[0].args).toEqual([5]);

        for (const value of [0, -3, Number.NaN, 10_000]) {
            const { client, log } = createClient(serve());
            await getActivityFeed(client, value);
            const [limit] = callsOf(queryFor(log, "executions"), "limit")[0]
                .args as [number];
            expect(limit).toBeGreaterThanOrEqual(1);
            expect(limit).toBeLessThanOrEqual(ACTIVITY_FEED_LIMIT);
        }
    });
});

describe("failures", () => {
    it.each(["activity_events", "executions", "profiles"])(
        "surfaces a %s query failure instead of returning an empty feed",
        async (failing) => {
            const { client } = createClient((table) =>
                table === failing
                    ? { data: null, error: { code: "42P01", message: "secret detail" } }
                    : { data: table === "profiles" ? null : [], error: null },
            );
            await expect(getActivityFeed(client)).rejects.toBeInstanceOf(
                ActivityQueryError,
            );
            await expect(getActivityFeed(client)).rejects.toMatchObject({
                kind: "query_failed",
            });
        },
    );

    it("logs only an error code", async () => {
        const { client } = createClient((table) =>
            table === "executions"
                ? { data: null, error: { code: "XX000", message: "secret detail" } }
                : { data: table === "profiles" ? null : [], error: null },
        );
        await expect(getActivityFeed(client)).rejects.toThrow();
        const logged = vi.mocked(console.error).mock.calls.flat().join(" ");
        expect(logged).toContain("XX000");
        expect(logged).not.toContain("secret");
    });

    it("wraps unexpected thrown errors", async () => {
        const { client } = createClient(() => {
            throw new Error("boom");
        });
        await expect(getActivityFeed(client)).rejects.toMatchObject({
            kind: "query_failed",
        });
    });
});
