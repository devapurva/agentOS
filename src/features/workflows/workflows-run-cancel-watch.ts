/**
 * Watches the database for a request to stop a run, and aborts a controller
 * when it finds one. The request itself is made elsewhere; this only reads.
 */
import "server-only";

import {
    getWorkflowRunControlState,
} from "@/features/workflows/workflows-runs-repository";
import type { WorkflowsSupabaseClient } from "@/features/workflows/workflows-repository";

export const CANCEL_POLL_INTERVAL_MS = 2_000;

export type CancellationWatch = {
    /** Stops watching. Safe to call more than once, and after the watch ended. */
    dispose: () => void;
};

/**
 * Checks the run every intervalMs, starting one interval from now, and never
 * has two checks under way. It stops when the user has asked for the run to
 * stop (after aborting the controller), when the run has ended or is gone,
 * when the controller is aborted by anything else, and when disposed.
 *
 * A failed check is only skipped: the repository has already logged it, and
 * the next interval tries again. The user ID comes from the caller, which
 * has authenticated it.
 */
export function watchRunCancellation({
    supabase,
    userId,
    runId,
    controller,
    intervalMs = CANCEL_POLL_INTERVAL_MS,
}: {
    supabase: WorkflowsSupabaseClient;
    userId: string;
    runId: string;
    controller: AbortController;
    intervalMs?: number;
}): CancellationWatch {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;

    const dispose = () => {
        stopped = true;
        clearTimeout(timer);
        timer = undefined;
        controller.signal.removeEventListener("abort", dispose);
    };

    const schedule = () => {
        timer = setTimeout(() => void poll(), intervalMs);
    };

    const poll = async () => {
        timer = undefined;
        if (stopped) return;

        let cancelRequested = false;
        let ended = false;
        try {
            const state = await getWorkflowRunControlState(
                supabase,
                userId,
                runId,
            );
            // A run that cannot be read any more has nothing left to stop.
            ended = state === null || state.status !== "running";
            cancelRequested = !ended && state?.cancelRequestedAt != null;
        } catch {
            // Transient: try again at the next interval.
        }

        // Disposed, or aborted by something else, while the check was running.
        if (stopped) return;
        if (cancelRequested) {
            dispose();
            controller.abort(
                new DOMException("The run was cancelled.", "AbortError"),
            );
        } else if (ended) {
            dispose();
        } else {
            schedule();
        }
    };

    if (controller.signal.aborted) {
        stopped = true;
    } else {
        controller.signal.addEventListener("abort", dispose, { once: true });
        schedule();
    }
    return { dispose };
}
