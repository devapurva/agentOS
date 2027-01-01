import {
    activeRunHandler,
    startRunHandler,
} from "@/features/workflows/workflows-runs-api";

export const GET = activeRunHandler;
export const POST = startRunHandler;

/**
 * The run executes in after(), inside this invocation, so the platform stops
 * it at this many seconds. 300 is the longest that Vercel Hobby and Pro both
 * allow. The executor's own deadline (WORKFLOW_RUN_TIMEOUT_MS, at most
 * WORKFLOW_RUN_MAX_TIMEOUT_MS) ends a run well before this. Next.js reads the
 * value statically, so it must stay a literal here.
 */
export const maxDuration = 300;
