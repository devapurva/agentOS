"use client";

import { ArrowUpRight, Bot, Sparkles } from "lucide-react";
import { useAppShell } from "@/components/layout/app-shell-context";

export function DashboardOverview() {
    const { navigate } = useAppShell();

    return (
        <>
            <div className="mb-9">
                <p className="mb-2 text-xs font-medium text-primary">
                    Monday, October 21, 2024
                </p>
                <h1 className="text-balance text-[28px] font-semibold tracking-[-0.045em] sm:text-[32px]">
                    Welcome back, Jordan
                </h1>
                <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
                    Here&apos;s what&apos;s happening with your AI agents.
                </p>
            </div>
            <section className="relative overflow-hidden rounded-2xl border border-border/80 bg-card px-6 py-8 sm:px-9 sm:py-10">
                <div
                    className="pointer-events-none absolute right-0 top-0 h-full w-1/2 opacity-[0.16]"
                    style={{
                        background:
                            "radial-gradient(ellipse at 100% 0%, rgba(120,101,245,0.28), transparent 68%)",
                    }}
                />
                <div className="relative max-w-xl">
                    <div className="mb-5 flex size-10 items-center justify-center rounded-xl border border-primary/20 bg-primary/10 text-primary">
                        <Bot className="size-5" strokeWidth={1.8} />
                    </div>
                    <h2 className="text-xl font-semibold tracking-[-0.035em] sm:text-2xl">
                        Your agents, all in one place.
                    </h2>
                    <p className="mt-2 max-w-md text-[13px] leading-6 text-muted-foreground">
                        Build your first agent to automate tasks, connect your
                        tools, and turn ideas into reliable workflows.
                    </p>
                    <div className="mt-6 flex flex-col gap-3 sm:flex-row">
                        <button
                            onClick={() => navigate("Agents")}
                            className="inline-flex h-9 items-center justify-center gap-2 rounded-lg bg-primary px-3.5 text-xs font-medium text-primary-foreground shadow-sm transition hover:brightness-110"
                        >
                            <span className="text-base leading-none">+</span>{" "}
                            Create your first agent
                        </button>
                        <button
                            onClick={() => navigate("Templates")}
                            className="inline-flex h-9 items-center justify-center rounded-lg border border-border bg-background/60 px-3.5 text-xs font-medium text-foreground transition hover:bg-accent"
                        >
                            Explore templates
                        </button>
                    </div>
                </div>
            </section>
            <div className="mt-9 flex flex-col gap-3 border-t border-border/60 pt-6 sm:flex-row sm:items-center sm:justify-between">
                <div>
                    <h2 className="text-sm font-medium">
                        Get started with AgentOS
                    </h2>
                    <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                        A few steps to make your workspace your own.
                    </p>
                </div>
                <span className="w-fit rounded-full border border-border px-2.5 py-1 text-[10px] text-muted-foreground">
                    Getting started
                </span>
            </div>
            <div className="mt-5 grid gap-3 sm:grid-cols-2">
                <button
                    onClick={() => navigate("Agents")}
                    className="group flex items-start gap-3 rounded-xl border border-border/75 bg-card/70 p-4 text-left transition hover:border-primary/35 hover:bg-card"
                >
                    <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                        <Bot className="size-4" />
                    </span>
                    <span>
                        <span className="block text-xs font-medium">
                            Create an agent
                        </span>
                        <span className="mt-1 block text-xs leading-relaxed text-muted-foreground">
                            Start with a blank agent or pick a template.
                        </span>
                    </span>
                    <ArrowUpRight className="ml-auto size-3.5 shrink-0 text-muted-foreground opacity-0 transition group-hover:opacity-100" />
                </button>
                <button
                    onClick={() => navigate("Templates")}
                    className="group flex items-start gap-3 rounded-xl border border-border/75 bg-card/70 p-4 text-left transition hover:border-primary/35 hover:bg-card"
                >
                    <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                        <Sparkles className="size-4" />
                    </span>
                    <span>
                        <span className="block text-xs font-medium">
                            Browse templates
                        </span>
                        <span className="mt-1 block text-xs leading-relaxed text-muted-foreground">
                            Find a starting point for your next workflow.
                        </span>
                    </span>
                    <ArrowUpRight className="ml-auto size-3.5 shrink-0 text-muted-foreground opacity-0 transition group-hover:opacity-100" />
                </button>
            </div>
        </>
    );
}
