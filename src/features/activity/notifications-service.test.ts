import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
    MARK_SEEN_ERROR_MESSAGE,
    loadNotificationState,
    markNotificationsSeen,
} from "@/features/activity/notifications-service";
import type { ActivitySupabaseClient } from "@/features/activity/activity-repository";

const USER_ID = "11111111-1111-4111-8111-111111111111";
const AGENT_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const EXEC_1 = "e1111111-1111-4111-8111-111111111111";
const EXEC_2 = "e2222222-2222-4222-8222-222222222222";

type Call = { method: string; args: unknown[] };
type Result = { data: unknown; error: unknown };
type Query = { table: string; calls: Call[] };

function setup(options: {
    executions?: unknown[];
    seenAt?: string | null;
    updateResult?: Result;
    failTable?: string;
    user?: unknown;
}) {
    const log: Query[] = [];
    const client = {
        auth: {
            getUser: async () => ({
                data: { user: "user" in options ? options.user : { id: USER_ID } },
                error: null,
            }),
        },
        from: (table: string) => {
            const calls: Call[] = [];
            log.push({ table, calls });
            const builder: Record<string, unknown> = {};
            for (const method of [
                "select", "eq", "in", "order", "limit", "update",
                "maybeSingle", "overrideTypes",
            ]) {
                builder[method] = (...args: unknown[]) => {
                    calls.push({ method, args });
                    return builder;
                };
            }
            builder.then = (
                resolve: (value: Result) => unknown,
                reject: (reason: unknown) => unknown,
            ) => {
                let result: Result;
                if (table === options.failTable) {
                    result = { data: null, error: { code: "XX000" } };
                } else if (table === "profiles") {
                    result = calls.some((c) => c.method === "update")
                        ? (options.updateResult ?? {
                              data: { notifications_seen_at: "x" },
                              error: null,
                          })
                        : {
                              data: { notifications_seen_at: options.seenAt ?? null },
                              error: null,
                          };
                } else if (table === "executions") {
                    result = { data: options.executions ?? [], error: null };
                } else {
                    result = { data: [], error: null };
                }
                return Promise.resolve(result).then(resolve, reject);
            };
            return builder;
        },
    } as unknown as ActivitySupabaseClient;
    const updates = () =>
        log.filter(
            (q) => q.table === "profiles" && q.calls.some((c) => c.method === "update"),
        );
    return { client, log, updates };
}

const execution = (id: string, status: string, completed: string) => ({
    id,
    agent_id: AGENT_ID,
    status,
    created_at: "2026-12-20T10:00:00.000Z",
    started_at: "2026-12-20T10:00:01.000Z",
    completed_at: completed,
    agent: { name: "Researcher" },
});

beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
    vi.restoreAllMocks();
});

describe("loadNotificationState", () => {
    it("returns an empty ready state when there are no finished runs", async () => {
        const { client } = setup({});
        await expect(loadNotificationState(client)).resolves.toEqual({
            status: "ready",
            items: [],
            unreadCount: 0,
        });
    });

    it("derives unread items from notifications_seen_at", async () => {
        const { client } = setup({
            seenAt: "2026-12-20T10:00:06.000Z",
            executions: [
                execution(EXEC_1, "succeeded", "2026-12-20T10:00:05.000Z"),
                execution(EXEC_2, "failed", "2026-12-20T10:00:09.000Z"),
            ],
        });
        const state = await loadNotificationState(client);
        expect(state).toMatchObject({ status: "ready", unreadCount: 1 });
        if (state.status !== "ready") throw new Error("unreachable");
        expect(state.items.map((i) => [i.executionId, i.unread])).toEqual([
            [EXEC_2, true],
            [EXEC_1, false],
        ]);
    });

    it("returns an explicit error state, not an empty one, on failure", async () => {
        const { client } = setup({ failTable: "executions" });
        const state = await loadNotificationState(client);
        expect(state.status).toBe("error");
    });

    it("returns an error state when unauthenticated", async () => {
        const { client } = setup({ user: null });
        expect((await loadNotificationState(client)).status).toBe("error");
    });
});

describe("markNotificationsSeen", () => {
    const executions = [
        execution(EXEC_1, "succeeded", "2026-12-20T10:00:05.000Z"),
        execution(EXEC_2, "failed", "2026-12-20T10:00:09.123456+00:00"),
    ];

    it("updates only the authenticated user's profile with a server-derived time", async () => {
        const { client, updates } = setup({ executions });
        const result = await markNotificationsSeen(client);

        expect(result).toMatchObject({
            ok: true,
            state: { status: "ready", unreadCount: 0 },
        });
        const [update] = updates();
        expect(update.calls.find((c) => c.method === "update")!.args).toEqual([
            { notifications_seen_at: "2026-12-20T10:00:09.123456+00:00" },
        ]);
        expect(update.calls.find((c) => c.method === "eq")!.args).toEqual([
            "id",
            USER_ID,
        ]);
    });

    it("takes no browser input, so no user ID can be supplied", () => {
        expect(markNotificationsSeen.length).toBe(1); // only the server client
    });

    it("does not write when nothing is unread", async () => {
        const { client, updates } = setup({
            executions,
            seenAt: "2026-12-20T10:00:09.123456+00:00",
        });
        expect(await markNotificationsSeen(client)).toMatchObject({ ok: true });
        expect(updates()).toHaveLength(0);
    });

    it("does not write when there are no finished runs", async () => {
        const { client, updates } = setup({});
        expect(await markNotificationsSeen(client)).toMatchObject({ ok: true });
        expect(updates()).toHaveLength(0);
    });

    it("reports a failed update without claiming success", async () => {
        const { client } = setup({
            executions,
            updateResult: { data: null, error: { code: "42501" } },
        });
        expect(await markNotificationsSeen(client)).toEqual({
            ok: false,
            message: MARK_SEEN_ERROR_MESSAGE,
        });
    });

    it("treats an update that matched no row as a failure", async () => {
        const { client } = setup({
            executions,
            updateResult: { data: null, error: null },
        });
        expect(await markNotificationsSeen(client)).toMatchObject({ ok: false });
    });

    it("fails when unauthenticated or when the feed cannot load", async () => {
        const anon = setup({ user: null });
        expect(await markNotificationsSeen(anon.client)).toMatchObject({ ok: false });
        expect(anon.updates()).toHaveLength(0);

        const broken = setup({ failTable: "activity_events" });
        expect(await markNotificationsSeen(broken.client)).toMatchObject({ ok: false });
        expect(broken.updates()).toHaveLength(0);
    });
});
