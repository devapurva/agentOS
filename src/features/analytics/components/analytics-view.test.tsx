import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const push = vi.fn();
const refresh = vi.fn();
vi.mock("next/navigation", () => ({
    useRouter: () => ({ push, refresh, replace: vi.fn() }),
}));

type TestAgent = { id: string; name: string };
let contextAgents: TestAgent[] = [];
vi.mock("@/features/agents/agents-context", () => ({
    useAgents: () => ({ agents: contextAgents }),
}));

import { aggregateExecutions } from "@/features/analytics/analytics-aggregate";
import {
    ANALYTICS_MAX_ROWS,
    STALE_RUNNING_THRESHOLD_MS,
    parseAnalyticsParams,
    type AnalyticsExecutionRow,
    type AnalyticsParams,
} from "@/features/analytics/analytics-data";
import type { AnalyticsResult } from "@/features/analytics/analytics-repository";
import { getAgentFilterHref } from "@/features/analytics/components/analytics-filters";
import {
    AnalyticsEmptyState,
    AnalyticsErrorState,
} from "@/features/analytics/components/analytics-states";
import { AnalyticsView } from "@/features/analytics/components/analytics-view";

const NOW = new Date("2026-12-16T12:00:00.000Z");
const AGENT_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const AGENT_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

function row(
    overrides: Partial<AnalyticsExecutionRow> = {},
): AnalyticsExecutionRow {
    return {
        agentId: AGENT_A,
        status: "succeeded",
        durationMs: 2_500,
        totalTokens: 1_200,
        createdAt: "2026-12-15T10:00:00.000Z",
        ...overrides,
    };
}

function build(
    rows: AnalyticsExecutionRow[],
    params: AnalyticsParams = { range: "7" },
    agentDetails: AnalyticsResult["agentDetails"] = {
        [AGENT_A]: { name: "Support Concierge", iconId: "headphones" },
        [AGENT_B]: { name: "Research Analyst", iconId: "search" },
    },
): AnalyticsResult {
    return { summary: aggregateExecutions(rows, params, NOW), agentDetails };
}

function html(result: AnalyticsResult, params: AnalyticsParams = { range: "7" }) {
    return renderToStaticMarkup(
        <AnalyticsView result={result} params={params} />,
    );
}

beforeEach(() => {
    contextAgents = [];
    push.mockClear();
});

describe("populated dashboard", () => {
    const rows = [
        row({ status: "succeeded", durationMs: 1_000 }),
        row({ status: "succeeded", durationMs: 3_000 }),
        row({ status: "failed", durationMs: 2_000, totalTokens: null }),
        row({ status: "cancelled", durationMs: null, totalTokens: null }),
        row({ status: "running", durationMs: null, totalTokens: null }),
        row({
            agentId: AGENT_B,
            status: "succeeded",
            durationMs: 4_000,
            totalTokens: 800,
            createdAt: "2026-12-12T09:00:00.000Z",
        }),
    ];

    it("renders every section from the aggregated summary", () => {
        const markup = html(build(rows));

        for (const text of [
            "Analytics",
            "Total executions",
            "Successful",
            "Failed",
            "Success rate",
            "Average duration",
            "Reported tokens",
            "Execution trend",
            "Status breakdown",
            "Token usage",
            "Agent performance",
            "Completed outcomes",
            "In progress",
            "Cancelled",
        ]) {
            expect(markup).toContain(text);
        }
        // 3 succeeded of 4 completed runs; mean of 4 durations = 2.5 s.
        expect(markup).toContain("75%");
        expect(markup).toContain("2.5s");
        expect(markup).toContain("3,200 tokens");
        expect(markup).toContain("Support Concierge");
        expect(markup).toContain("Research Analyst");
        expect(markup).toContain("Dates and day boundaries are in UTC");
    });

    it("never shows previous-period comparisons", () => {
        const markup = html(build(rows));
        expect(markup).not.toMatch(/previous period|vs\./i);
    });

    it("lists agents by execution count", () => {
        const markup = html(build(rows));
        expect(markup.indexOf("Support Concierge")).toBeLessThan(
            markup.indexOf("Research Analyst"),
        );
    });

    it("renders the trend chart with zero-valued days and accessible labels", () => {
        const markup = html(build(rows));
        // 7 days, only two of which have executions.
        expect(markup.match(/aria-label="[A-Z][a-z]{2} \d+, 2026: /g)).toHaveLength(7);
        expect(markup).toContain("Dec 11, 2026: no executions");
        expect(markup).toContain("Dec 15, 2026: 5 executions");
        expect(markup).toContain("Daily executions by status");
    });

    it("opens chart tooltips on focus so a tap shows them on touch screens", () => {
        const markup = html(build(rows));
        expect(markup).toContain("group-focus:block");
        expect(markup).toContain('tabindex="0"');
    });

    it("groups all-time ranges and still renders", () => {
        const markup = html(
            build(
                [row({ createdAt: "2024-03-02T10:00:00.000Z" }), row()],
                { range: "all" },
            ),
            { range: "all" },
        );
        expect(markup).toContain("Monthly executions by status");
        expect(markup).toContain("Mar 2024");
        expect(markup).toContain("since Mar 2, 2024");
    });
});

describe("empty analytics", () => {
    it("shows the first-run empty state and no metric cards", () => {
        const markup = html(build([], { range: "all" }), { range: "all" });

        expect(markup).toContain("No analytics yet");
        expect(markup).toContain('href="/agents"');
        expect(markup).not.toContain("Total executions");
        expect(markup).not.toContain("Execution trend");
    });

    it("explains an empty filtered view and links to all time", () => {
        const markup = html(build([], { range: "30" }), { range: "30" });

        expect(markup).toContain("No executions in this view");
        expect(markup).toContain('href="/analytics?range=all"');
    });

    it("still renders the filters when empty", () => {
        const markup = html(build([]));
        expect(markup).toContain("Filter analytics by agent");
        expect(markup).toContain("All time");
    });

    it("renders the empty state component directly", () => {
        expect(
            renderToStaticMarkup(
                <AnalyticsEmptyState params={{ range: "all" }} />,
            ),
        ).toContain("No analytics yet");
    });
});

describe("null durations and token usage", () => {
    const rows = [
        row({ durationMs: null, totalTokens: null }),
        row({ status: "failed", durationMs: null, totalTokens: null }),
    ];

    it("shows explicit unavailable states instead of zeros", () => {
        const markup = html(build(rows));

        expect(markup).toContain("Not recorded");
        expect(markup).toContain("No completed run has a recorded duration");
        expect(markup).toContain("Not reported");
        expect(markup).toContain("No execution reported token usage");
        expect(markup).toContain(
            "No execution in this period reported token usage",
        );
        expect(markup).not.toContain("0 tokens");
        expect(markup).not.toContain("0.0s");
    });

    it("shows a dash success rate when nothing has completed", () => {
        const markup = html(
            build([row({ status: "running", durationMs: null })]),
        );
        expect(markup).toContain("No completed runs");
        expect(markup).toContain("Needs at least one succeeded or failed run");
    });

    it("shows token coverage when usage is only partly reported", () => {
        const markup = html(
            build([row({ totalTokens: 500 }), row({ totalTokens: null })]),
        );
        expect(markup).toContain("500 tokens");
        expect(markup).toContain("1 of 2 executions reported usage");
        expect(markup).toContain("(50%)");
        expect(markup).toContain("not counted as zero tokens");
    });
});

describe("missing agent metadata", () => {
    it("keeps the metrics and uses a fallback label", () => {
        const markup = html(
            build([row(), row({ status: "failed" })], { range: "7" }, {}),
        );

        expect(markup).toContain("Unknown agent");
        expect(markup).toContain("Total executions");
        expect(markup).toContain("50%");
    });
});

describe("notices", () => {
    it("shows the truncation notice with the covered period", () => {
        const rows = Array.from({ length: ANALYTICS_MAX_ROWS + 1 }, (_, i) =>
            row({
                createdAt: new Date(
                    Date.UTC(2026, 11, 16, 0, 0, 0) + i * 1_000,
                ).toISOString(),
            }),
        );
        const markup = html(build(rows));

        expect(markup).toContain(
            "Results limited to the most recent 10,000 executions",
        );
        expect(markup).toContain("Only executions since Dec 16, 2026");
        expect(markup).toContain("totals, rates and averages are partial");
    });

    it("does not show the truncation notice at exactly the limit", () => {
        const rows = Array.from({ length: ANALYTICS_MAX_ROWS }, (_, i) =>
            row({
                createdAt: new Date(
                    Date.UTC(2026, 11, 16, 0, 0, 0) + i * 1_000,
                ).toISOString(),
            }),
        );
        expect(html(build(rows))).not.toContain("Results limited");
    });

    it("explains stale running executions without calling them failed", () => {
        const stale = new Date(
            NOW.getTime() - STALE_RUNNING_THRESHOLD_MS - 60_000,
        ).toISOString();
        const markup = html(
            build([
                row({ status: "running", createdAt: stale, durationMs: null }),
                row({ status: "succeeded" }),
            ]),
        );

        expect(markup).toContain("1 running execution may be stale");
        expect(markup).toContain("more than 10 minutes");
        expect(markup).toContain("still counted as in progress, not failed");
        expect(markup).toContain('href="/executions?status=running"');
    });

    it("shows no notices for healthy data", () => {
        const markup = html(build([row()]));
        expect(markup).not.toContain("may be stale");
        expect(markup).not.toContain("Results limited");
    });
});

describe("date-range controls", () => {
    it("links every range and marks the selected one", () => {
        const markup = html(build([row()], { range: "30" }), { range: "30" });

        expect(markup).toContain('href="/analytics"');
        expect(markup).toContain('href="/analytics?range=30"');
        expect(markup).toContain('href="/analytics?range=90"');
        expect(markup).toContain('href="/analytics?range=all"');
        expect(markup).toMatch(
            /aria-current="page"[^>]*>30 days<|href="\/analytics\?range=30"[^>]*aria-current="page"/,
        );
        expect(markup.match(/aria-current="page"/g)).toHaveLength(1);
    });

    it("preserves a valid agent filter when the range changes", () => {
        const params: AnalyticsParams = { range: "7", agentId: AGENT_A };
        const markup = html(build([row()], params), params);

        expect(markup).toContain(`href="/analytics?range=30&amp;agent=${AGENT_A}"`);
        expect(markup).toContain(`href="/analytics?agent=${AGENT_A}"`);
    });

    it("falls back to 7 days for an invalid range in the URL", () => {
        const params = parseAnalyticsParams({ range: "banana" });
        const markup = html(build([row()], params), params);

        expect(params.range).toBe("7");
        expect(markup).toMatch(/aria-current="page"[^>]*>7 days</);
    });
});

describe("agent filter", () => {
    it("lists the user's agents and selects the filtered one", () => {
        contextAgents = [
            { id: AGENT_B, name: "Research Analyst" },
            { id: AGENT_A, name: "Support Concierge" },
        ];
        const params: AnalyticsParams = { range: "7", agentId: AGENT_B };
        const markup = html(build([row({ agentId: AGENT_B })], params), params);

        expect(markup).toContain('<option value="">All agents</option>');
        expect(markup).toContain(
            `<option value="${AGENT_B}" selected="">Research Analyst</option>`,
        );
        // Alphabetical.
        expect(
            markup.indexOf(`value="${AGENT_B}"`),
        ).toBeLessThan(markup.indexOf(`value="${AGENT_A}"`));
    });

    it("keeps the selected agent visible before the agent list loads", () => {
        contextAgents = [];
        const params: AnalyticsParams = { range: "7", agentId: AGENT_A };
        const markup = html(build([row()], params), params);

        expect(markup).toContain(
            `<option value="${AGENT_A}" selected="">Support Concierge</option>`,
        );
    });

    it("makes the filtered context clear and offers a way to clear it", () => {
        const params: AnalyticsParams = { range: "30", agentId: AGENT_A };
        const markup = html(build([row()], params), params);

        expect(markup).toContain("Showing only");
        expect(markup).toContain("Support Concierge");
        expect(markup).toContain("Show all agents");
        expect(markup).toContain('href="/analytics?range=30"');
        expect(markup).toContain("Metrics for the selected agent");
    });

    it("names a filtered agent from the agent list even with no executions in range", () => {
        contextAgents = [{ id: AGENT_B, name: "Research Analyst" }];
        const params: AnalyticsParams = { range: "30", agentId: AGENT_B };
        // No executions, so the server returns no metadata for the agent.
        const markup = html(build([], params, {}), params);

        expect(markup).toContain("No executions in this view");
        expect(markup).toContain("Showing only");
        expect(markup).toContain("Research Analyst");
        expect(markup).not.toContain("Unknown agent");
    });

    it("links agent names to a single-agent view only when unfiltered", () => {
        const unfiltered = html(build([row()]));
        expect(unfiltered).toContain(`href="/analytics?agent=${AGENT_A}"`);

        const params: AnalyticsParams = { range: "7", agentId: AGENT_A };
        const filtered = html(build([row()], params), params);
        expect(filtered).not.toContain(
            `title="Show analytics for Support Concierge only"`,
        );
    });

    it("builds URLs that keep the range and re-validate the agent", () => {
        expect(getAgentFilterHref({ range: "30" }, AGENT_A)).toBe(
            `/analytics?range=30&agent=${AGENT_A}`,
        );
        expect(
            getAgentFilterHref({ range: "all", agentId: AGENT_A }, ""),
        ).toBe("/analytics?range=all");
        expect(getAgentFilterHref({ range: "90" }, "not-a-uuid")).toBe(
            "/analytics?range=90",
        );
        expect(getAgentFilterHref({ range: "7" }, AGENT_B.toUpperCase())).toBe(
            `/analytics?agent=${AGENT_B}`,
        );
    });
});

describe("error state", () => {
    it("is announced as an alert with a retry action and no data", () => {
        const markup = renderToStaticMarkup(
            <AnalyticsErrorState message="Please try again." />,
        );
        expect(markup).toContain('role="alert"');
        expect(markup).toContain("Your analytics could not be loaded.");
        expect(markup).toContain("Try again");
        expect(markup).not.toContain("0%");
    });
});
