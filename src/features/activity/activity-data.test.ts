import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
    DELETED_AGENT_LABEL,
    getActivityAgentLabel,
    isTerminalActivityType,
    isUnreadCompletion,
    mapAgentActivityRow,
    mapExecutionActivity,
    mapNotificationsSeenAt,
    sortActivityEvents,
    type ActivityEventRow,
    type ExecutionActivityInput,
} from "@/features/activity/activity-data";

const USER = "11111111-1111-4111-8111-111111111111";
const AGENT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

const agentRow = (overrides: Partial<ActivityEventRow> = {}): ActivityEventRow => ({
    id: "e1",
    user_id: USER,
    event_type: "agent.created",
    agent_id: AGENT,
    agent_name: "Researcher",
    created_at: "2026-12-20T10:00:00.000Z",
    ...overrides,
});

const execution = (
    overrides: Partial<ExecutionActivityInput> = {},
): ExecutionActivityInput => ({
    id: "x1",
    userId: USER,
    agentId: AGENT,
    agentName: "Researcher",
    status: "succeeded",
    createdAt: "2026-12-20T10:00:00.000Z",
    startedAt: "2026-12-20T10:00:01.000Z",
    completedAt: "2026-12-20T10:00:05.000Z",
    ...overrides,
});

describe("agent activity rows", () => {
    it("maps created and updated events", () => {
        expect(mapAgentActivityRow(agentRow())).toEqual({
            id: "activity:e1",
            type: "agent.created",
            occurredAt: "2026-12-20T10:00:00.000Z",
            userId: USER,
            agentId: AGENT,
            agentName: "Researcher",
            executionId: null,
        });
        expect(
            mapAgentActivityRow(agentRow({ event_type: "agent.updated" }))?.type,
        ).toBe("agent.updated");
    });

    it("rejects unsupported event types and bad timestamps", () => {
        expect(
            mapAgentActivityRow(agentRow({ event_type: "agent.deleted" })),
        ).toBeNull();
        expect(
            mapAgentActivityRow(agentRow({ event_type: "execution.failed" })),
        ).toBeNull();
        expect(
            mapAgentActivityRow(agentRow({ created_at: "not a date" })),
        ).toBeNull();
    });

    it("keeps the name snapshot readable when the agent is gone", () => {
        const event = mapAgentActivityRow(agentRow({ agent_name: "  " }));
        expect(event?.agentName).toBeNull();
        expect(getActivityAgentLabel(event!)).toBe(DELETED_AGENT_LABEL);
    });
});

describe("execution activity", () => {
    it("maps a running execution to one started event", () => {
        const events = mapExecutionActivity(
            execution({ status: "running", completedAt: null }),
        );
        expect(events).toEqual([
            {
                id: "execution:x1:execution.started",
                type: "execution.started",
                occurredAt: "2026-12-20T10:00:01.000Z",
                userId: USER,
                agentId: AGENT,
                agentName: "Researcher",
                executionId: "x1",
            },
        ]);
    });

    it("maps a succeeded execution to started and succeeded events", () => {
        const events = mapExecutionActivity(execution());
        expect(
            events.map(({ id, type, occurredAt }) => ({ id, type, occurredAt })),
        ).toEqual([
            {
                id: "execution:x1:execution.started",
                type: "execution.started",
                occurredAt: "2026-12-20T10:00:01.000Z",
            },
            {
                id: "execution:x1:execution.succeeded",
                type: "execution.succeeded",
                occurredAt: "2026-12-20T10:00:05.000Z",
            },
        ]);
    });

    it("maps a failed execution to started and failed events", () => {
        const events = mapExecutionActivity(execution({ status: "failed" }));
        expect(events.map((e) => [e.id, e.type, e.occurredAt])).toEqual([
            [
                "execution:x1:execution.started",
                "execution.started",
                "2026-12-20T10:00:01.000Z",
            ],
            [
                "execution:x1:execution.failed",
                "execution.failed",
                "2026-12-20T10:00:05.000Z",
            ],
        ]);
    });

    it("produces the same IDs on every call", () => {
        const first = mapExecutionActivity(execution()).map((e) => e.id);
        const second = mapExecutionActivity(execution()).map((e) => e.id);
        expect(first).toEqual(second);
        expect(new Set(first).size).toBe(2);
    });

    it("flags terminal events without needing the execution status", () => {
        const [started, terminal] = mapExecutionActivity(execution());
        expect(isTerminalActivityType(started.type)).toBe(false);
        expect(isTerminalActivityType(terminal.type)).toBe(true);
        expect(isTerminalActivityType("agent.created")).toBe(false);
    });

    it("falls back through timestamps when optional fields are missing", () => {
        const noCompleted = mapExecutionActivity(
            execution({ completedAt: null }),
        );
        expect(noCompleted.map((e) => e.occurredAt)).toEqual([
            "2026-12-20T10:00:01.000Z",
            "2026-12-20T10:00:01.000Z",
        ]);

        const onlyCreated = mapExecutionActivity(
            execution({ completedAt: "garbage", startedAt: null }),
        );
        expect(onlyCreated.map((e) => e.occurredAt)).toEqual([
            "2026-12-20T10:00:00.000Z",
            "2026-12-20T10:00:00.000Z",
        ]);

        expect(
            mapExecutionActivity(
                execution({
                    completedAt: null,
                    startedAt: null,
                    createdAt: "bad",
                }),
            ),
        ).toEqual([]);
    });

    it("handles missing agent metadata", () => {
        const events = mapExecutionActivity(
            execution({ agentId: null, agentName: null }),
        );
        expect(events).toHaveLength(2);
        for (const event of events) {
            expect(event.agentId).toBeNull();
            expect(getActivityAgentLabel(event)).toBe(DELETED_AGENT_LABEL);
        }
    });

    it("ignores pending, cancelled and unknown statuses", () => {
        for (const status of ["pending", "cancelled", "weird"]) {
            expect(mapExecutionActivity(execution({ status }))).toEqual([]);
        }
    });

    it("carries no execution content", () => {
        const events = mapExecutionActivity({
            ...execution({ status: "failed" }),
            // Extra fields must never leak into an event.
            ...({ input: "secret", output: "secret", errorMessage: "secret" } as object),
        });
        expect(JSON.stringify(events)).not.toContain("secret");
        for (const event of events) {
            expect(Object.keys(event).sort()).toEqual(
                [
                    "agentId",
                    "agentName",
                    "executionId",
                    "id",
                    "occurredAt",
                    "type",
                    "userId",
                ].sort(),
            );
        }
    });
});

describe("sortActivityEvents", () => {
    it("orders newest first with a deterministic tie-break, without mutating", () => {
        const a = mapAgentActivityRow(agentRow({ id: "a", created_at: "2026-12-20T10:00:00Z" }))!;
        const b = mapAgentActivityRow(agentRow({ id: "b", created_at: "2026-12-21T10:00:00Z" }))!;
        const c = mapAgentActivityRow(agentRow({ id: "c", created_at: "2026-12-20T10:00:00Z" }))!;
        const input = [a, b, c];
        expect(sortActivityEvents(input).map((e) => e.id)).toEqual([
            "activity:b",
            "activity:c",
            "activity:a",
        ]);
        expect(input.map((e) => e.id)).toEqual(["activity:a", "activity:b", "activity:c"]);
    });

    it("interleaves agent and execution events by time", () => {
        const events = sortActivityEvents([
            mapAgentActivityRow(agentRow({ created_at: "2026-12-20T09:00:00Z" }))!,
            ...mapExecutionActivity(execution()),
        ]);
        expect(events.map((e) => e.type)).toEqual([
            "execution.succeeded",
            "execution.started",
            "agent.created",
        ]);
    });

    it("puts the terminal event first when both share a timestamp", () => {
        for (const status of ["succeeded", "failed"]) {
            const events = mapExecutionActivity(
                execution({ status, completedAt: null }),
            );
            for (const input of [events, [...events].reverse()]) {
                expect(sortActivityEvents(input).map((e) => e.type)).toEqual([
                    `execution.${status}`,
                    "execution.started",
                ]);
            }
        }
    });
});

describe("notification read state", () => {
    it("normalises notifications_seen_at", () => {
        expect(mapNotificationsSeenAt("2026-12-20T10:00:00+00:00")).toBe(
            "2026-12-20T10:00:00+00:00",
        );
        expect(mapNotificationsSeenAt(null)).toBeNull();
        expect(mapNotificationsSeenAt(undefined)).toBeNull();
        expect(mapNotificationsSeenAt("nope")).toBeNull();
        expect(mapNotificationsSeenAt(123)).toBeNull();
    });

    it("treats only strictly later completions as unread", () => {
        const seen = "2026-12-20T10:00:00.000Z";
        expect(isUnreadCompletion("2026-12-20T10:00:01.000Z", seen)).toBe(true);
        expect(isUnreadCompletion(seen, seen)).toBe(false);
        expect(isUnreadCompletion("2026-12-20T09:59:59.000Z", seen)).toBe(false);
        expect(isUnreadCompletion("2026-12-20T10:00:01.000Z", null)).toBe(true);
        expect(isUnreadCompletion(null, seen)).toBe(false);
        expect(isUnreadCompletion(null, null)).toBe(false);
    });
});

function stripSqlComments(text: string) {
    return text.replace(/--.*$/gm, "");
}

describe("activity migration", () => {
    const sql = stripSqlComments(readFileSync(
        path.resolve(
            import.meta.dirname,
            "../../../supabase/migrations/20261229000000_activity_events.sql",
        ),
        "utf8",
    ));

    it("is owner-readable, RLS-protected and not client-writable", () => {
        expect(sql).toContain(
            "alter table public.activity_events enable row level security",
        );
        expect(sql).toContain("grant select on public.activity_events to authenticated");
        expect(sql).toMatch(/for select to authenticated[\s\S]*auth\.uid\(\)\) = user_id/);
        expect(sql).not.toMatch(/grant[^;]*(insert|update|delete)[^;]*activity_events/i);
        expect(sql).not.toMatch(/for (insert|update|delete)/);
        expect(sql).not.toMatch(/service_role/i);
    });

    it("records events from a hardened security definer trigger", () => {
        const fn = sql.slice(
            sql.indexOf("create function public.record_agent_activity"),
            sql.indexOf("create trigger agents_record_activity"),
        );
        expect(fn).toMatch(/security definer/);
        expect(fn).toMatch(/set search_path = ''/);
        expect(fn).toContain("new.user_id");
        expect(fn).toContain("new.name");
        expect(fn).toMatch(/revoke all on function public\.record_agent_activity\(\)\s+from public, anon, authenticated/);
        // Every table reference is schema-qualified.
        expect(fn).not.toMatch(/\b(into|update)\s+(?!public\.|pg_catalog\.)\w+/i);
        expect(sql).toMatch(/after insert or update on public\.agents/);
    });

    it("keeps history when an agent is deleted", () => {
        expect(sql).not.toMatch(/references public\.agents/);
    });

    it("adds the nullable read-state column", () => {
        expect(sql).toMatch(/add column notifications_seen_at timestamptz;/);
    });
});
