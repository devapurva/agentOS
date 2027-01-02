/**
 * Decides whether a saved workflow may be run by the signed-in user. It only
 * reads: nothing is executed or recorded.
 *
 * A "ready" answer describes the moment it was given. Whatever runs an agent
 * later must resolve it again, scoped to the same user.
 */
import "server-only";

import type { AgentStatus } from "@/features/agents/agents-data";
import {
    checkReadiness,
    type ReadinessIssue,
    type RunnableNode,
} from "@/features/workflows/engine/readiness";
import type { WorkflowDefinition } from "@/features/workflows/workflows-data";
import {
    WorkflowRepositoryError,
    getAuthenticatedUserId,
    getWorkflow,
    type WorkflowsSupabaseClient,
} from "@/features/workflows/workflows-repository";

export type AgentIssue = {
    code: "agent_unavailable" | "agent_inactive";
    nodeId: string;
    message: string;
};

export type PreflightResult =
    | {
          status: "ready";
          /** The saved definition that was checked. */
          definition: WorkflowDefinition;
          revision: number;
      }
    | { status: "not_ready"; issues: (ReadinessIssue | AgentIssue)[] }
    | {
          status: "conflict" | "not_found" | "unauthenticated" | "error";
          message: string;
      };

const messages = {
    conflict: "This workflow has changed. Reload it and try again.",
    not_found: "This workflow is no longer available.",
    unauthenticated: "Your session has expired. Sign in again to continue.",
    error: "The workflow could not be checked. Please try again.",
};

const fail = (status: keyof typeof messages): PreflightResult => ({
    status,
    message: messages[status],
});

/**
 * Agents that don't exist and agents owned by someone else get the same
 * answer, so the result never reveals another user's agent.
 */
async function findAgentIssues(
    supabase: WorkflowsSupabaseClient,
    userId: string,
    nodes: readonly RunnableNode[],
): Promise<AgentIssue[]> {
    // The schema allows upper-case UUIDs; the database returns lower case.
    const references = nodes.flatMap((node) =>
        node.type === "agent"
            ? [{ nodeId: node.id, agentId: node.config.agentId.toLowerCase() }]
            : [],
    );
    if (references.length === 0) return [];

    const { data, error } = await supabase
        .from("agents")
        .select("id,status")
        .in("id", [...new Set(references.map(({ agentId }) => agentId))])
        .eq("user_id", userId)
        .overrideTypes<
            { id: string; status: AgentStatus }[],
            { merge: false }
        >();
    if (error) throw error;

    const statuses = new Map(data.map(({ id, status }) => [id, status]));
    return references.flatMap(({ nodeId, agentId }): AgentIssue[] => {
        const status = statuses.get(agentId);
        if (status === "Active") return [];
        return [
            status === undefined
                ? {
                      code: "agent_unavailable",
                      nodeId,
                      message:
                          "The agent selected for this node isn't available. Choose another one.",
                  }
                : {
                      code: "agent_inactive",
                      nodeId,
                      message:
                          "The agent selected for this node is inactive. Activate it or choose another one.",
                  },
        ];
    });
}

/** The definition always comes from the database, never from the caller. */
export async function preflightWorkflowRun(
    supabase: WorkflowsSupabaseClient,
    workflowId: string,
    expectedRevision: number,
): Promise<PreflightResult> {
    try {
        const userId = await getAuthenticatedUserId(supabase);
        const workflow = await getWorkflow(supabase, workflowId);
        if (!workflow) return fail("not_found");
        if (workflow.revision !== expectedRevision) return fail("conflict");

        const readiness = checkReadiness(workflow.definition, {
            allowApprovals: true,
        });
        if (!readiness.ready) {
            return { status: "not_ready", issues: readiness.issues };
        }

        const issues = await findAgentIssues(supabase, userId, readiness.nodes);
        if (issues.length > 0) return { status: "not_ready", issues };

        return {
            status: "ready",
            definition: workflow.definition,
            revision: workflow.revision,
        };
    } catch (error) {
        if (error instanceof WorkflowRepositoryError) {
            if (error.kind === "unauthenticated") {
                return fail("unauthenticated");
            }
            if (error.kind === "invalid_definition") {
                return {
                    status: "not_ready",
                    issues: [
                        {
                            code: "invalid_definition",
                            message: error.message,
                        },
                    ],
                };
            }
        } else {
            // Never names, definitions or provider messages.
            console.error("Workflow preflight failed (code: query_failed).");
        }
        return fail("error");
    }
}
