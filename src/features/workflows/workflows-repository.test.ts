import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { createEmptyDefinition } from "@/features/workflows/workflows-data";
import {
    WorkflowRepositoryError,
    createWorkflow,
    deleteWorkflow,
    getWorkflow,
    listWorkflows,
    updateWorkflow,
    type WorkflowsSupabaseClient,
} from "@/features/workflows/workflows-repository";

const USER_ID = "11111111-1111-4111-8111-111111111111";
const ID = "e1111111-1111-4111-8111-111111111111";

type Call = { method: string; args: unknown[] };
type Result = { data: unknown; error: unknown };

/** Chainable, thenable stand-in; each query takes the next queued result. */
function createClient(
    results: Result[],
    auth: () => Promise<unknown> = async () => ({
        data: { user: { id: USER_ID } },
        error: null,
    }),
) {
    const queries: Call[][] = [];
    const client = {
        auth: { getUser: vi.fn(auth) },
        from: (table: string) => {
            const calls: Call[] = [{ method: "from", args: [table] }];
            const result = results[queries.length];
            queries.push(calls);
            const builder: Record<string, unknown> = {
                then: (resolve: (value: Result) => unknown) =>
                    Promise.resolve(result).then(resolve),
            };
            for (const method of [
                "select",
                "insert",
                "update",
                "delete",
                "eq",
                "order",
                "single",
                "maybeSingle",
                "overrideTypes",
            ]) {
                builder[method] = (...args: unknown[]) => {
                    calls.push({ method, args });
                    return builder;
                };
            }
            return builder;
        },
    } as unknown as WorkflowsSupabaseClient;
    return { client, queries };
}

const ok = (data: unknown): Result => ({ data, error: null });
const argsOf = (calls: Call[], method: string) =>
    calls.filter((call) => call.method === method).map((call) => call.args);

const row = {
    id: ID,
    name: "Triage",
    description: "",
    updated_at: "2026-12-29T10:00:00.000Z",
    definition: createEmptyDefinition(),
    revision: 2,
};
const save = { id: ID, revision: 2, definition: createEmptyDefinition() };

beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
    vi.restoreAllMocks();
});

describe("ownership", () => {
    it.each<
        [string, (client: WorkflowsSupabaseClient) => Promise<unknown>, Result]
    >([
        ["list", (client) => listWorkflows(client), ok([])],
        ["get", (client) => getWorkflow(client, ID), ok(null)],
        ["update", (client) => updateWorkflow(client, save), ok({ revision: 3 })],
        ["delete", (client) => deleteWorkflow(client, ID), ok({ id: ID })],
    ])("filters %s by the session user", async (_name, run, result) => {
        const { client, queries } = createClient([result]);
        await run(client);
        expect(argsOf(queries[0], "eq")).toContainEqual(["user_id", USER_ID]);
    });

    it("creates workflows for the session user", async () => {
        const { client, queries } = createClient([ok({ id: ID })]);
        await expect(
            createWorkflow(client, { name: "Triage", description: "d" }),
        ).resolves.toBe(ID);
        expect(argsOf(queries[0], "insert")).toEqual([
            [
                {
                    user_id: USER_ID,
                    name: "Triage",
                    description: "d",
                    definition: createEmptyDefinition(),
                },
            ],
        ]);
    });

    it("runs no query without a session", async () => {
        const { client, queries } = createClient([], async () => ({
            data: { user: null },
            error: { status: 401 },
        }));
        await expect(updateWorkflow(client, save)).rejects.toMatchObject({
            kind: "unauthenticated",
        });
        expect(queries).toHaveLength(0);
    });
});

describe("getWorkflow", () => {
    it("maps a row", async () => {
        const { client } = createClient([ok(row)]);
        await expect(getWorkflow(client, ID)).resolves.toEqual({
            id: ID,
            name: "Triage",
            description: "",
            updatedAt: row.updated_at,
            definition: createEmptyDefinition(),
            revision: 2,
        });
    });

    it("returns null for missing rows and malformed IDs", async () => {
        const { client, queries } = createClient([ok(null)]);
        await expect(getWorkflow(client, "not-an-id")).resolves.toBeNull();
        expect(queries).toHaveLength(0);
        await expect(getWorkflow(client, ID)).resolves.toBeNull();
    });

    it("rejects a malformed stored definition", async () => {
        const { client } = createClient([
            ok({ ...row, definition: { schemaVersion: 1, nodes: "x" } }),
        ]);
        await expect(getWorkflow(client, ID)).rejects.toMatchObject({
            kind: "invalid_definition",
        });
    });
});

describe("updateWorkflow", () => {
    it("matches the loaded revision and increments it", async () => {
        const { client, queries } = createClient([ok({ revision: 3 })]);
        await expect(updateWorkflow(client, save)).resolves.toEqual({
            status: "updated",
            revision: 3,
        });
        expect(argsOf(queries[0], "update")).toEqual([
            [{ definition: save.definition, revision: 3 }],
        ]);
        expect(argsOf(queries[0], "eq")).toEqual([
            ["id", ID],
            ["user_id", USER_ID],
            ["revision", 2],
        ]);
    });

    it("reports a conflict when the workflow has moved on", async () => {
        const { client } = createClient([ok(null), ok({ id: ID })]);
        await expect(updateWorkflow(client, save)).resolves.toEqual({
            status: "conflict",
        });
    });

    it("reports a missing workflow separately", async () => {
        const { client, queries } = createClient([ok(null), ok(null)]);
        await expect(updateWorkflow(client, save)).resolves.toEqual({
            status: "not_found",
        });
        expect(argsOf(queries[1], "eq")).toContainEqual(["user_id", USER_ID]);
    });
});

it("reports whether anything was deleted", async () => {
    await expect(
        deleteWorkflow(createClient([ok({ id: ID })]).client, ID),
    ).resolves.toBe(true);
    await expect(
        deleteWorkflow(createClient([ok(null)]).client, ID),
    ).resolves.toBe(false);
});

it("hides database errors and logs only their code", async () => {
    const { client } = createClient([
        { data: null, error: { code: "42P01", message: "secret detail" } },
    ]);
    const error = await listWorkflows(client).catch((reason) => reason);
    expect(error).toBeInstanceOf(WorkflowRepositoryError);
    expect(error.kind).toBe("query_failed");
    expect(error.message).not.toContain("secret");
    expect(console.error).toHaveBeenCalledWith(
        "Workflow list failed (code: 42P01).",
    );
});

describe("deleting a workflow that has a run that has not ended", () => {
    const refused = {
        data: null,
        error: {
            code: "23503",
            message: "The workflow has runs that have not ended.",
        },
    };

    it("reports has_active_runs, without the database's message or a log line", async () => {
        const error = await deleteWorkflow(createClient([refused]).client, ID).catch(
            (reason) => reason,
        );

        expect(error).toBeInstanceOf(WorkflowRepositoryError);
        expect(error.kind).toBe("has_active_runs");
        expect(console.error).not.toHaveBeenCalled();
    });

    it("leaves any other foreign key violation as a failed query", async () => {
        const other = {
            data: null,
            error: { code: "23503", message: "violates foreign key secret_table" },
        };
        const error = await deleteWorkflow(createClient([other]).client, ID).catch(
            (reason) => reason,
        );

        expect(error.kind).toBe("query_failed");
        expect(error.message).not.toContain("secret");
        expect(console.error).toHaveBeenCalledWith("Workflow delete failed (code: 23503).");
    });
});
