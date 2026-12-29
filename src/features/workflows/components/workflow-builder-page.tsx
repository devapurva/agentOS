import { redirect } from "next/navigation";
import { connection } from "next/server";
import { WorkflowBuilder } from "@/features/workflows/components/workflow-builder";
import {
    WorkflowErrorState,
    WorkflowNotFound,
} from "@/features/workflows/components/workflow-states";
import type { Workflow } from "@/features/workflows/workflows-data";
import {
    WorkflowRepositoryError,
    getWorkflow,
    type WorkflowErrorKind,
} from "@/features/workflows/workflows-repository";
import { createSupabaseServerClient } from "@/lib/supabase/server";

type LoadOutcome =
    | { kind: "loaded"; workflow: Workflow | null }
    | { kind: WorkflowErrorKind };

async function loadWorkflow(id: string): Promise<LoadOutcome> {
    try {
        return {
            kind: "loaded",
            workflow: await getWorkflow(await createSupabaseServerClient(), id),
        };
    } catch (error) {
        return {
            kind:
                error instanceof WorkflowRepositoryError
                    ? error.kind
                    : "query_failed",
        };
    }
}

export async function WorkflowBuilderPage({ id }: { id: string }) {
    // Supabase auth reads the current time, so wait for a real request first.
    await connection();
    const outcome = await loadWorkflow(id);

    // redirect() throws, so it must run outside the try/catch above.
    if (outcome.kind === "unauthenticated") redirect("/login");
    if (outcome.kind !== "loaded") {
        return (
            <WorkflowErrorState
                title="This workflow could not be opened."
                message={
                    outcome.kind === "invalid_definition"
                        ? "Its saved data is not in a format this version of the builder understands."
                        : "Something went wrong while loading this workflow. Please try again."
                }
            />
        );
    }
    if (!outcome.workflow) return <WorkflowNotFound />;

    return (
        <WorkflowBuilder
            key={outcome.workflow.id}
            workflow={outcome.workflow}
        />
    );
}
