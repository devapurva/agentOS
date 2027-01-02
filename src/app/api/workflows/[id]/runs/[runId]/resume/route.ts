import { resumeRunHandler } from "@/features/workflows/workflows-runs-api";

export const POST = resumeRunHandler;

/**
 * The run executes in after(), inside this invocation, so the platform stops
 * it at this many seconds. Kept equal to the start route's, which a test
 * checks. Next.js reads the value statically, so it must stay a literal here.
 */
export const maxDuration = 300;
