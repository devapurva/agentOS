import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
    ANALYTICS_PAGE_SIZE,
    AnalyticsQueryError,
    getAnalytics,
    type AnalyticsSupabaseClient,
} from "@/features/analytics/analytics-repository";
import { ANALYTICS_MAX_ROWS } from "@/features/analytics/analytics-data";

const NOW = new Date("2026-12-16T12:00:00.000Z");
const USER_ID = "11111111-1111-4111-8111-111111111111";
const AGENT_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const AGENT_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

type Call = { method: string; args: unknown[] };
type Result = { data: unknown; error: unknown };
type Handler = (table: string, calls: Call[]) => Result;
type LoggedQuery = { table: string; calls: Call[] };
type ExecutionRow = {
    agent_id: string;
    status: string;
    duration_ms: number | null;
    total_tokens: number | null;
    created_at: string;
};

/** Chainable, thenable stand-in for a PostgREST query builder. */
function createBuilder(
    table: string,
    handler: Handler,
    log: LoggedQuery[],
) {
    const calls: Call[] = [];
    log.push({ table, calls });
    const builder: Record<string, unknown> = {};
    for (const method of [
        "select",
        "eq",
        "lt",
        "gte",
        "in",
        "order",
        "range",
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
    } as unknown as AnalyticsSupabaseClient;
    return { client, log, getUser };
}

function queriesFor(log: LoggedQuery[], table: string) {
    return log
        .filter((query) => query.table === table)
        .map((query) => query.calls);
}

function callsOf(calls: Call[], method: string) {
    return calls.filter((call) => call.method === method);
}

function rowsNewestFirst(count: number, agent = AGENT_A): ExecutionRow[] {
    return Array.from({ length: count }, (_, index) => ({
        agent_id: agent,
        status: "succeeded",
        duration_ms: 1_000,
        total_tokens: 10,
        // index 0 is the newest; all within the last 7 days.
        created_at: new Date(
            NOW.getTime() - 60_000 - index * 1_000,
        ).toISOString(),
    }));
}

/** Serves `dataset` for executions via the recorded range(), like PostgREST. */
function serve(
    dataset: ExecutionRow[],
    agents: { id: string; name: string; icon_id: string }[] = [
        { id: AGENT_A, name: "Agent A", icon_id: "bot" },
        { id: AGENT_B, name: "Agent B", icon_id: "code" },
    ],
): Handler {
    return (table, calls) => {
        if (table === "agents") return { data: agents, error: null };
        const [from, to] = callsOf(calls, "range")[0].args as [number, number];
        return { data: dataset.slice(from, to + 1), error: null };
    };
}

beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
    vi.restoreAllMocks();
});

describe("authentication and user scoping", () => {
    it("scopes executions and agents to the authenticated user", async () => {
        const { client, log, getUser } = createClient(
            serve(rowsNewestFirst(3)),
        );
        await getAnalytics(client, { range: "7" }, NOW);

        expect(getUser).toHaveBeenCalledTimes(1);
        const [executionQuery] = queriesFor(log, "executions");
        const [agentQuery] = queriesFor(log, "agents");
        expect(callsOf(executionQuery, "eq")).toContainEqual({
            method: "eq",
            args: ["user_id", USER_ID],
        });
        expect(callsOf(agentQuery, "eq")).toContainEqual({
            method: "eq",
            args: ["user_id", USER_ID],
        });
    });

    it("throws unauthenticated, and queries nothing, when there is no user", async () => {
        const { client, log } = createClient(serve([]), async () => ({
            data: { user: null },
            error: null,
        }));

        await expect(
            getAnalytics(client, { range: "7" }, NOW),
        ).rejects.toMatchObject({ kind: "unauthenticated" });
        expect(log).toHaveLength(0);
    });

    it.each([400, 401, 403])(
        "treats an auth error with status %i as unauthenticated",
        async (status) => {
            const { client } = createClient(serve([]), async () => ({
                data: { user: null },
                error: { status },
            }));
            await expect(
                getAnalytics(client, { range: "7" }, NOW),
            ).rejects.toMatchObject({ kind: "unauthenticated" });
        },
    );

    it("reports other auth failures, and a thrown auth call, as query_failed", async () => {
        const server = createClient(serve([]), async () => ({
            data: { user: null },
            error: { status: 500 },
        }));
        await expect(
            getAnalytics(server.client, { range: "7" }, NOW),
        ).rejects.toMatchObject({ kind: "query_failed" });

        const thrown = createClient(serve([]), async () => {
            throw new Error("network");
        });
        await expect(
            getAnalytics(thrown.client, { range: "7" }, NOW),
        ).rejects.toMatchObject({ kind: "query_failed" });
    });
});

describe("query shape", () => {
    it("selects only the aggregation columns", async () => {
        const { client, log } = createClient(serve(rowsNewestFirst(1)));
        await getAnalytics(client, { range: "7" }, NOW);

        const [query] = queriesFor(log, "executions");
        expect(callsOf(query, "select")[0].args).toEqual([
            "agent_id,status,duration_ms,total_tokens,created_at",
        ]);
    });

    it("orders by created_at desc then id desc", async () => {
        const { client, log } = createClient(serve(rowsNewestFirst(1)));
        await getAnalytics(client, { range: "7" }, NOW);

        const [query] = queriesFor(log, "executions");
        expect(
            callsOf(query, "order").map((call) => call.args),
        ).toEqual([
            ["created_at", { ascending: false }],
            ["id", { ascending: false }],
        ]);
    });

    it.each([
        ["7", "2026-12-10T00:00:00.000Z"],
        ["30", "2026-11-17T00:00:00.000Z"],
        ["90", "2026-09-18T00:00:00.000Z"],
    ] as const)(
        "applies the UTC lower and exclusive upper bound for %s days",
        async (range, expectedStart) => {
            const { client, log } = createClient(serve(rowsNewestFirst(1)));
            await getAnalytics(client, { range }, NOW);

            const [query] = queriesFor(log, "executions");
            expect(callsOf(query, "gte")).toEqual([
                { method: "gte", args: ["created_at", expectedStart] },
            ]);
            expect(callsOf(query, "lt")).toEqual([
                { method: "lt", args: ["created_at", NOW.toISOString()] },
            ]);
        },
    );

    it("applies no lower bound for all time", async () => {
        const { client, log } = createClient(serve(rowsNewestFirst(1)));
        await getAnalytics(client, { range: "all" }, NOW);

        const [query] = queriesFor(log, "executions");
        expect(callsOf(query, "gte")).toHaveLength(0);
        expect(callsOf(query, "lt")).toHaveLength(1);
    });

    it("filters by agent only when one is supplied", async () => {
        const withAgent = createClient(serve(rowsNewestFirst(1)));
        await getAnalytics(
            withAgent.client,
            { range: "7", agentId: AGENT_A },
            NOW,
        );
        const [filtered] = queriesFor(withAgent.log, "executions");
        expect(callsOf(filtered, "eq")).toContainEqual({
            method: "eq",
            args: ["agent_id", AGENT_A],
        });

        const without = createClient(serve(rowsNewestFirst(1)));
        await getAnalytics(without.client, { range: "7" }, NOW);
        const [unfiltered] = queriesFor(without.log, "executions");
        expect(
            callsOf(unfiltered, "eq").some(
                (call) => call.args[0] === "agent_id",
            ),
        ).toBe(false);
    });

    it("uses one consistent now for the query bound and the summary", async () => {
        const { client, log } = createClient(serve(rowsNewestFirst(1)));
        const { summary } = await getAnalytics(client, { range: "7" }, NOW);

        const [query] = queriesFor(log, "executions");
        expect(callsOf(query, "lt")[0].args[1]).toBe(summary.windowEnd);
        expect(summary.windowEnd).toBe(NOW.toISOString());
    });
});

describe("pagination", () => {
    it("fetches one short page for a small result", async () => {
        const { client, log } = createClient(serve(rowsNewestFirst(250)));
        const { summary } = await getAnalytics(client, { range: "7" }, NOW);

        const queries = queriesFor(log, "executions");
        expect(queries).toHaveLength(1);
        expect(callsOf(queries[0], "range")[0].args).toEqual([
            0,
            ANALYTICS_PAGE_SIZE - 1,
        ]);
        expect(summary.sampleSize).toBe(250);
    });

    it("pages across multiple 1,000-row requests without gaps or overlap", async () => {
        const dataset = rowsNewestFirst(2_500);
        const { client, log } = createClient(serve(dataset));
        const { summary } = await getAnalytics(client, { range: "7" }, NOW);

        const ranges = queriesFor(log, "executions").map(
            (query) => callsOf(query, "range")[0].args,
        );
        expect(ranges).toEqual([
            [0, 999],
            [1000, 1999],
            [2000, 2999],
        ]);
        expect(summary.sampleSize).toBe(2_500);
        expect(summary.truncated).toBe(false);
        expect(summary.coveredFrom).toBe(dataset[2_499].created_at);
    });

    it("treats an offset past the end as the end of data when the last page was full", async () => {
        const dataset = rowsNewestFirst(1_000);
        const handler: Handler = (table, calls) => {
            if (table === "agents") return serve(dataset)(table, calls);
            const [from] = callsOf(calls, "range")[0].args as [number, number];
            return from >= dataset.length
                ? { data: null, error: { code: "PGRST103" } }
                : serve(dataset)(table, calls);
        };
        const { client } = createClient(handler);
        const { summary } = await getAnalytics(client, { range: "7" }, NOW);

        expect(summary.sampleSize).toBe(1_000);
        expect(summary.truncated).toBe(false);
    });

    it("does not flag exactly 10,000 rows as truncated", async () => {
        const { client, log } = createClient(
            serve(rowsNewestFirst(ANALYTICS_MAX_ROWS)),
        );
        const { summary } = await getAnalytics(client, { range: "7" }, NOW);

        expect(summary.sampleSize).toBe(ANALYTICS_MAX_ROWS);
        expect(summary.truncated).toBe(false);
        // Ten full pages, then a one-row page for the +1 probe returns empty.
        const ranges = queriesFor(log, "executions").map(
            (query) => callsOf(query, "range")[0].args,
        );
        expect(ranges.at(-1)).toEqual([10_000, 10_000]);
    });

    it("retrieves the 10,001st row and flags truncation", async () => {
        const dataset = rowsNewestFirst(ANALYTICS_MAX_ROWS + 500);
        const { client, log } = createClient(serve(dataset));
        const { summary } = await getAnalytics(client, { range: "7" }, NOW);

        const ranges = queriesFor(log, "executions").map(
            (query) => callsOf(query, "range")[0].args,
        );
        // Never asks for more than 10,001 rows in total.
        expect(ranges).toHaveLength(11);
        expect(ranges.at(-1)).toEqual([10_000, 10_000]);

        expect(summary.truncated).toBe(true);
        expect(summary.sampleSize).toBe(ANALYTICS_MAX_ROWS);
        // The oldest of the 10,001 fetched rows is dropped.
        expect(summary.coveredFrom).toBe(
            dataset[ANALYTICS_MAX_ROWS - 1].created_at,
        );
    });
});

describe("agent metadata", () => {
    it("queries only the relevant agent IDs and maps display details", async () => {
        const dataset = [
            ...rowsNewestFirst(2, AGENT_A),
            ...rowsNewestFirst(1, AGENT_B),
        ];
        const { client, log } = createClient(serve(dataset));
        const { summary, agentDetails } = await getAnalytics(
            client,
            { range: "7" },
            NOW,
        );

        const [agentQuery] = queriesFor(log, "agents");
        expect(callsOf(agentQuery, "select")[0].args).toEqual([
            "id,name,icon_id",
        ]);
        expect(callsOf(agentQuery, "in")[0].args).toEqual([
            "id",
            summary.agents.map((agent) => agent.agentId),
        ]);
        expect(agentDetails).toEqual({
            [AGENT_A]: { name: "Agent A", iconId: "bot" },
            [AGENT_B]: { name: "Agent B", iconId: "code" },
        });
    });

    it("keeps execution totals when agent metadata is missing", async () => {
        const { client } = createClient(
            serve(rowsNewestFirst(4), []),
        );
        const { summary, agentDetails } = await getAnalytics(
            client,
            { range: "7" },
            NOW,
        );

        expect(agentDetails).toEqual({});
        expect(summary.kpis.total).toBe(4);
        expect(summary.agents[0]).toMatchObject({
            agentId: AGENT_A,
            total: 4,
        });
    });

    it("uses a null icon for an unsupported icon id", async () => {
        const { client } = createClient(
            serve(rowsNewestFirst(1), [
                { id: AGENT_A, name: "Agent A", icon_id: "unknown" },
            ]),
        );
        const { agentDetails } = await getAnalytics(
            client,
            { range: "7" },
            NOW,
        );
        expect(agentDetails[AGENT_A]).toEqual({
            name: "Agent A",
            iconId: null,
        });
    });

    it("splits large agent lists into several bounded queries", async () => {
        const ids = Array.from(
            { length: 250 },
            (_, i) =>
                `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
        );
        const dataset = ids.flatMap((id) => rowsNewestFirst(1, id));
        const { client, log } = createClient(serve(dataset, []));
        await getAnalytics(client, { range: "7" }, NOW);

        const sizes = queriesFor(log, "agents").map(
            (query) => (callsOf(query, "in")[0].args[1] as string[]).length,
        );
        expect(sizes).toEqual([100, 100, 50]);
    });

    it("skips the agents query when there are no executions", async () => {
        const { client, log } = createClient(serve([]));
        const { summary, agentDetails } = await getAnalytics(
            client,
            { range: "7" },
            NOW,
        );

        expect(queriesFor(log, "agents")).toHaveLength(0);
        expect(summary.kpis.total).toBe(0);
        expect(agentDetails).toEqual({});
    });
});

describe("errors", () => {
    it("throws query_failed instead of returning empty analytics", async () => {
        const { client } = createClient((table, calls) =>
            table === "agents"
                ? serve([])(table, calls)
                : { data: null, error: { code: "42501", message: "secret" } },
        );

        const error = await getAnalytics(client, { range: "7" }, NOW).catch(
            (caught: unknown) => caught,
        );
        expect(error).toBeInstanceOf(AnalyticsQueryError);
        expect(error).toMatchObject({
            kind: "query_failed",
            message: "Analytics could not be loaded.",
        });
        expect((error as Error).message).not.toContain("secret");
    });

    it("fails on a later page instead of returning partial analytics", async () => {
        const dataset = rowsNewestFirst(2_500);
        const handler: Handler = (table, calls) => {
            if (table === "executions") {
                const [from] = callsOf(calls, "range")[0].args as [number];
                if (from === 1_000) {
                    return { data: null, error: { code: "57014" } };
                }
            }
            return serve(dataset)(table, calls);
        };
        const { client } = createClient(handler);

        await expect(
            getAnalytics(client, { range: "7" }, NOW),
        ).rejects.toMatchObject({ kind: "query_failed" });
    });

    it("does not treat PGRST103 on the first page as end of data", async () => {
        const { client } = createClient((table, calls) =>
            table === "agents"
                ? serve([])(table, calls)
                : { data: null, error: { code: "PGRST103" } },
        );
        await expect(
            getAnalytics(client, { range: "7" }, NOW),
        ).rejects.toMatchObject({ kind: "query_failed" });
    });

    it("fails when agent metadata cannot be loaded", async () => {
        const { client } = createClient((table, calls) =>
            table === "agents"
                ? { data: null, error: { code: "XX000" } }
                : serve(rowsNewestFirst(2))(table, calls),
        );
        await expect(
            getAnalytics(client, { range: "7" }, NOW),
        ).rejects.toMatchObject({
            kind: "query_failed",
            message: "Agent details could not be loaded.",
        });
    });

    it("rejects an unsupported execution status", async () => {
        const bad = [{ ...rowsNewestFirst(1)[0], status: "weird" }];
        const { client } = createClient(serve(bad));
        await expect(
            getAnalytics(client, { range: "7" }, NOW),
        ).rejects.toMatchObject({ kind: "query_failed" });
    });

    it("logs only an error code, never row content", async () => {
        const spy = vi.spyOn(console, "error").mockImplementation(() => {});
        const { client } = createClient((table, calls) =>
            table === "agents"
                ? serve([])(table, calls)
                : {
                      data: null,
                      error: { code: "42501", message: "private text" },
                  },
        );
        await getAnalytics(client, { range: "7" }, NOW).catch(() => {});

        expect(spy).toHaveBeenCalledWith(
            "Analytics executions query failed (code: 42501).",
        );
    });
});

describe("aggregation hand-off", () => {
    it("returns the Stage 1 summary computed from the fetched rows", async () => {
        const rows: ExecutionRow[] = [
            { ...rowsNewestFirst(1)[0], status: "succeeded" },
            { ...rowsNewestFirst(2)[1], status: "failed", total_tokens: null },
            { ...rowsNewestFirst(3)[2], status: "cancelled", duration_ms: null },
        ];
        const { client } = createClient(serve(rows));
        const { summary } = await getAnalytics(client, { range: "7" }, NOW);

        expect(summary.kpis).toMatchObject({
            total: 3,
            succeeded: 1,
            failed: 1,
            cancelled: 1,
            successRate: 0.5,
            durationSampleCount: 2,
        });
        expect(summary.kpis.tokens.reportedCount).toBe(2);
    });
});
