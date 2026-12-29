import { describe, expect, it } from "vitest";
import type { ActivityEvent } from "@/features/activity/activity-data";
import {
    buildNotificationItems,
    buildNotificationState,
    getNotificationHref,
    markStateRead,
} from "@/features/activity/notifications-data";

const USER = "11111111-1111-4111-8111-111111111111";
const AGENT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const EXEC_1 = "e1111111-1111-4111-8111-111111111111";
const EXEC_2 = "e2222222-2222-4222-8222-222222222222";

function event(overrides: Partial<ActivityEvent> = {}): ActivityEvent {
    return {
        id: "execution:x:execution.succeeded",
        type: "execution.succeeded",
        occurredAt: "2026-12-20T10:00:05.000Z",
        userId: USER,
        agentId: AGENT,
        agentName: "Researcher",
        executionId: EXEC_1,
        ...overrides,
    };
}

describe("notification selection", () => {
    it("includes only succeeded and failed execution events", () => {
        const items = buildNotificationItems(
            [
                event({ id: "a", type: "execution.started" }),
                event({ id: "b", type: "execution.succeeded" }),
                event({ id: "c", type: "execution.failed", executionId: EXEC_2 }),
                event({ id: "d", type: "agent.created", executionId: null }),
                event({ id: "e", type: "agent.updated", executionId: null }),
            ],
            null,
        );
        expect(items.map((item) => [item.id, item.outcome]).sort()).toEqual([
            ["b", "succeeded"],
            ["c", "failed"],
        ]);
    });

    it("orders newest first", () => {
        const items = buildNotificationItems(
            [
                event({ id: "old", occurredAt: "2026-12-20T10:00:00.000Z" }),
                event({ id: "new", occurredAt: "2026-12-21T10:00:00.000Z" }),
            ],
            null,
        );
        expect(items.map((item) => item.id)).toEqual(["new", "old"]);
    });

    it("drops events without a valid execution ID instead of inventing links", () => {
        expect(
            buildNotificationItems(
                [
                    event({ id: "a", executionId: null }),
                    event({ id: "b", executionId: "not-a-uuid" }),
                ],
                null,
            ),
        ).toEqual([]);
    });

    it("falls back to a deleted-agent label", () => {
        const [item] = buildNotificationItems(
            [event({ agentName: null, agentId: null })],
            null,
        );
        expect(item.agentLabel).toBe("Deleted agent");
    });
});

describe("read versus unread", () => {
    const seen = "2026-12-20T10:00:00.000Z";

    it("marks only strictly later completions unread", () => {
        const items = buildNotificationItems(
            [
                event({ id: "later", occurredAt: "2026-12-20T10:00:01.000Z" }),
                event({ id: "equal", occurredAt: seen }),
                event({ id: "earlier", occurredAt: "2026-12-20T09:00:00.000Z" }),
            ],
            seen,
        );
        expect(items.map((item) => [item.id, item.unread])).toEqual([
            ["later", true],
            ["equal", false],
            ["earlier", false],
        ]);
    });

    it("treats everything as unread when never seen", () => {
        const state = buildNotificationState([event()], null);
        expect(state).toMatchObject({ status: "ready", unreadCount: 1 });
    });

    it("does not count started events as unread", () => {
        const state = buildNotificationState(
            [event({ id: "s", type: "execution.started" })],
            null,
        );
        expect(state).toEqual({ status: "ready", items: [], unreadCount: 0 });
    });

    it("clears unread state with markStateRead", () => {
        const state = markStateRead(buildNotificationState([event()], null));
        expect(state).toMatchObject({ unreadCount: 0 });
        expect(state.status === "ready" && state.items[0].unread).toBe(false);
        const error = { status: "error", message: "x" } as const;
        expect(markStateRead(error)).toBe(error);
    });
});

describe("navigation", () => {
    it("links to the execution detail page", () => {
        expect(getNotificationHref(EXEC_1)).toBe(`/executions/${EXEC_1}`);
        const [item] = buildNotificationItems([event()], null);
        expect(item.href).toBe(`/executions/${EXEC_1}`);
    });
});
