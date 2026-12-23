"use client";

import { createElement, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { ArrowRight, Eye, Layers3, X } from "lucide-react";
import { getAgentIcon } from "@/features/agents/agent-icons";
import {
    agentTemplates,
    type AgentTemplate,
    type TemplateCategory,
} from "@/features/templates/templates-data";

const categories: readonly TemplateCategory[] = [
    "Research",
    "Content",
    "Development",
    "Support",
];

export function TemplatesPage() {
    const [activeCategory, setActiveCategory] = useState<
        TemplateCategory | "All"
    >("All");
    const [previewTemplate, setPreviewTemplate] =
        useState<AgentTemplate | null>(null);

    const filteredTemplates = useMemo(
        () =>
            activeCategory === "All"
                ? agentTemplates
                : agentTemplates.filter(
                      (template) => template.category === activeCategory,
                  ),
        [activeCategory],
    );

    return (
        <div className="flex min-w-0 flex-col gap-6 sm:gap-8">
            <section>
                <p className="mb-1.5 text-xs font-medium text-primary sm:mb-2">
                    Workspace / Templates
                </p>
                <h1 className="text-balance text-[26px] font-semibold tracking-[-0.045em] sm:text-[32px]">
                    Agent Templates
                </h1>
                <p className="mt-2 max-w-2xl text-[13px] leading-relaxed text-muted-foreground sm:text-sm">
                    Start with a predefined configuration and tailor it to
                    your workflow.
                </p>
            </section>

            <section aria-label="Filter templates">
                <label
                    htmlFor="template-category"
                    className="mb-2 block text-xs font-medium text-foreground"
                >
                    Category
                </label>
                <select
                    id="template-category"
                    value={activeCategory}
                    onChange={(event) =>
                        setActiveCategory(
                            event.target.value as TemplateCategory | "All",
                        )
                    }
                    className="h-10 w-full max-w-xs rounded-lg border border-input bg-card px-3 text-sm text-foreground outline-none focus:border-ring focus:ring-2 focus:ring-ring/20"
                >
                    <option value="All">All categories</option>
                    {categories.map((category) => (
                        <option key={category} value={category}>
                            {category}
                        </option>
                    ))}
                </select>
            </section>

            <section aria-label="Agent templates" aria-live="polite">
                <p className="mb-3 text-xs text-muted-foreground">
                    {filteredTemplates.length}{" "}
                    {filteredTemplates.length === 1 ? "template" : "templates"}
                </p>
                {filteredTemplates.length > 0 ? (
                    <div className="grid min-w-0 gap-3 sm:grid-cols-2 xl:grid-cols-3">
                        {filteredTemplates.map((template) => (
                            <TemplateCard
                                key={template.id}
                                template={template}
                                onPreview={() => setPreviewTemplate(template)}
                            />
                        ))}
                    </div>
                ) : (
                    <div className="rounded-xl border border-border/80 bg-card px-5 py-10 text-center">
                        <Layers3
                            className="mx-auto size-6 text-muted-foreground"
                            aria-hidden="true"
                        />
                        <h2 className="mt-3 text-sm font-semibold">
                            No templates in this category
                        </h2>
                        <p className="mt-1 text-xs text-muted-foreground">
                            Choose another category to see available templates.
                        </p>
                        <button
                            type="button"
                            onClick={() => setActiveCategory("All")}
                            className="mt-4 rounded-lg px-3 py-2 text-xs font-medium text-primary hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                            Show all templates
                        </button>
                    </div>
                )}
            </section>

            {previewTemplate && (
                <TemplatePreviewDialog
                    template={previewTemplate}
                    onClose={() => setPreviewTemplate(null)}
                />
            )}
        </div>
    );
}

function TemplateCard({
    template,
    onPreview,
}: {
    template: AgentTemplate;
    onPreview: () => void;
}) {
    const Icon = getAgentIcon(template.iconId);

    return (
        <article className="flex min-h-[240px] min-w-0 flex-col rounded-xl border border-border/80 bg-card p-4 transition-colors hover:border-primary/35 sm:p-5">
            <div className="flex min-w-0 items-start gap-3">
                <span className="flex size-10 shrink-0 items-center justify-center rounded-xl border border-border/70 bg-background text-primary">
                    {createElement(Icon, {
                        className: "size-[18px]",
                        strokeWidth: 1.8,
                        "aria-hidden": true,
                    })}
                </span>
                <div className="min-w-0 flex-1 pt-0.5">
                    <h2 className="break-words text-sm font-semibold tracking-[-0.02em]">
                        {template.name}
                    </h2>
                    <span className="mt-1 inline-flex rounded-full border border-border bg-muted/60 px-2 py-1 text-[10px] font-medium text-muted-foreground">
                        {template.category}
                    </span>
                </div>
            </div>

            <p className="mt-4 text-xs leading-relaxed text-muted-foreground">
                {template.description}
            </p>

            {template.recommendedUseCases && (
                <ul
                    aria-label={`${template.name} recommended use cases`}
                    className="mt-4 flex flex-wrap gap-1.5"
                >
                    {template.recommendedUseCases.map((useCase) => (
                        <li
                            key={useCase}
                            className="max-w-full break-words rounded-md bg-muted/60 px-2 py-1 text-[10px] text-muted-foreground"
                        >
                            {useCase}
                        </li>
                    ))}
                </ul>
            )}

            <div className="mt-auto flex flex-col gap-2 pt-5 min-[380px]:flex-row sm:flex-col lg:flex-row">
                <button
                    type="button"
                    onClick={onPreview}
                    className="inline-flex min-h-10 flex-1 items-center justify-center gap-2 rounded-lg border border-border bg-background px-3 text-xs font-medium transition hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                    <Eye className="size-3.5" aria-hidden="true" />
                    Preview
                </button>
                <Link
                    href={`/agents/new?template=${encodeURIComponent(template.id)}`}
                    className="inline-flex min-h-10 flex-1 items-center justify-center gap-2 whitespace-nowrap rounded-lg bg-primary px-3 text-xs font-medium text-primary-foreground transition hover:brightness-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card"
                >
                    Use Template
                    <ArrowRight className="size-3.5" aria-hidden="true" />
                </Link>
            </div>
        </article>
    );
}

function TemplatePreviewDialog({
    template,
    onClose,
}: {
    template: AgentTemplate;
    onClose: () => void;
}) {
    const dialogRef = useRef<HTMLDialogElement>(null);
    const configuration = template.configuration;
    const enabledCapabilities = [
        configuration.structuredResponses && "Structured responses",
        configuration.webResearch && "Web research",
        configuration.conversationContext && "Conversation context",
    ].filter((capability): capability is string => Boolean(capability));

    useEffect(() => {
        dialogRef.current?.showModal();
    }, []);

    return (
        <dialog
            ref={dialogRef}
            aria-labelledby="template-preview-title"
            aria-describedby="template-preview-description"
            onClose={onClose}
            onClick={(event) => {
                if (event.target === event.currentTarget) {
                    event.currentTarget.close();
                }
            }}
            className="m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-xl overflow-y-auto rounded-xl border border-border bg-card p-5 text-card-foreground shadow-2xl shadow-black/25 backdrop:bg-black/55 sm:p-6"
        >
            <div className="flex items-start justify-between gap-4">
                <div className="min-w-0">
                    <span className="inline-flex rounded-full border border-border bg-muted/60 px-2 py-1 text-[10px] font-medium text-muted-foreground">
                        {template.category}
                    </span>
                    <h2
                        id="template-preview-title"
                        className="mt-3 break-words text-lg font-semibold tracking-[-0.03em]"
                    >
                        {template.name}
                    </h2>
                    <p
                        id="template-preview-description"
                        className="mt-1 text-sm leading-relaxed text-muted-foreground"
                    >
                        {template.description}
                    </p>
                </div>
                <button
                    type="button"
                    aria-label="Close template preview"
                    onClick={() => dialogRef.current?.close()}
                    className="inline-flex size-9 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                    <X className="size-4" aria-hidden="true" />
                </button>
            </div>

            <div className="mt-6 grid gap-4 sm:grid-cols-2">
                <PreviewDetail label="Provider" value={template.provider} />
                <PreviewDetail label="Model" value={template.model} />
                <PreviewDetail
                    label="Temperature"
                    value={configuration.temperature.toFixed(2)}
                />
                <PreviewDetail
                    label="Max output tokens"
                    value={configuration.maxOutputTokens.toLocaleString()}
                />
            </div>

            <section className="mt-5">
                <h3 className="text-xs font-semibold">Enabled capabilities</h3>
                {enabledCapabilities.length > 0 ? (
                    <ul className="mt-2 flex flex-wrap gap-2">
                        {enabledCapabilities.map((capability) => (
                            <li
                                key={capability}
                                className="rounded-md border border-border bg-muted/60 px-2.5 py-1.5 text-[11px] text-muted-foreground"
                            >
                                {capability}
                            </li>
                        ))}
                    </ul>
                ) : (
                    <p className="mt-2 text-xs text-muted-foreground">
                        No capabilities enabled.
                    </p>
                )}
            </section>

            <section className="mt-5">
                <h3 className="text-xs font-semibold">System instructions</h3>
                <p className="mt-2 whitespace-pre-wrap break-words rounded-lg border border-border bg-background p-3 text-xs leading-relaxed text-muted-foreground">
                    {configuration.systemInstructions}
                </p>
            </section>

            <div className="mt-6 flex flex-col-reverse gap-2 min-[380px]:flex-row min-[380px]:justify-end">
                <button
                    type="button"
                    onClick={() => dialogRef.current?.close()}
                    className="inline-flex min-h-10 items-center justify-center rounded-lg border border-border bg-background px-4 text-xs font-medium transition hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                    Close
                </button>
                <Link
                    href={`/agents/new?template=${encodeURIComponent(template.id)}`}
                    className="inline-flex min-h-10 items-center justify-center gap-2 rounded-lg bg-primary px-4 text-xs font-medium text-primary-foreground transition hover:brightness-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card"
                >
                    Use Template
                    <ArrowRight className="size-3.5" aria-hidden="true" />
                </Link>
            </div>
        </dialog>
    );
}

function PreviewDetail({ label, value }: { label: string; value: string }) {
    return (
        <div className="min-w-0 rounded-lg border border-border bg-background px-3 py-2.5">
            <p className="text-[10px] font-medium uppercase tracking-[0.08em] text-muted-foreground">
                {label}
            </p>
            <p className="mt-1 break-words text-xs font-medium">{value}</p>
        </div>
    );
}
