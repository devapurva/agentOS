import { describe, expect, it } from "vitest";
import {
    generateUtcDayBuckets,
    type DailyBucket,
} from "@/features/analytics/analytics-data";
import {
    analyticsStatusColors,
    analyticsStatusOrder,
    buildTrendPoints,
    chooseTrendGranularity,
    formatRate,
    formatShare,
} from "@/features/analytics/analytics-format";

function days(start: string, count: number): DailyBucket[] {
    const first = new Date(`${start}T00:00:00Z`);
    const last = new Date(first.getTime() + (count - 1) * 86_400_000);
    return generateUtcDayBuckets(first, last);
}

describe("formatRate / formatShare", () => {
    it("formats fractions and shows an em dash for no data", () => {
        expect(formatRate(0.75)).toBe("75%");
        expect(formatRate(2 / 3)).toBe("66.7%");
        expect(formatRate(0)).toBe("0%");
        expect(formatRate(1)).toBe("100%");
        expect(formatRate(null)).toBe("—");
        expect(formatShare(1, 4)).toBe("25%");
        expect(formatShare(0, 0)).toBe("0%");
    });
});

describe("chooseTrendGranularity", () => {
    it("is daily up to 92 days, then weekly, then monthly", () => {
        expect(chooseTrendGranularity(7)).toBe("day");
        expect(chooseTrendGranularity(90)).toBe("day");
        expect(chooseTrendGranularity(93)).toBe("week");
        expect(chooseTrendGranularity(770)).toBe("week");
        expect(chooseTrendGranularity(771)).toBe("month");
    });
});

describe("buildTrendPoints", () => {
    it("keeps one point per day, including zero days", () => {
        const daily = days("2026-12-10", 7);
        daily[2] = { ...daily[2], succeeded: 2, failed: 1, total: 3 };
        const points = buildTrendPoints(daily);

        expect(points).toHaveLength(7);
        expect(points.map((p) => p.total)).toEqual([0, 0, 3, 0, 0, 0, 0]);
        expect(points[2]).toMatchObject({
            succeeded: 2,
            failed: 1,
            title: "Dec 12, 2026",
            label: "Dec 12",
        });
    });

    it("groups weeks from Monday and preserves every count", () => {
        // 2026-12-14 is a Monday.
        const daily = days("2026-12-10", 28);
        daily[0] = { ...daily[0], succeeded: 1, total: 1 };
        daily[5] = { ...daily[5], failed: 2, total: 2 };
        daily[27] = { ...daily[27], cancelled: 4, total: 4 };
        const points = buildTrendPoints(daily, "week");

        expect(points[0].start).toBe("2026-12-10");
        expect(points[1].start).toBe("2026-12-14");
        expect(points[0].end).toBe("2026-12-13");
        expect(points.reduce((sum, p) => sum + p.total, 0)).toBe(7);
        expect(points.reduce((sum, p) => sum + p.failed, 0)).toBe(2);
        expect(points.reduce((sum, p) => sum + p.cancelled, 0)).toBe(4);
    });

    it("groups by calendar month and keeps zero months", () => {
        const daily = days("2026-10-20", 60);
        daily[0] = { ...daily[0], running: 1, total: 1 };
        const points = buildTrendPoints(daily, "month");

        expect(points.map((p) => p.label)).toEqual([
            "Oct 2026",
            "Nov 2026",
            "Dec 2026",
        ]);
        expect(points.map((p) => p.total)).toEqual([1, 0, 0]);
    });

    it("returns nothing for no data", () => {
        expect(buildTrendPoints([])).toEqual([]);
    });
});

describe("analyticsStatusColors", () => {
    it("gives every status its own colour class", () => {
        const classes = Object.values(analyticsStatusColors);
        expect(new Set(classes).size).toBe(classes.length);
        expect(analyticsStatusOrder).toHaveLength(classes.length);
    });
});
