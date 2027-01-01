import { describe, expect, it, vi } from "vitest";
import {
    createWorkflowAction,
    saveWorkflowAction,
} from "@/features/workflows/workflows-actions";
import { UNSUPPORTED_TEXT_MESSAGE } from "@/features/workflows/workflows-schema";
import { createSupabaseServerClient } from "@/lib/supabase/server";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ refresh: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({
    createSupabaseServerClient: vi.fn(),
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
