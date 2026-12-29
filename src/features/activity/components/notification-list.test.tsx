import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/features/activity/notifications-actions", () => ({
    loadNotificationsAction: vi.fn(),
    markNotificationsSeenAction: vi.fn(),
}));

import { NotificationList } from "@/features/activity/components/notification-list";
import type { NotificationState } from "@/features/activity/notifications-data";
import { NotificationPopover } from "@/components/shared/notification-popover";

const EXEC = "e1111111-1111-4111-8111-111111111111";

const ready = (unread: boolean): NotificationState => ({
    status: "ready",
    unreadCount: unread ? 1 : 0,
    items: [
        {
            id: "n1",
            executionId: EXEC,
            agentLabel: "Researcher",
            outcome: "failed",
            occurredAt: "2026-12-20T10:00:05.000Z",
            unread,
            href: `/executions/${EXEC}`,
        },
    ],
});

const render = (
    state: NotificationState,
    overrides: Partial<Parameters<typeof NotificationList>[0]> = {},
) =>
    renderToStaticMarkup(
        <NotificationList
            state={state}
            refreshing={false}
            marking={false}
            markError=""
            onMarkAllRead={() => {}}
            onNavigate={() => {}}
            {...overrides}
        />,
    );

describe("NotificationList", () => {
    it("renders the empty state", () => {
        const html = render({ status: "ready", items: [], unreadCount: 0 });
        expect(html).toContain("You&#x27;re all caught up");
        expect(html).not.toContain("Mark all as read");
    });

    it("renders an error state, not the empty state", () => {
        const html = render({ status: "error", message: "Boom." });
        expect(html).toContain("load notifications");
        expect(html).toContain('role="alert"');
        expect(html).not.toContain("all caught up");
    });

    it("renders items with name, outcome, link and unread marker", () => {
        const html = render(ready(true));
        expect(html).toContain("Researcher failed");
        expect(html).toContain(`href="/executions/${EXEC}"`);
        expect(html).toContain("Unread");
        expect(html).toContain("Mark all as read");
        expect(html).toContain("1 unread in recent activity");
    });

    it("hides unread affordances when everything is read", () => {
        const html = render(ready(false));
        expect(html).not.toContain("Mark all as read");
        expect(html).not.toContain("Unread");
    });

    it("shows a mark-as-read failure without changing unread state", () => {
        const html = render(ready(true), { markError: "Try again." });
        expect(html).toContain("Try again.");
        expect(html).toContain("Mark all as read");
        expect(html).toContain("Unread");
    });

    it("reflects busy states", () => {
        const html = render(ready(true), { refreshing: true, marking: true });
        expect(html).toContain('aria-busy="true"');
        expect(html).toContain("Marking…");
    });
});

describe("NotificationPopover", () => {
    const noop = () => {};
    const html = (open: boolean, state: NotificationState) =>
        renderToStaticMarkup(
            <NotificationPopover
                open={open}
                onToggle={noop}
                onClose={noop}
                initialState={state}
            />,
        );

    it("shows the unread dot only for unread notifications", () => {
        expect(html(false, ready(true))).toContain("bg-primary");
        expect(html(false, ready(false))).not.toContain("bg-primary");
        expect(
            html(false, { status: "ready", items: [], unreadCount: 0 }),
        ).not.toContain("bg-primary");
    });

    it("keeps the trigger semantics and renders a dialog, not role=status", () => {
        const closed = html(false, ready(true));
        expect(closed).toContain('aria-expanded="false"');
        expect(closed).toContain('aria-controls="notification-popover"');
        expect(closed).not.toContain('id="notification-popover"');
        const open = html(true, ready(true));
        expect(open).toContain('aria-expanded="true"');
        expect(open).toContain('role="dialog"');
        expect(open).toContain('aria-label="Notifications"');
        expect(open).not.toContain('role="status"');
    });
});
