import { describe, expect, it } from "vitest";
import { aggregateExecutions } from "@/features/analytics/analytics-aggregate";
import {
    ANALYTICS_MAX_ROWS,
    STALE_RUNNING_THRESHOLD_MS,
    type AnalyticsExecutionRow,
    type AnalyticsParams,
} from "@/features/analytics/analytics-data";

const NOW = new Date("2026-12-16T12:00:00.000Z");
const AGENT_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const AGENT_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const params7: AnalyticsParams = { range: "7" };

function row(
    overrides: Partial<AnalyticsExecutionRow> = {},
): AnalyticsExecutionRow {
    return {
        agentId: AGENT_A,
        status: "succeeded",
        durationMs: 1_000,
        totalTokens: 100,
        createdAt: "2026-12-16T10:00:00.000Z",
        ...overrides,
    };
}

describe("empty data", () => {
    it("returns zeros, null rates and zero-filled days for a 7-day range", () => {
        const summary = aggregateExecutions([], params7, NOW);

        expect(summary.kpis.total).toBe(0);
        expect(summary.kpis.successRate).toBeNull();
        expect(summary.kpis.avgDurationMs).toBeNull();
        expect(summary.kpis.durationSampleCount).toBe(0);
        expect(summary.kpis.tokens).toEqual({
            totalTokens: null,
            reportedCount: 0,
            unreportedCount: 0,
            coverage: null,
        });
        expect(summary.agents).toEqual([]);
        expect(summary.truncated).toBe(false);
        expect(summary.sampleSize).toBe(0);
        expect(summary.coveredFrom).toBeNull();
        expect(summary.daily).toHaveLength(7);
        expect(summary.daily.every((day) => day.total === 0)).toBe(true);
    });

    it("has no daily buckets for all time", () => {
        expect(
            aggregateExecutions([], { range: "all" }, NOW).daily,
        ).toEqual([]);
    });
});

describe("status counts", () => {
    const rows = [
        row({ status: "succeeded" }),
        row({ status: "succeeded" }),
        row({ status: "failed" }),
        row({ status: "cancelled" }),
        row({ status: "pending", durationMs: null }),
        row({ status: "running", durationMs: null }),
        row({ status: "running", durationMs: null }),
    ];

    it("counts every status separately and reconciles to the total", () => {
        const { kpis, statusBreakdown } = aggregateExecutions(
            rows,
            params7,
            NOW,
        );

        expect(kpis).toMatchObject({
            total: 7,
            succeeded: 2,
            failed: 1,
            cancelled: 1,
            pending: 1,
            running: 2,
            inProgress: 3,
        });
        expect(statusBreakdown).toMatchObject({
            total: 7,
            succeeded: 2,
            failed: 1,
            cancelled: 1,
            pending: 1,
            running: 2,
            inProgress: 3,
        });
        const { succeeded, failed, cancelled, inProgress, total } =
            statusBreakdown;
        expect(succeeded + failed + cancelled + inProgress).toBe(total);
    });
});

describe("success rate", () => {
    it("uses succeeded / (succeeded + failed) only", () => {
        const rows = [
            row({ status: "succeeded" }),
            row({ status: "succeeded" }),
            row({ status: "succeeded" }),
            row({ status: "failed" }),
            // None of these may affect the rate.
            row({ status: "cancelled" }),
            row({ status: "cancelled" }),
            row({ status: "pending", durationMs: null }),
            row({ status: "running", durationMs: null }),
        ];
        const { kpis } = aggregateExecutions(rows, params7, NOW);

        expect(kpis.terminalOutcomes).toBe(4);
        expect(kpis.successRate).toBe(0.75);
    });

    it("is 0 (not null) when every outcome failed", () => {
        const { kpis } = aggregateExecutions(
            [row({ status: "failed" })],
            params7,
            NOW,
        );
        expect(kpis.successRate).toBe(0);
    });

    it("is null when the denominator is zero", () => {
        const rows = [
            row({ status: "cancelled" }),
            row({ status: "pending", durationMs: null }),
            row({ status: "running", durationMs: null }),
        ];
        const summary = aggregateExecutions(rows, params7, NOW);

        expect(summary.kpis.total).toBe(3);
        expect(summary.kpis.successRate).toBeNull();
        expect(summary.agents[0].successRate).toBeNull();
    });
});

describe("durations", () => {
    it("averages only succeeded/failed rows that have a duration", () => {
        const rows = [
            row({ status: "succeeded", durationMs: 1_000 }),
            row({ status: "failed", durationMs: 3_000 }),
            row({ status: "succeeded", durationMs: null }),
            row({ status: "running", durationMs: null }),
            // Cancelled and in-progress durations never count.
            row({ status: "cancelled", durationMs: 900_000 }),
            row({ status: "running", durationMs: 900_000 }),
        ];
        const { kpis } = aggregateExecutions(rows, params7, NOW);

        expect(kpis.avgDurationMs).toBe(2_000);
        expect(kpis.durationSampleCount).toBe(2);
    });

    it("does not treat null as zero, and is null when there are no samples", () => {
        const rows = [
            row({ status: "succeeded", durationMs: null }),
            row({ status: "failed", durationMs: null }),
        ];
        const { kpis } = aggregateExecutions(rows, params7, NOW);

        expect(kpis.avgDurationMs).toBeNull();
        expect(kpis.durationSampleCount).toBe(0);
    });

    it("keeps a genuine 0 ms duration as a sample", () => {
        const { kpis } = aggregateExecutions(
            [
                row({ durationMs: 0 }),
                row({ durationMs: 400 }),
            ],
            params7,
            NOW,
        );
        expect(kpis.avgDurationMs).toBe(200);
        expect(kpis.durationSampleCount).toBe(2);
    });

    it("ignores invalid durations", () => {
        const { kpis } = aggregateExecutions(
            [
                row({ durationMs: -5 }),
                row({ durationMs: Number.NaN }),
                row({ durationMs: 500 }),
            ],
            params7,
            NOW,
        );
        expect(kpis.avgDurationMs).toBe(500);
        expect(kpis.durationSampleCount).toBe(1);
    });
});

describe("token usage", () => {
    it("sums reported tokens and reports coverage without counting null as zero", () => {
        const rows = [
            row({ totalTokens: 100 }),
            row({ totalTokens: 300 }),
            row({ totalTokens: null }),
            row({ status: "failed", totalTokens: null }),
        ];
        const { tokens } = aggregateExecutions(rows, params7, NOW).kpis;

        expect(tokens.totalTokens).toBe(400);
        expect(tokens.reportedCount).toBe(2);
        expect(tokens.unreportedCount).toBe(2);
        expect(tokens.coverage).toBe(0.5);
    });

    it("has a null total (not 0) when no execution reported usage", () => {
        const rows = [row({ totalTokens: null }), row({ totalTokens: null })];
        const { tokens } = aggregateExecutions(rows, params7, NOW).kpis;

        expect(tokens.totalTokens).toBeNull();
        expect(tokens.coverage).toBe(0);
    });

    it("counts an explicit 0-token report as reported", () => {
        const { tokens } = aggregateExecutions(
            [row({ totalTokens: 0 })],
            params7,
            NOW,
        ).kpis;
        expect(tokens.totalTokens).toBe(0);
        expect(tokens.coverage).toBe(1);
    });
});

describe("potentially stale running executions", () => {
    const stale = new Date(
        NOW.getTime() - STALE_RUNNING_THRESHOLD_MS - 1_000,
    ).toISOString();
    const fresh = new Date(
        NOW.getTime() - STALE_RUNNING_THRESHOLD_MS + 1_000,
    ).toISOString();
    const exactly = new Date(
        NOW.getTime() - STALE_RUNNING_THRESHOLD_MS,
    ).toISOString();

    it("uses a 10 minute threshold", () => {
        expect(STALE_RUNNING_THRESHOLD_MS).toBe(600_000);
    });

    it("labels old running rows as potentially stale but keeps them in progress", () => {
        const rows = [
            row({ status: "running", createdAt: stale, durationMs: null }),
            row({ status: "running", createdAt: fresh, durationMs: null }),
            row({ status: "running", createdAt: exactly, durationMs: null }),
            // Only running rows can be stale.
            row({ status: "pending", createdAt: stale, durationMs: null }),
            row({ status: "succeeded", createdAt: stale }),
        ];
        const summary = aggregateExecutions(rows, params7, NOW);

        expect(summary.kpis.potentiallyStaleRunning).toBe(1);
        expect(summary.statusBreakdown.potentiallyStaleRunning).toBe(1);
        expect(summary.kpis.running).toBe(3);
        expect(summary.kpis.inProgress).toBe(4);
    });

    it("never counts stale rows as failed or in the success rate", () => {
        const rows = [
            row({ status: "running", createdAt: stale, durationMs: null }),
            row({ status: "succeeded" }),
        ];
        const { kpis } = aggregateExecutions(rows, params7, NOW);

        expect(kpis.failed).toBe(0);
        expect(kpis.terminalOutcomes).toBe(1);
        expect(kpis.successRate).toBe(1);
    });
});

describe("UTC day boundaries", () => {
    it("starts the 7-day window at midnight UTC six days ago", () => {
        const rows = [
            row({ createdAt: "2026-12-09T23:59:59.999Z" }), // excluded
            row({ createdAt: "2026-12-10T00:00:00.000Z" }), // included
        ];
        const summary = aggregateExecutions(rows, params7, NOW);

        expect(summary.windowStart).toBe("2026-12-10T00:00:00.000Z");
        expect(summary.kpis.total).toBe(1);
        expect(summary.daily[0].date).toBe("2026-12-10");
        expect(summary.daily[0].total).toBe(1);
    });

    it("treats now as an exclusive upper boundary", () => {
        const rows = [
            row({ createdAt: "2026-12-16T11:59:59.999Z" }), // included
            row({ createdAt: NOW.toISOString() }), // excluded
            row({ createdAt: "2026-12-16T12:00:00.001Z" }), // excluded
        ];
        const summary = aggregateExecutions(rows, params7, NOW);

        expect(summary.kpis.total).toBe(1);
        expect(summary.windowEnd).toBe(NOW.toISOString());
    });

    it("buckets by UTC day, not local time", () => {
        const rows = [
            row({ createdAt: "2026-12-14T23:59:59.999Z" }),
            row({ createdAt: "2026-12-15T00:00:00.000Z" }),
            row({ createdAt: "2026-12-15T23:30:00.000+01:00" }), // 22:30Z
        ];
        const byDate = Object.fromEntries(
            aggregateExecutions(rows, params7, NOW).daily.map((day) => [
                day.date,
                day.total,
            ]),
        );

        expect(byDate["2026-12-14"]).toBe(1);
        expect(byDate["2026-12-15"]).toBe(2);
    });

    it("includes today as the last of N calendar days", () => {
        const summary = aggregateExecutions([], { range: "30" }, NOW);
        expect(summary.daily).toHaveLength(30);
        expect(summary.daily[0].date).toBe("2026-11-17");
        expect(summary.daily[29].date).toBe("2026-12-16");
    });

    it("applies no lower bound for all time", () => {
        const summary = aggregateExecutions(
            [row({ createdAt: "2020-02-29T08:00:00.000Z" })],
            { range: "all" },
            NOW,
        );

        expect(summary.windowStart).toBeNull();
        expect(summary.kpis.total).toBe(1);
        expect(summary.coveredFrom).toBe("2020-02-29T08:00:00.000Z");
        expect(summary.daily[0].date).toBe("2020-02-29");
        expect(summary.daily.at(-1)?.date).toBe("2026-12-16");
    });

    it("ignores rows with an unparseable timestamp", () => {
        const summary = aggregateExecutions(
            [row({ createdAt: "not a date" }), row()],
            params7,
            NOW,
        );
        expect(summary.kpis.total).toBe(1);
    });
});

describe("daily buckets", () => {
    it("zero-fills days without executions and splits statuses per day", () => {
        const rows = [
            row({ createdAt: "2026-12-12T09:00:00Z", status: "succeeded" }),
            row({ createdAt: "2026-12-12T10:00:00Z", status: "failed" }),
            row({ createdAt: "2026-12-12T11:00:00Z", status: "cancelled" }),
            row({
                createdAt: "2026-12-16T09:00:00Z",
                status: "pending",
                durationMs: null,
            }),
        ];
        const { daily } = aggregateExecutions(rows, params7, NOW);

        expect(daily.map((day) => day.date)).toEqual([
            "2026-12-10",
            "2026-12-11",
            "2026-12-12",
            "2026-12-13",
            "2026-12-14",
            "2026-12-15",
            "2026-12-16",
        ]);
        expect(daily.map((day) => day.total)).toEqual([0, 0, 3, 0, 0, 0, 1]);
        expect(daily[2]).toMatchObject({
            succeeded: 1,
            failed: 1,
            cancelled: 1,
            pending: 0,
            running: 0,
        });
        expect(daily[6].pending).toBe(1);
        expect(daily.reduce((sum, day) => sum + day.total, 0)).toBe(4);
    });
});

describe("per-agent metrics", () => {
    const rows = [
        row({ agentId: AGENT_A, status: "succeeded", durationMs: 1_000 }),
        row({ agentId: AGENT_B, status: "succeeded", durationMs: 2_000 }),
        row({ agentId: AGENT_B, status: "failed", durationMs: 4_000 }),
        row({ agentId: AGENT_B, status: "succeeded", durationMs: null }),
        row({ agentId: AGENT_B, status: "cancelled", durationMs: null }),
    ];

    it("sorts by execution count descending", () => {
        const { agents } = aggregateExecutions(rows, params7, NOW);
        expect(agents.map((agent) => agent.agentId)).toEqual([
            AGENT_B,
            AGENT_A,
        ]);
        expect(agents.map((agent) => agent.total)).toEqual([4, 1]);
    });

    it("calculates per-agent success rate and duration with sample counts", () => {
        const [b, a] = aggregateExecutions(rows, params7, NOW).agents;

        expect(b).toMatchObject({
            succeeded: 2,
            failed: 1,
            cancelled: 1,
            terminalOutcomes: 3,
            durationSampleCount: 2,
            avgDurationMs: 3_000,
        });
        expect(b.successRate).toBeCloseTo(2 / 3);
        expect(a).toMatchObject({
            successRate: 1,
            avgDurationMs: 1_000,
            durationSampleCount: 1,
        });
    });

    it("breaks ties by agent ID for a stable order", () => {
        const { agents } = aggregateExecutions(
            [row({ agentId: AGENT_B }), row({ agentId: AGENT_A })],
            params7,
            NOW,
        );
        expect(agents.map((agent) => agent.agentId)).toEqual([
            AGENT_A,
            AGENT_B,
        ]);
    });

    it("sums per-agent totals to the overall total", () => {
        const summary = aggregateExecutions(rows, params7, NOW);
        expect(
            summary.agents.reduce((sum, agent) => sum + agent.total, 0),
        ).toBe(summary.kpis.total);
    });
});

describe("agent filtering", () => {
    const rows = [
        row({ agentId: AGENT_A, status: "succeeded" }),
        row({ agentId: AGENT_A, status: "failed" }),
        row({ agentId: AGENT_B, status: "succeeded" }),
    ];

    it("analyses only the requested agent", () => {
        const summary = aggregateExecutions(
            rows,
            { range: "7", agentId: AGENT_A },
            NOW,
        );

        expect(summary.kpis.total).toBe(2);
        expect(summary.kpis.successRate).toBe(0.5);
        expect(summary.agents).toHaveLength(1);
        expect(summary.agents[0].agentId).toBe(AGENT_A);
        expect(summary.daily.reduce((sum, day) => sum + day.total, 0)).toBe(2);
    });

    it("matches agent IDs case-insensitively", () => {
        const summary = aggregateExecutions(
            [row({ agentId: AGENT_A.toUpperCase() })],
            { range: "7", agentId: AGENT_A },
            NOW,
        );
        expect(summary.kpis.total).toBe(1);
    });

    it("returns an empty summary for an agent with no executions", () => {
        const summary = aggregateExecutions(
            rows,
            { range: "7", agentId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc" },
            NOW,
        );
        expect(summary.kpis.total).toBe(0);
        expect(summary.agents).toEqual([]);
        expect(summary.kpis.successRate).toBeNull();
    });
});

describe("truncation", () => {
    function manyRows(count: number) {
        return Array.from({ length: count }, (_, index) =>
            row({
                // Strictly increasing timestamps, all within today.
                createdAt: new Date(
                    Date.UTC(2026, 11, 16, 0, 0, 0) + index * 1_000,
                ).toISOString(),
            }),
        );
    }

    it("is not truncated at exactly the limit", () => {
        const summary = aggregateExecutions(
            manyRows(ANALYTICS_MAX_ROWS),
            params7,
            NOW,
        );
        expect(summary.truncated).toBe(false);
        expect(summary.sampleSize).toBe(ANALYTICS_MAX_ROWS);
    });

    it("keeps only the newest rows and reports truncation above the limit", () => {
        const summary = aggregateExecutions(
            manyRows(ANALYTICS_MAX_ROWS + 1),
            params7,
            NOW,
        );

        expect(summary.truncated).toBe(true);
        expect(summary.rowLimit).toBe(ANALYTICS_MAX_ROWS);
        expect(summary.sampleSize).toBe(ANALYTICS_MAX_ROWS);
        expect(summary.kpis.total).toBe(ANALYTICS_MAX_ROWS);
        // The single oldest row (index 0) was dropped.
        expect(summary.coveredFrom).toBe("2026-12-16T00:00:01.000Z");
    });
});

describe("purity", () => {
    it("does not mutate its input or depend on the real clock", () => {
        const rows = [
            row({ createdAt: "2026-12-15T10:00:00Z" }),
            row({ createdAt: "2026-12-12T10:00:00Z" }),
        ];
        const snapshot = JSON.stringify(rows);

        const first = aggregateExecutions(rows, params7, NOW);
        const second = aggregateExecutions(rows, params7, NOW);

        expect(JSON.stringify(rows)).toBe(snapshot);
        expect(second).toEqual(first);
    });
});
