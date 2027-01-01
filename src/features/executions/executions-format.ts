import type { ExecutionStatus } from "@/features/executions/executions-data";

export const executionStatusLabels: Record<ExecutionStatus, string> = {
    pending: "Pending",
    running: "Running",
    succeeded: "Succeeded",
    failed: "Failed",
    cancelled: "Cancelled",
};

/** Formats a duration in milliseconds. Null (not finished) shows an em dash. */
export function formatExecutionDuration(durationMs: number | null) {
    if (durationMs === null || !Number.isFinite(durationMs) || durationMs < 0) {
        return "—";
    }
    if (durationMs < 1_000) return `${Math.round(durationMs)} ms`;

    const totalSeconds = durationMs / 1_000;
    if (totalSeconds < 60) return `${totalSeconds.toFixed(1)}s`;

    const minutes = Math.floor(totalSeconds / 60);
    const seconds = Math.round(totalSeconds % 60);
    return seconds === 60
        ? `${minutes + 1}m 0s`
        : `${minutes}m ${seconds}s`;
}

/**
 * Formats an ISO timestamp as an absolute date and time. Pass a time zone
 * (for example "UTC") for output that is identical on server and client.
 */
export function formatExecutionDate(isoDate: string, timeZone?: string) {
    const date = new Date(isoDate);
    if (Number.isNaN(date.getTime())) return "—";

    return new Intl.DateTimeFormat("en-US", {
        dateStyle: "medium",
        timeStyle: "short",
        ...(timeZone ? { timeZone } : {}),
    }).format(date);
}

/** Formats a token count. Null means the provider did not report usage. */
export function formatTokenCount(tokens: number | null) {
    if (tokens === null || !Number.isFinite(tokens) || tokens < 0) {
        return "Not reported";
    }
    return new Intl.NumberFormat("en-US").format(tokens);
}
