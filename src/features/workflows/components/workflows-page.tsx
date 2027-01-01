import { redirect } from "next/navigation";
import { connection } from "next/server";
import { CreateWorkflowButton } from "@/features/workflows/components/create-workflow-button";
import { WorkflowList } from "@/features/workflows/components/workflow-list";
import { WorkflowErrorState } from "@/features/workflows/components/workflow-states";
import type { WorkflowSummary } from "@/features/workflows/workflows-data";
import {
    WorkflowRepositoryError,
    listWorkflows,
} from "@/features/workflows/workflows-repository";
import { createSupabaseServerClient } from "@/lib/supabase/server";

type LoadOutcome =
    | { kind: "loaded"; workflows: WorkflowSummary[] }
    | { kind: "unauthenticated" }
    | { kind: "error" };

async function loadWorkflows(): Promise<LoadOutcome> {
    try {
        return {
            kind: "loaded",
            workflows: await listWorkflows(await createSupabaseServerClient()),
        };
    } catch (error) {
        return error instanceof WorkflowRepositoryError &&
            error.kind === "unauthenticated"
            ? { kind: "unauthenticated" }
            : { kind: "error" };
    }
}

export async function WorkflowsPage() {
    // Supabase auth reads the current time, so wait for a real request first.
    await connection();
    const outcome = await loadWorkflows();

    // redirect() throws, so it must run outside the try/catch above.
    if (outcome.kind === "unauthenticated") redirect("/login");

    return (
        <div className="flex min-w-0 flex-col gap-5 sm:gap-8">
            <section className="flex flex-wrap items-end justify-between gap-4">
                <div>
                    <p className="mb-1.5 text-xs font-medium text-primary sm:mb-2">
                        Workspace / Workflows
                    </p>
                    <h1 className="text-balance text-[26px] font-semibold tracking-[-0.045em] sm:text-[32px]">
                        Workflows
                    </h1>
                    <p className="mt-1 text-[13px] leading-snug text-muted-foreground sm:mt-2 sm:text-sm sm:leading-relaxed">
                        Design multi-step workflows on a visual canvas.
                    </p>
                </div>
                <CreateWorkflowButton />
            </section>
            <section aria-label="Workflow list">
                {outcome.kind === "error" ? (
                    <WorkflowErrorState
                        title="Your workflows could not be loaded."
                        message="Something went wrong while loading your workflows. Please try again."
                    />
                ) : (
                    <WorkflowList workflows={outcome.workflows} />
                )}
            </section>
        </div>
    );
}
