import { describe, expect, it, vi } from "vitest";
import {
    createWorkflowAction,
    deleteWorkflowAction,
    saveWorkflowAction,
} from "@/features/workflows/workflows-actions";
import { WorkflowRepositoryError } from "@/features/workflows/workflows-repository";
import { UNSUPPORTED_TEXT_MESSAGE } from "@/features/workflows/workflows-schema";
import { createSupabaseServerClient } from "@/lib/supabase/server";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ refresh: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({
    createSupabaseServerClient: vi.fn(),
}));
const repository = vi.hoisted(() => ({ deleteWorkflow: vi.fn() }));
vi.mock("@/features/workflows/workflows-repository", async (original) => ({
    ...(await original<
        typeof import("@/features/workflows/workflows-repository")
    >()),
    deleteWorkflow: repository.deleteWorkflow,
}));

describe("workflow action input errors", () => {
    it("explains unsupported characters without reaching the database", async () => {
        const unsupported = {
            status: "error",
            message: UNSUPPORTED_TEXT_MESSAGE,
        };

        expect(
            await createWorkflowAction({ name: "a\u0000", description: "" }),
        ).toEqual(unsupported);
        expect(
            await saveWorkflowAction({
                id: "e1111111-1111-4111-8111-111111111111",
                revision: 1,
                definition: {
                    schemaVersion: 1,
                    nodes: [
                        {
                            id: "a",
                            type: "agent",
                            position: { x: 0, y: 0 },
                            data: { label: "a\ud800" },
                        },
                    ],
                    edges: [],
                },
            }),
        ).toEqual(unsupported);
        expect(createSupabaseServerClient).not.toHaveBeenCalled();
    });

    it("keeps the general message for other invalid input", async () => {
        expect(
            await createWorkflowAction({ name: " ", description: "" }),
        ).toEqual({
            status: "error",
            message: "Enter a valid name and description.",
        });
    });
});

describe("deleteWorkflowAction", () => {
    const id = "e1111111-1111-4111-8111-111111111111";

    it("explains that a workflow with a run in progress or paused can't be deleted", async () => {
        repository.deleteWorkflow.mockRejectedValue(
            new WorkflowRepositoryError(
                "has_active_runs",
                "The workflow has runs that have not ended.",
            ),
        );

        const result = await deleteWorkflowAction(id);

        expect(result).toEqual({
            status: "error",
            message: expect.stringMatching(/in progress or paused/),
        });
        // Something the user can act on, and nothing from the database.
        expect(JSON.stringify(result)).not.toMatch(/23503|runs that have not ended/);
    });

    it("keeps the messages for a session that expired and for any other failure", async () => {
        repository.deleteWorkflow.mockRejectedValueOnce(
            new WorkflowRepositoryError("unauthenticated", "x"),
        );
        expect(await deleteWorkflowAction(id)).toEqual({
            status: "error",
            message: "Your session has expired. Sign in again to continue.",
        });

        repository.deleteWorkflow.mockRejectedValueOnce(
            new WorkflowRepositoryError("query_failed", "secret"),
        );
        expect(await deleteWorkflowAction(id)).toEqual({
            status: "error",
            message: "The workflow could not be deleted. Please try again.",
        });
    });

    it("treats a workflow that is already gone as deleted", async () => {
        repository.deleteWorkflow.mockResolvedValue(false);
        expect(await deleteWorkflowAction(id)).toEqual({ status: "deleted" });
    });
});
