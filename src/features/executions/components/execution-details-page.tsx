import { createElement, type ReactNode } from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { ArrowLeft, Bot, ChevronRight } from "lucide-react";
import { getAgentIcon } from "@/features/agents/agent-icons";
import { isAgentIconId } from "@/features/agents/agents-data";
import { ExecutionDate } from "@/features/executions/components/execution-date";
import { ExecutionDetailsError } from "@/features/executions/components/execution-details-error";
import { ExecutionDetailsNotFound } from "@/features/executions/components/execution-details-not-found";
import { ExecutionStatusBadge } from "@/features/executions/components/execution-status-badge";
import {
    parseExecutionReturnTo,
    type ExecutionDetail,
    type ExecutionStatus,
} from "@/features/executions/executions-data";
import {
    ExecutionQueryError,
    getExecutionDetail,
} from "@/features/executions/executions-repository";
import {
    executionStatusLabels,
    formatExecutionDuration,
    formatTokenCount,
} from "@/features/executions/executions-format";
import { createSupabaseServerClient } from "@/lib/supabase/server";

type ExecutionDetailsPageProps = {
    id: string;
    returnToParam: string | string[] | undefined;
};

type LoadOutcome =
    | { kind: "loaded"; execution: ExecutionDetail | null }
    | { kind: "unauthenticated" }
    | { kind: "error" };

async function loadExecution(id: string): Promise<LoadOutcome> {
    try {
        const supabase = await createSupabaseServerClient();
        return {
            kind: "loaded",
            execution: await getExecutionDetail(supabase, id),
        };
    } catch (error) {
        if (
            error instanceof ExecutionQueryError &&
            error.kind === "unauthenticated"
        ) {
            return { kind: "unauthenticated" };
        }
        return { kind: "error" };
    }
}

function outputPlaceholder(status: ExecutionStatus) {
    switch (status) {
        case "pending":
        case "running":
            return "This execution is still in progress. Reload the page later to see the result.";
        case "failed":
            return "No output was produced because the execution failed.";
        case "cancelled":
            return "This execution was cancelled before it produced output.";
        default:
            return "No output was recorded for this execution.";
    }
}

export async function ExecutionDetailsPage({
    id,
    returnToParam,
}: ExecutionDetailsPageProps) {
    // Supabase auth reads the current time, so wait for a real request first.
    await connection();

    const returnTo = parseExecutionReturnTo(returnToParam);
    const outcome = await loadExecution(id);

    // redirect() throws, so it must run outside the try/catch above.
    if (outcome.kind === "unauthenticated") redirect("/login");
    if (outcome.kind === "error") {
        return <ExecutionDetailsError returnTo={returnTo} />;
    }
    if (!outcome.execution) {
        return <ExecutionDetailsNotFound returnTo={returnTo} />;
    }

    const execution = outcome.execution;
    const inProgress =
        execution.status === "pending" || execution.status === "running";

    return (
        <div className="flex min-w-0 flex-col gap-6 sm:gap-7">
            <nav
                aria-label="Breadcrumb"
                className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground"
            >
                <Link
                    href={returnTo}
                    className="inline-flex shrink-0 items-center gap-1.5 transition hover:text-foreground"
                >
                    <ArrowLeft className="size-3.5" aria-hidden="true" />
                    Executions
                </Link>
                <ChevronRight className="size-3 shrink-0" aria-hidden="true" />
                <span className="truncate text-foreground">
                    {execution.taskDescription}
                </span>
            </nav>

            <section className="flex min-w-0 flex-col gap-3">
                <div className="flex flex-wrap items-center gap-2.5">
                    <h1 className="min-w-0 break-words text-balance text-[24px] font-semibold tracking-[-0.04em] sm:text-[30px]">
                        {execution.taskDescription}
                    </h1>
                    <ExecutionStatusBadge status={execution.status} />
                </div>
                <AgentLink execution={execution} />
                {inProgress && (
                    <p
                        role="status"
                        className="rounded-lg bg-muted/60 px-3 py-2.5 text-[11px] leading-relaxed text-muted-foreground"
                    >
                        This execution is {executionStatusLabels[execution.status].toLowerCase()}.
                        Details are not refreshed automatically.
                    </p>
                )}
                {execution.status === "cancelled" && (
                    <p className="rounded-lg bg-muted/60 px-3 py-2.5 text-[11px] leading-relaxed text-muted-foreground">
                        This execution was cancelled.
                    </p>
                )}
            </section>

            <section className="grid gap-4 sm:grid-cols-2">
                <DetailCard title="Timing">
                    <DetailRow label="Duration">
                        {formatExecutionDuration(execution.durationMs)}
                    </DetailRow>
                    <DetailRow label="Created">
                        <ExecutionDate isoDate={execution.createdAt} />
                    </DetailRow>
                    <DetailRow label="Started">
                        {execution.startedAt ? (
                            <ExecutionDate isoDate={execution.startedAt} />
                        ) : (
                            "Not recorded"
                        )}
                    </DetailRow>
                    <DetailRow label="Completed">
                        {execution.completedAt ? (
                            <ExecutionDate isoDate={execution.completedAt} />
                        ) : inProgress ? (
                            "In progress"
                        ) : (
                            "Not recorded"
                        )}
                    </DetailRow>
                </DetailCard>
                <DetailCard title="Token usage">
                    <DetailRow label="Input tokens">
                        {formatTokenCount(execution.inputTokens)}
                    </DetailRow>
                    <DetailRow label="Output tokens">
                        {formatTokenCount(execution.outputTokens)}
                    </DetailRow>
                    <DetailRow label="Total tokens">
                        {formatTokenCount(execution.totalTokens)}
                    </DetailRow>
                </DetailCard>
            </section>

            {execution.errorMessage && (
                <section
                    role="alert"
                    aria-label="Execution error"
                    className="min-w-0 rounded-xl border border-destructive/30 bg-card p-4 sm:p-5"
                >
                    <h2 className="text-sm font-semibold text-destructive">
                        Error
                    </h2>
                    <p className="mt-2 whitespace-pre-wrap break-words text-xs leading-relaxed">
                        {execution.errorMessage}
                    </p>
                </section>
            )}

            <TextCard title="Input" text={execution.input} />
            <TextCard
                title="Output"
                text={execution.output}
                placeholder={outputPlaceholder(execution.status)}
            />
        </div>
    );
}

function AgentLink({ execution }: { execution: ExecutionDetail }) {
    const icon = createElement(
        execution.agentIconId && isAgentIconId(execution.agentIconId)
            ? getAgentIcon(execution.agentIconId)
            : Bot,
        { className: "size-4 shrink-0", "aria-hidden": true },
    );

    if (!execution.agentName) {
        return (
            <p className="flex items-center gap-2 text-xs text-muted-foreground">
                {icon}
                Unknown agent
            </p>
        );
    }

    return (
        <Link
            href={`/agents/${execution.agentId}`}
            className="flex w-fit max-w-full items-center gap-2 text-xs text-muted-foreground transition hover:text-foreground"
        >
            {icon}
            <span className="truncate hover:underline">
                {execution.agentName}
            </span>
        </Link>
    );
}

function DetailCard({
    title,
    children,
}: {
    title: string;
    children: ReactNode;
}) {
    return (
        <section className="min-w-0 rounded-xl border border-border/80 bg-card p-4 sm:p-5">
            <h2 className="text-sm font-semibold">{title}</h2>
            <dl className="mt-4 divide-y divide-border/70">{children}</dl>
        </section>
    );
}

function DetailRow({
    label,
    children,
}: {
    label: string;
    children: ReactNode;
}) {
    return (
        <div className="flex min-w-0 items-start justify-between gap-4 py-2.5 first:pt-0 last:pb-0">
            <dt className="shrink-0 text-xs text-muted-foreground">{label}</dt>
            <dd className="min-w-0 break-words text-right text-xs font-medium">
                {children}
            </dd>
        </div>
    );
}

/** Model- and user-supplied text is always rendered as plain text. */
function TextCard({
    title,
    text,
    placeholder,
}: {
    title: string;
    text: string | null;
    placeholder?: string;
}) {
    const hasText = text !== null && text.trim().length > 0;

    return (
        <section className="min-w-0 rounded-xl border border-border/80 bg-card p-4 sm:p-5">
            <h2 className="text-sm font-semibold">{title}</h2>
            {hasText ? (
                <div
                    role="region"
                    aria-label={`${title} text`}
                    tabIndex={0}
                    className="mt-3 max-h-96 overflow-auto rounded-lg bg-muted/40 p-3 text-xs leading-relaxed whitespace-pre-wrap break-words"
                >
                    {text}
                </div>
            ) : (
                <p className="mt-3 rounded-lg border border-dashed border-border bg-background/50 px-3 py-4 text-xs text-muted-foreground">
                    {placeholder ?? "No content was recorded."}
                </p>
            )}
        </section>
    );
}
