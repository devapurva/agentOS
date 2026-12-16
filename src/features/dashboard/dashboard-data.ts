import {
    Activity,
    Bot,
    Check,
    Workflow,
    type LucideIcon,
} from "lucide-react";

export type TimeRange = 7 | 30 | 90;

export type ExecutionStatus = "Completed" | "Running" | "Failed";

export type DashboardMetric = {
    label: string;
    value: number;
    format: "count" | "percent";
    change: string;
    trend: "positive" | "negative";
    note: string;
    icon: LucideIcon;
};

export const dashboardMetrics: DashboardMetric[] = [
    {
        label: "Total agents",
        value: 12,
        format: "count",
        change: "+2",
        trend: "positive",
        note: "vs. previous period",
        icon: Bot,
    },
    {
        label: "Active agents",
        value: 8,
        format: "count",
        change: "+14.3%",
        trend: "positive",
        note: "vs. previous period",
        icon: Activity,
    },
    {
        label: "Tasks executed",
        value: 1284,
        format: "count",
        change: "+18.2%",
        trend: "positive",
        note: "vs. previous period",
        icon: Workflow,
    },
    {
        label: "Success rate",
        value: 96.8,
        format: "percent",
        change: "+2.4%",
        trend: "positive",
        note: "vs. previous period",
        icon: Check,
    },
];

export const agentActivity = [
    {
        name: "Support Concierge",
        category: "Customer support",
        taskCount: 428,
        lastRunMinutesAgo: 2,
        status: "Active",
        icon: Bot,
    },
    {
        name: "Research Analyst",
        category: "Web research",
        taskCount: 316,
        lastRunMinutesAgo: 18,
        status: "Active",
        icon: Activity,
    },
    {
        name: "Code Reviewer",
        category: "Code quality",
        taskCount: 274,
        lastRunMinutesAgo: 42,
        status: "Active",
        icon: Workflow,
    },
    {
        name: "Meeting Scribe",
        category: "Productivity",
        taskCount: 189,
        lastRunMinutesAgo: 180,
        status: "Active",
        icon: Check,
    },
    {
        name: "Lead Qualifier",
        category: "Sales operations",
        taskCount: 77,
        lastRunMinutesAgo: 1440,
        status: "Inactive",
        icon: Bot,
    },
] as const;

export const recentExecutions: {
    input: string;
    agent: string;
    status: ExecutionStatus;
    durationSeconds: number | null;
    minutesAgo: number;
}[] = [
    {
        input: "Summarize Q3 customer feedback",
        agent: "Research Analyst",
        status: "Completed",
        durationSeconds: 12.4,
        minutesAgo: 2,
    },
    {
        input: "Review pull request #482",
        agent: "Code Reviewer",
        status: "Completed",
        durationSeconds: 8.2,
        minutesAgo: 14,
    },
    {
        input: "Draft a reply to ticket #1842",
        agent: "Support Concierge",
        status: "Running",
        durationSeconds: null,
        minutesAgo: 0,
    },
    {
        input: "Enrich Acme Corp lead profile",
        agent: "Lead Qualifier",
        status: "Failed",
        durationSeconds: 4.1,
        minutesAgo: 38,
    },
    {
        input: "Extract action items from call",
        agent: "Meeting Scribe",
        status: "Completed",
        durationSeconds: 16.8,
        minutesAgo: 60,
    },
    {
        input: "Find competitor pricing updates",
        agent: "Research Analyst",
        status: "Completed",
        durationSeconds: 22.6,
        minutesAgo: 120,
    },
];

export type ExecutionTrendPoint = {
    label: string;
    successful: number;
    failed: number;
};

const mockToday = new Date(Date.UTC(2026, 11, 16, 12));

export function getExecutionTrend(
    range: TimeRange,
    today = mockToday,
): ExecutionTrendPoint[] {
    const pointCount = range === 7 ? 7 : range === 30 ? 15 : 18;
    const start = new Date(
        Date.UTC(
            today.getUTCFullYear(),
            today.getUTCMonth(),
            today.getUTCDate() - range + 1,
            12,
        ),
    );
    const dateFormatter = new Intl.DateTimeFormat("en-US", {
        ...(range === 7 ? { weekday: "short" as const } : { month: "short" as const }),
        ...(range === 7 ? {} : { day: "numeric" as const }),
        timeZone: "UTC",
    });

    return Array.from({ length: pointCount }, (_, index) => {
        const dayOffset = Math.round(
            (index * (range - 1)) / (pointCount - 1),
        );
        const date = new Date(start);
        date.setUTCDate(start.getUTCDate() + dayOffset);

        return {
            label: dateFormatter.format(date),
            successful: 108 + ((index * 43 + ((range - index) % 4) * 27) % 145),
            failed: 3 + ((index * 7 + range) % 16),
        };
    });
}

export function formatMetricValue(metric: DashboardMetric): string {
    if (metric.format === "percent") {
        return `${metric.value.toFixed(1)}%`;
    }

    return new Intl.NumberFormat("en-US").format(metric.value);
}

export function formatRelativeTime(minutesAgo: number): string {
    if (minutesAgo < 1) return "Just now";
    if (minutesAgo < 60) return `${minutesAgo} min ago`;

    const hoursAgo = Math.floor(minutesAgo / 60);
    if (hoursAgo < 24) return `${hoursAgo} hr ago`;

    const daysAgo = Math.floor(hoursAgo / 24);
    return `${daysAgo} day${daysAgo === 1 ? "" : "s"} ago`;
}

export function formatDuration(seconds: number | null): string {
    return seconds === null ? "—" : `${seconds.toFixed(1)}s`;
}
