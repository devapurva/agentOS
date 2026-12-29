import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
    agent,
    AGENT_ID,
    configured,
    definition,
    edge,
    linear,
    node,
} from "@/features/workflows/engine/test-helpers";
import type { WorkflowsSupabaseClient } from "@/features/workflows/workflows-repository";
import { preflightWorkflowRun } from "@/features/workflows/workflows-run-preflight";

const USER_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_ID = "22222222-2222-4222-8222-222222222222";
const WORKFLOW_ID = "e1111111-1111-4111-8111-111111111111";

type Row = Record<string, unknown>;
type Query = { table: string; filters: [string, unknown][] };

const workflowRow = (shape: unknown = linear): Row => ({
    id: WORKFLOW_ID,
    user_id: USER_ID,
    name: "Triage",
    description: "",
    updated_at: "2026-12-29T10:00:00.000Z",
    definition: shape,
    revision: 2,
});
const agentRow = (change: Row = {}): Row => ({
    id: AGENT_ID,
    user_id: USER_ID,
    status: "Active",
    ...change,
});

/** An in-memory stand-in that really applies the eq and in filters. */
function createClient({
    workflows = [workflowRow()],
    agents = [agentRow()],
    userId = USER_ID as string | null,
    failing = "",
} = {}) {
    const queries: Query[] = [];
    const tables: Record<string, Row[]> = { workflows, agents };

    const from = (table: string) => {
        const query: Query = { table, filters: [] };
        queries.push(query);
        let single = false;
        const matches = (row: Row) =>
            query.filters.every(([column, value]) =>
                Array.isArray(value)
                    ? value.includes(row[column])
                    : row[column] === value,
            );
        const builder = {
            select: () => builder,
            eq(column: string, value: unknown) {
                query.filters.push([column, value]);
                return builder;
            },
            in(column: string, values: unknown[]) {
                query.filters.push([column, values]);
                return builder;
            },
            maybeSingle() {
                single = true;
                return builder;
            },
            overrideTypes: async () => {
                if (table === failing) {
                    return { data: null, error: { code: "XX000" } };
                }
                const rows = tables[table].filter(matches);
                return { data: single ? (rows[0] ?? null) : rows, error: null };
            },
        };
        return builder;
    };

    const client = {
        auth: {
            getUser: async () => ({
                data: { user: userId ? { id: userId } : null },
                error: userId ? null : { status: 401 },
            }),
        },
        from,
    } as unknown as WorkflowsSupabaseClient;
    return { client, queries };
}

const check = (options?: Parameters<typeof createClient>[0], revision = 2) =>
    preflightWorkflowRun(createClient(options).client, WORKFLOW_ID, revision);

const unavailable = {
    status: "not_ready",
    issues: [
        {
            code: "agent_unavailable",
            nodeId: "ai",
            message:
                "The agent selected for this node isn't available. Choose another one.",
        },
    ],
};

beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
    vi.restoreAllMocks();
});

describe("preflightWorkflowRun", () => {
    it("accepts a saved workflow with an owned, active agent", async () => {
        const { client, queries } = createClient();

        await expect(
            preflightWorkflowRun(client, WORKFLOW_ID, 2),
        ).resolves.toEqual({
            status: "ready",
            definition: linear,
            revision: 2,
        });
        expect(queries.map(({ table }) => table)).toEqual([
            "workflows",
            "agents",
        ]);
        for (const { filters } of queries) {
            expect(filters).toContainEqual(["user_id", USER_ID]);
        }
        expect(queries[1].filters).toContainEqual(["id", [AGENT_ID]]);
    });

    it("matches an agent ID written in upper case", async () => {
        const shape = configured(linear, {
            ai: { agentId: AGENT_ID.toUpperCase() },
        });

        await expect(
            check({ workflows: [workflowRow(shape)] }),
        ).resolves.toMatchObject({ status: "ready" });
    });

    it("needs no agent query without agent nodes", async () => {
        const shape = definition(
            [node("i", "input"), node("o", "output")],
            [edge("i", "o")],
        );
        const { client, queries } = createClient({
            workflows: [workflowRow(shape)],
        });

        await expect(
            preflightWorkflowRun(client, WORKFLOW_ID, 2),
        ).resolves.toMatchObject({ status: "ready" });
        expect(queries).toHaveLength(1);
    });

    it("reports a missing or deleted agent", async () => {
        await expect(check({ agents: [] })).resolves.toEqual(unavailable);
    });

    it("answers for another user's agent exactly as for a missing one", async () => {
        for (const status of ["Active", "Inactive"]) {
            await expect(
                check({ agents: [agentRow({ user_id: OTHER_ID, status })] }),
            ).resolves.toEqual(unavailable);
        }
    });

    it("blocks an inactive agent on every node that uses it", async () => {
        const shape = configured(
            definition(
                [
                    node("i", "input"),
                    node("a", "agent"),
                    node("b", "agent"),
                    node("o", "output"),
                ],
                [edge("i", "a"), edge("a", "b"), edge("b", "o")],
            ),
            { a: agent, b: agent },
        );

        await expect(
            check({
                workflows: [workflowRow(shape)],
                agents: [agentRow({ status: "Inactive" })],
            }),
        ).resolves.toMatchObject({
            status: "not_ready",
            issues: [
                { code: "agent_inactive", nodeId: "a" },
                { code: "agent_inactive", nodeId: "b" },
            ],
        });
    });

    it("refuses a stale revision", async () => {
        await expect(check(undefined, 1)).resolves.toMatchObject({
            status: "conflict",
        });
    });

    it.each([
        ["missing", {}],
        ["incomplete", { ai: {}, up: { toolId: "uppercase" } }],
        ["invalid", { ai: { agentId: "me" } }],
    ])("rejects %s node configuration", async (_case, configs) => {
        const shape = configured(
            {
                ...linear,
                nodes: linear.nodes.map((current) => ({
                    ...current,
                    data: { label: current.data.label },
                })),
            },
            configs,
        );
        const result = await check({ workflows: [workflowRow(shape)] });

        expect(result.status).toBe("not_ready");
    });

    it.each([
        ["does not exist", []],
        ["belongs to someone else", [{ ...workflowRow(), user_id: OTHER_ID }]],
    ])("finds nothing when the workflow %s", async (_case, workflows) => {
        await expect(check({ workflows })).resolves.toMatchObject({
            status: "not_found",
        });
    });

    it("requires a session before any query", async () => {
        const { client, queries } = createClient({ userId: null });

        await expect(
            preflightWorkflowRun(client, WORKFLOW_ID, 2),
        ).resolves.toMatchObject({ status: "unauthenticated" });
        expect(queries).toHaveLength(0);
    });

    it.each(["workflows", "agents"])(
        "reports a failed %s query without its details",
        async (failing) => {
            await expect(check({ failing })).resolves.toEqual({
                status: "error",
                message: "The workflow could not be checked. Please try again.",
            });
        },
    );
});
