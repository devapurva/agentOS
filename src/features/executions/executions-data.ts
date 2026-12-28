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
