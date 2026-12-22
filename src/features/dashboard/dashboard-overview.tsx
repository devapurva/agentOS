"use client";

import { Plus } from "lucide-react";
import { useAppShell } from "@/components/layout/app-shell-context";
import { AgentActivity } from "@/features/dashboard/components/agent-activity";
import { DashboardMetricCard } from "@/features/dashboard/components/dashboard-metric-card";
import { ExecutionChart } from "@/features/dashboard/components/execution-chart";
import { QuickActions } from "@/features/dashboard/components/quick-actions";
import { RecentExecutions } from "@/features/dashboard/components/recent-executions";
import { dashboardMetrics } from "@/features/dashboard/dashboard-data";

export function DashboardOverview() {
    const { displayName, navigate } = useAppShell();
    const navigateTo = (page: string) => navigate(page);

    return (
        <div className="flex min-w-0 flex-col gap-7 sm:gap-8">
            <section className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
                <div>
                    <p className="mb-2 text-xs font-medium text-primary">
                        YOUR WORKSPACE AT A GLANCE
                    </p>
                    <h1 className="text-balance text-[28px] font-semibold tracking-[-0.045em] sm:text-[32px]">
                        Welcome back, {displayName}
                    </h1>
                    <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
                        Here&apos;s what&apos;s happening with your AI agents.
                    </p>
                </div>
                <button
                    type="button"
                    onClick={() => navigateTo("Agents")}
                    className="inline-flex h-9 w-fit items-center justify-center gap-2 rounded-lg bg-primary px-3.5 text-xs font-medium text-primary-foreground transition hover:brightness-110"
                >
                    <Plus className="size-4" aria-hidden="true" />
                    Create Agent
                </button>
            </section>

            <section
                aria-label="Workspace metrics"
                className="grid grid-cols-2 gap-3 lg:grid-cols-4"
            >
                {dashboardMetrics.map((metric) => (
                    <DashboardMetricCard
                        key={metric.label}
                        metric={metric}
                    />
                ))}
            </section>

            <section className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)]">
                <ExecutionChart />
                <AgentActivity onViewAll={() => navigateTo("Agents")} />
            </section>

            <RecentExecutions
                onViewAll={() => navigateTo("Executions")}
            />

            <QuickActions
                onCreateAgent={() => navigateTo("Agents")}
                onExploreTemplates={() => navigateTo("Templates")}
                onViewExecutions={() => navigateTo("Executions")}
            />
        </div>
    );
}
