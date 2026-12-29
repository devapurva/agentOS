import { describe, expect, it } from "vitest";
import {
    DEFAULT_ANALYTICS_RANGE,
    buildAnalyticsHref,
    generateUtcDayBuckets,
    getAnalyticsWindow,
    parseAnalyticsParams,
} from "@/features/analytics/analytics-data";

const AGENT = "3f2a9c1e-7b4d-4e8a-9c21-5d6e7f809abc";

describe("parseAnalyticsParams", () => {
    it("defaults to the last 7 days with no agent", () => {
        expect(parseAnalyticsParams({})).toEqual({ range: "7" });
        expect(DEFAULT_ANALYTICS_RANGE).toBe("7");
    });

    it.each(["7", "30", "90", "all"] as const)("accepts range %s", (range) => {
        expect(parseAnalyticsParams({ range })).toEqual({ range });
    });

    it.each(["14", "0", "-7", "ALL", "7d", "", "30 ", "1e1", "__proto__"])(
        "falls back to the default for invalid range %j",
        (range) => {
            const parsed = parseAnalyticsParams({ range });
            // Whitespace is trimmed, so "30 " is valid; everything else is not.
            expect(parsed.range).toBe(range === "30 " ? "30" : "7");
        },
    );

    it("uses the first value of a repeated parameter", () => {
        expect(parseAnalyticsParams({ range: ["90", "7"] }).range).toBe("90");
    });

    it("accepts a UUID agent and lower-cases it", () => {
        expect(
            parseAnalyticsParams({ range: "30", agent: AGENT.toUpperCase() }),
        ).toEqual({ range: "30", agentId: AGENT });
    });

    it.each([
        "not-a-uuid",
        "",
        "3f2a9c1e-7b4d-4e8a-9c21-5d6e7f809ab",
        `${AGENT}; drop table executions`,
        "1,2",
    ])("ignores invalid agent %j", (agent) => {
        expect(parseAnalyticsParams({ agent })).toEqual({ range: "7" });
    });
});

describe("getAnalyticsWindow", () => {
    const now = new Date("2026-12-16T15:30:45.123Z");

    it("starts 7 UTC days back at midnight, including today", () => {
        const window = getAnalyticsWindow("7", now);
        expect(window.start?.toISOString()).toBe("2026-12-10T00:00:00.000Z");
        expect(window.end).toBe(now);
    });

    it("supports 30 and 90 days", () => {
        expect(getAnalyticsWindow("30", now).start?.toISOString()).toBe(
            "2026-11-17T00:00:00.000Z",
        );
        expect(getAnalyticsWindow("90", now).start?.toISOString()).toBe(
            "2026-09-18T00:00:00.000Z",
        );
    });

    it("has no lower bound for all time", () => {
        expect(getAnalyticsWindow("all", now).start).toBeNull();
    });

    it("uses the UTC day even when now is just after UTC midnight", () => {
        const window = getAnalyticsWindow(
            "7",
            new Date("2026-12-16T00:00:00.000Z"),
        );
        expect(window.start?.toISOString()).toBe("2026-12-10T00:00:00.000Z");
    });

    it("handles month and year boundaries", () => {
        const window = getAnalyticsWindow(
            "7",
            new Date("2027-01-03T10:00:00.000Z"),
        );
        expect(window.start?.toISOString()).toBe("2026-12-28T00:00:00.000Z");
    });
});

describe("generateUtcDayBuckets", () => {
    it("is inclusive, ascending and zero-filled", () => {
        const buckets = generateUtcDayBuckets(
            new Date("2026-12-30T18:00:00Z"),
            new Date("2027-01-02T01:00:00Z"),
        );
        expect(buckets.map((bucket) => bucket.date)).toEqual([
            "2026-12-30",
            "2026-12-31",
            "2027-01-01",
            "2027-01-02",
        ]);
        expect(buckets.every((bucket) => bucket.total === 0)).toBe(true);
    });

    it("returns one bucket for a single day and none for a reversed range", () => {
        const day = new Date("2026-12-16T12:00:00Z");
        expect(generateUtcDayBuckets(day, day)).toHaveLength(1);
        expect(
            generateUtcDayBuckets(day, new Date("2026-12-15T00:00:00Z")),
        ).toHaveLength(0);
    });
});

describe("buildAnalyticsHref", () => {
    it("omits defaults", () => {
        expect(buildAnalyticsHref({ range: "7" })).toBe("/analytics");
    });

    it("includes a non-default range and a valid agent", () => {
        expect(buildAnalyticsHref({ range: "90" })).toBe(
            "/analytics?range=90",
        );
        expect(buildAnalyticsHref({ range: "7", agentId: AGENT })).toBe(
            `/analytics?agent=${AGENT}`,
        );
        expect(buildAnalyticsHref({ range: "all", agentId: AGENT })).toBe(
            `/analytics?range=all&agent=${AGENT}`,
        );
    });

    it("drops an invalid agent instead of putting it in the URL", () => {
        expect(buildAnalyticsHref({ range: "30", agentId: "nope" })).toBe(
            "/analytics?range=30",
        );
    });

    it("round-trips through parseAnalyticsParams", () => {
        for (const range of ["7", "30", "90", "all"] as const) {
            for (const agentId of [undefined, AGENT]) {
                const href = buildAnalyticsHref({ range, agentId });
                const query = new URLSearchParams(href.split("?")[1] ?? "");
                expect(
                    parseAnalyticsParams({
                        range: query.get("range") ?? undefined,
                        agent: query.get("agent") ?? undefined,
                    }),
                ).toEqual(agentId ? { range, agentId } : { range });
            }
        }
    });
});
