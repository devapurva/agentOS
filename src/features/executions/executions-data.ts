import type { AIUsage } from "@/lib/ai/types";

export const executionStatuses = [
    "pending",
    "running",
    "succeeded",
    "failed",
    "cancelled",
] as const;

export type ExecutionStatus = (typeof executionStatuses)[number];

export const TASK_DESCRIPTION_MAX_LENGTH = 120;

export type Execution = {
    id: string;
    agentId: string;
    userId: string;
    taskDescription: string;
    input: string;
    output: string | null;
    errorMessage: string | null;
    status: ExecutionStatus;
    startedAt: string | null;
    completedAt: string | null;
    durationMs: number | null;
    inputTokens: number | null;
    outputTokens: number | null;
    totalTokens: number | null;
    createdAt: string;
};

export type ExecutionCreateInput = {
    agentId: string;
    userId: string;
    taskDescription: string;
    input: string;
    status: ExecutionStatus;
    startedAt: string;
};

export type ExecutionUpdate = {
    status?: ExecutionStatus;
    output?: string | null;
    errorMessage?: string | null;
    completedAt?: string | null;
    durationMs?: number | null;
    /** Pass null to explicitly record that token usage was unavailable. */
    usage?: AIUsage | null;
};

export function isExecutionStatus(value: unknown): value is ExecutionStatus {
    return executionStatuses.some((status) => status === value);
}

/**
 * Derives a short single-line label from a prompt. The database only
 * requires a non-blank value; the length cap keeps list views readable.
 */
export function deriveTaskDescription(prompt: string) {
    const singleLine = prompt.replace(/\s+/g, " ").trim();
    const characters = Array.from(singleLine);

    if (characters.length <= TASK_DESCRIPTION_MAX_LENGTH) {
        return singleLine || "Untitled task";
    }

    return `${characters
        .slice(0, TASK_DESCRIPTION_MAX_LENGTH - 1)
        .join("")
        .trimEnd()}…`;
}

export const EXECUTIONS_PAGE_SIZE = 10;
export const EXECUTIONS_MAX_PAGE = 10_000;
export const EXECUTIONS_SEARCH_MAX_LENGTH = 100;

/** Columns shown in the listing. Input and output are intentionally excluded. */
export type ExecutionListItem = {
    id: string;
    agentId: string;
    agentName: string | null;
    agentIconId: string | null;
    taskDescription: string;
    status: ExecutionStatus;
    durationMs: number | null;
    createdAt: string;
};

export type ExecutionListParams = {
    /** Trimmed, length-capped search text. Empty string means no search. */
    query: string;
    status: ExecutionStatus | null;
    /** 1-based page number. */
    page: number;
};

export type ExecutionListResult = {
    items: ExecutionListItem[];
    totalCount: number;
    page: number;
    pageSize: number;
    totalPages: number;
};

export type ExecutionSearchParams = Record<
    string,
    string | string[] | undefined
>;

function firstValue(value: string | string[] | undefined) {
    return Array.isArray(value) ? value[0] : value;
}

/**
 * Parses untrusted URL search parameters. Invalid values fall back to
 * defaults instead of throwing, so a hand-edited URL never breaks the page.
 */
export function parseExecutionListParams(
    raw: ExecutionSearchParams,
): ExecutionListParams {
    const query = Array.from(
        (firstValue(raw.q) ?? "").replace(/\p{Cc}/gu, " ").trim(),
    )
        .slice(0, EXECUTIONS_SEARCH_MAX_LENGTH)
        .join("")
        .trim();

    const statusValue = firstValue(raw.status);
    const status = isExecutionStatus(statusValue) ? statusValue : null;

    const pageValue = firstValue(raw.page)?.trim();
    const page =
        pageValue && /^[1-9]\d{0,5}$/.test(pageValue)
            ? Math.min(Number(pageValue), EXECUTIONS_MAX_PAGE)
            : 1;

    return { query, status, page };
}

export function hasActiveExecutionFilters(
    params: Pick<ExecutionListParams, "query" | "status">,
) {
    return params.query.length > 0 || params.status !== null;
}

export function buildExecutionListHref(params: ExecutionListParams) {
    const searchParams = new URLSearchParams();
    if (params.query) searchParams.set("q", params.query);
    if (params.status) searchParams.set("status", params.status);
    if (params.page > 1) searchParams.set("page", String(params.page));

    const queryString = searchParams.toString();
    return queryString ? `/executions?${queryString}` : "/executions";
}
