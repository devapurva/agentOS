import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";

vi.mock("server-only", () => ({}));

import type { WorkflowEvent } from "@/features/workflows/engine/events";
import { replayEvents } from "@/features/workflows/engine/replay";
import { runWorkflow } from "@/features/workflows/engine/run-workflow";
import {
    AGENT_ID,
    configured,
    definition,
    edge,
    linear,
    node,
} from "@/features/workflows/engine/test-helpers";
import { runSimulatedTool } from "@/features/workflows/engine/tools";
import {
    ENGINE_MAX_TEXT_LENGTH,
    NodeExecutionError,
} from "@/features/workflows/engine/types";
import type { WorkflowsSupabaseClient } from "@/features/workflows/workflows-repository";
import {
    createAgentHandler,
    createAgentWorkflowHandlers,
} from "@/features/workflows/workflows-run-agent-handler";
import { AIProviderError, type AIProviderErrorKind } from "@/lib/ai/errors";
import type {
    AIProvider,
    AIProviderOptions,
    AIProviderResult,
} from "@/lib/ai/types";

const USER_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_USER_ID = "22222222-2222-4222-8222-222222222222";

const validConfiguration = {
    category: "Support",
    systemInstructions: "You answer politely.",
    temperature: 0.4,
    maxOutputTokens: 512,
    responseStyle: "Concise",
    structuredResponses: false,
    webResearch: false,
    conversationContext: true,
};

type AgentRow = {
    id: string;
    user_id: string;
    status: string;
    provider: string;
    model: string;
    configuration: unknown;
};

const agentRow = (override: Partial<AgentRow> = {}): AgentRow => ({
    id: AGENT_ID,
    user_id: USER_ID,
    status: "Active",
    provider: "Google",
    model: "Gemini 2.0 Flash",
    configuration: validConfiguration,
    ...override,
});

/**
 * Just enough of the Supabase query builder for the handler's one query, over
 * an in-memory agents table, so that the filters it sends decide the answer.
 */
const store = {
    agents: [] as AgentRow[],
    queries: [] as { filters: Record<string, unknown>; columns: string }[],
    error: null as unknown,
    throwOnQuery: null as unknown,
    onQuery: null as null | (() => void),
};

function fakeSupabase() {
    return {
        from(table: string) {
            expect(table).toBe("agents");
            const filters: Record<string, unknown> = {};
            let columns = "";
            let signal: AbortSignal | undefined;
            const builder = {
                select(value: string) {
                    columns = value;
                    return builder;
                },
                eq(column: string, value: unknown) {
                    filters[column] = value;
                    return builder;
                },
                abortSignal(value: AbortSignal) {
                    signal = value;
                    return builder;
                },
                maybeSingle: () => builder,
                overrideTypes: () => builder,
                then(
                    resolve: (value: unknown) => unknown,
                    reject: (reason: unknown) => unknown,
                ) {
                    return (async () => {
                        store.queries.push({ filters, columns });
                        store.onQuery?.();
                        if (store.throwOnQuery) throw store.throwOnQuery;
                        if (store.error) return { data: null, error: store.error };
                        const data =
                            store.agents.find((row) =>
                                Object.entries(filters).every(
                                    ([column, value]) =>
                                        row[column as keyof AgentRow] === value,
                                ),
                            ) ?? null;
                        void signal;
                        return {
                            data: data && {
                                id: data.id,
                                status: data.status,
                                provider: data.provider,
                                model: data.model,
                                configuration: data.configuration,
                            },
                            error: null,
                        };
                    })().then(resolve, reject);
                },
            };
            return builder;
        },
    } as unknown as WorkflowsSupabaseClient;
}

function mockProvider(
    generate: (
        prompt: string,
        options?: AIProviderOptions,
    ) => Promise<AIProviderResult> = async (prompt) => ({
        text: `Reply to: ${prompt}`,
        usage: { inputTokens: 1, outputTokens: 2, totalTokens: 3 },
    }),
    name: AIProvider["name"] = "mock",
) {
    const generateResponse = vi.fn(generate);
    return { name, generateResponse } satisfies AIProvider;
}

const request = (input = "hello", agentId = AGENT_ID) => ({
    runId: "run-1",
    nodeId: "ai",
    input,
    config: { agentId },
});

function handlerFor(provider: AIProvider, userId = USER_ID) {
    return createAgentHandler({
        supabase: fakeSupabase(),
        userId,
        getProvider: () => provider,
    });
}

const live = () => ({ signal: new AbortController().signal });

async function failureOf(promise: Promise<unknown>) {
    try {
        await promise;
    } catch (error) {
        expect(error).toBeInstanceOf(NodeExecutionError);
        const { code, message } = error as NodeExecutionError;
        return { code, message };
    }
    throw new Error("Expected the handler to fail.");
}

beforeEach(() => {
    store.agents = [agentRow()];
    store.queries = [];
    store.error = null;
    store.throwOnQuery = null;
    store.onQuery = null;
    vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => vi.restoreAllMocks());

describe("agent ownership and status", () => {
    it("runs a valid active agent and returns its output and usage", async () => {
        const provider = mockProvider();

        const result = await handlerFor(provider)(request("hi"), live());

        expect(result).toEqual({
            output: "Reply to: hi",
            usage: { inputTokens: 1, outputTokens: 2, totalTokens: 3 },
        });
        expect(provider.generateResponse).toHaveBeenCalledTimes(1);
    });

    it("scopes every lookup to the authenticated user", async () => {
        await handlerFor(mockProvider())(request(), live());

        expect(store.queries).toEqual([
            {
                columns: "id,status,provider,model,configuration",
                filters: { id: AGENT_ID, user_id: USER_ID },
            },
        ]);
    });

    it("looks an upper-case agent ID up as the database stores it", async () => {
        await handlerFor(mockProvider())(
            request("hi", AGENT_ID.toUpperCase()),
            live(),
        );

        expect(store.queries[0].filters.id).toBe(AGENT_ID);
    });

    it("fails for an agent that does not exist, without calling the provider", async () => {
        store.agents = [];
        const provider = mockProvider();

        expect(await failureOf(handlerFor(provider)(request(), live()))).toEqual({
            code: "AGENT_NOT_FOUND",
            message: "The agent selected for this node isn't available.",
        });
        expect(provider.generateResponse).not.toHaveBeenCalled();
    });

    it("answers for another user's agent exactly as for a missing one", async () => {
        const provider = mockProvider();
        const missing = await (async () => {
            store.agents = [];
            return failureOf(handlerFor(provider)(request(), live()));
        })();
        store.agents = [agentRow({ user_id: OTHER_USER_ID })];

        const foreign = await failureOf(handlerFor(provider)(request(), live()));

        expect(foreign).toEqual(missing);
        expect(provider.generateResponse).not.toHaveBeenCalled();
    });

    it("fails for an inactive agent, without calling the provider", async () => {
        store.agents = [agentRow({ status: "Inactive" })];
        const provider = mockProvider();

        expect(await failureOf(handlerFor(provider)(request(), live()))).toEqual({
            code: "AGENT_INACTIVE",
            message: "The agent selected for this node is inactive.",
        });
        expect(provider.generateResponse).not.toHaveBeenCalled();
    });

    it.each(["", "active", "Archived", null])(
        "treats the status %j as not active",
        async (status) => {
            store.agents = [agentRow({ status: status as string })];
            const provider = mockProvider();

            expect(
                (await failureOf(handlerFor(provider)(request(), live()))).code,
            ).toBe("AGENT_INACTIVE");
            expect(provider.generateResponse).not.toHaveBeenCalled();
        },
    );

    it("resolves the agent again for every node, not once per run", async () => {
        const handler = handlerFor(mockProvider());

        await handler(request("one"), live());
        await handler(request("two"), live());

        expect(store.queries).toHaveLength(2);
    });

    it("reads the status after the lookup and never from an earlier answer", async () => {
        const provider = mockProvider();
        const handler = handlerFor(provider);
        await handler(request("one"), live());

        // Deactivated after the preflight and the first node.
        store.agents = [agentRow({ status: "Inactive" })];

        expect((await failureOf(handler(request("two"), live()))).code).toBe(
            "AGENT_INACTIVE",
        );
        expect(provider.generateResponse).toHaveBeenCalledTimes(1);
    });

    it("maps a failed lookup to a retryable code that hides the database error", async () => {
        store.error = { message: "connection to db.internal:5432 refused" };

        const failure = await failureOf(
            handlerFor(mockProvider())(request(), live()),
        );

        expect(failure.code).toBe("AGENT_LOOKUP_FAILED");
        expect(failure.message).not.toContain("internal");
    });

    it("maps a thrown lookup the same way", async () => {
        store.throwOnQuery = new Error("fetch failed: secret-host");

        const failure = await failureOf(
            handlerFor(mockProvider())(request(), live()),
        );

        expect(failure).toMatchObject({ code: "AGENT_LOOKUP_FAILED" });
        expect(failure.message).not.toContain("secret-host");
    });

    it.each([
        ["an unsupported provider", { provider: "Nobody" }, "AGENT_MODEL_UNSUPPORTED"],
        ["an unsupported model", { model: "Gemini 9" }, "AGENT_MODEL_UNSUPPORTED"],
        ["no configuration", { configuration: null }, "AGENT_CONFIG_INVALID"],
        [
            "empty instructions",
            { configuration: { ...validConfiguration, systemInstructions: " " } },
            "AGENT_CONFIG_INVALID",
        ],
        [
            "an out-of-range temperature",
            { configuration: { ...validConfiguration, temperature: 7 } },
            "AGENT_CONFIG_INVALID",
        ],
    ])("refuses an agent with %s", async (_name, override, code) => {
        store.agents = [agentRow(override)];
        const provider = mockProvider();

        expect(
            (await failureOf(handlerFor(provider)(request(), live()))).code,
        ).toBe(code);
        expect(provider.generateResponse).not.toHaveBeenCalled();
    });
});

describe("the provider request", () => {
    it("sends the node input and the agent's saved settings, with the signal", async () => {
        const provider = mockProvider();
        const controller = new AbortController();

        await handlerFor(provider)(request("the prompt"), {
            signal: controller.signal,
        });

        const [prompt, options] = provider.generateResponse.mock.calls[0];
        expect(prompt).toBe("the prompt");
        expect(options).toMatchObject({
            temperature: 0.4,
            maxOutputTokens: 512,
            structuredResponses: false,
            messages: [],
            signal: controller.signal,
        });
        expect(options?.systemInstruction).toContain("You answer politely.");
        expect(options?.systemInstruction).toContain(
            "Keep the response concise.",
        );
        // The mock provider is told no model.
        expect(options && "model" in options).toBe(false);
    });

    it("maps the saved model for Gemini", async () => {
        const provider = mockProvider(undefined, "gemini");

        await handlerFor(provider)(request(), live());

        expect(provider.generateResponse.mock.calls[0][1]?.model).toBe(
            "gemini-2.0-flash",
        );
    });

    it("refuses a Gemini run for an agent whose model Gemini cannot serve", async () => {
        store.agents = [
            agentRow({ provider: "OpenAI", model: "GPT-4.1" }),
        ];
        const provider = mockProvider(undefined, "gemini");

        expect(
            (await failureOf(handlerFor(provider)(request(), live()))).code,
        ).toBe("AGENT_MODEL_UNSUPPORTED");
        expect(provider.generateResponse).not.toHaveBeenCalled();
    });

    it("never writes to the executions analytics table", async () => {
        const supabase = fakeSupabase();
        const from = vi.spyOn(supabase, "from");
        const handler = createAgentHandler({
            supabase,
            userId: USER_ID,
            getProvider: () => mockProvider(),
        });

        await handler(request(), live());

        expect(from.mock.calls.map(([table]) => table)).toEqual(["agents"]);
    });

    it.each<[AIProviderErrorKind, string]>([
        ["configuration", "PROVIDER_CONFIGURATION"],
        ["empty_response", "PROVIDER_EMPTY_RESPONSE"],
        ["rate_limit", "PROVIDER_RATE_LIMITED"],
        ["timeout", "PROVIDER_TIMEOUT"],
        ["unavailable", "PROVIDER_UNAVAILABLE"],
    ])("maps a provider failure of kind %s to %s", async (kind, code) => {
        const provider = mockProvider(async () => {
            throw new AIProviderError(kind);
        });

        expect(
            (await failureOf(handlerFor(provider)(request(), live()))).code,
        ).toBe(code);
    });

    it("hides a raw provider exception", async () => {
        const provider = mockProvider(async () => {
            throw new Error("401 key=AIzaSECRETSECRETSECRETSECRET prompt=hello");
        });

        const failure = await failureOf(handlerFor(provider)(request(), live()));

        expect(failure.code).toBe("PROVIDER_UNAVAILABLE");
        expect(JSON.stringify(failure)).not.toMatch(/AIza|prompt=|401/);
    });

    it("hides a provider that cannot be created", async () => {
        const handler = createAgentHandler({
            supabase: fakeSupabase(),
            userId: USER_ID,
            getProvider: () => {
                throw new AIProviderError("configuration");
            },
        });

        expect((await failureOf(handler(request(), live()))).code).toBe(
            "PROVIDER_CONFIGURATION",
        );
    });

    it("logs codes only", async () => {
        const provider = mockProvider(async () => {
            throw new Error("AIzaSECRET hello");
        });
        await failureOf(handlerFor(provider)(request("hello"), live()));

        const logged = JSON.stringify(vi.mocked(console.error).mock.calls);
        expect(logged).toContain("PROVIDER_UNAVAILABLE");
        expect(logged).not.toMatch(/AIzaSECRET|hello/);
    });
});

describe("cancellation", () => {
    it("makes no query and no request when already aborted", async () => {
        const provider = mockProvider();
        const controller = new AbortController();
        controller.abort();

        expect(
            (
                await failureOf(
                    handlerFor(provider)(request(), { signal: controller.signal }),
                )
            ).code,
        ).toBe("RUN_CANCELLED");
        expect(store.queries).toHaveLength(0);
        expect(provider.generateResponse).not.toHaveBeenCalled();
    });

    it("makes no request when aborted during the agent lookup", async () => {
        const provider = mockProvider();
        const controller = new AbortController();
        store.onQuery = () => controller.abort();

        expect(
            (
                await failureOf(
                    handlerFor(provider)(request(), { signal: controller.signal }),
                )
            ).code,
        ).toBe("RUN_CANCELLED");
        expect(provider.generateResponse).not.toHaveBeenCalled();
    });

    it("passes an abort during the request through as a cancellation", async () => {
        const controller = new AbortController();
        const provider = mockProvider(
            (_prompt, options) =>
                new Promise((_resolve, reject) =>
                    options?.signal?.addEventListener("abort", () =>
                        reject(new AIProviderError("cancelled")),
                    ),
                ),
        );

        const pending = failureOf(
            handlerFor(provider)(request(), { signal: controller.signal }),
        );
        await vi.waitFor(() =>
            expect(provider.generateResponse).toHaveBeenCalled(),
        );
        controller.abort();

        expect((await pending).code).toBe("RUN_CANCELLED");
    });

    it("prefers the workflow's abort over a provider timeout", async () => {
        const controller = new AbortController();
        const provider = mockProvider(async () => {
            controller.abort();
            throw new AIProviderError("timeout");
        });

        expect(
            (
                await failureOf(
                    handlerFor(provider)(request(), { signal: controller.signal }),
                )
            ).code,
        ).toBe("RUN_CANCELLED");
    });

    it("keeps a provider's own timeout distinct from a cancellation", async () => {
        const provider = mockProvider(async () => {
            throw new AIProviderError("timeout");
        });

        expect(
            (await failureOf(handlerFor(provider)(request(), live()))).code,
        ).toBe("PROVIDER_TIMEOUT");
    });
});

describe("output validation", () => {
    it.each([
        ["too long", "x".repeat(ENGINE_MAX_TEXT_LENGTH + 1), "OUTPUT_TOO_LARGE"],
        ["a lone surrogate", "bad \ud800", "INVALID_OUTPUT"],
        ["a NUL character", "bad \u0000", "INVALID_OUTPUT"],
        ["empty", "", "PROVIDER_EMPTY_RESPONSE"],
    ])("fails an output that is %s", async (_name, text, code) => {
        const provider = mockProvider(async () => ({ text }));

        expect(
            (await failureOf(handlerFor(provider)(request(), live()))).code,
        ).toBe(code);
    });

    it("accepts an output of exactly the limit, and valid Unicode", async () => {
        for (const text of [
            "x".repeat(ENGINE_MAX_TEXT_LENGTH),
            "😀 e\u0301 漢",
        ]) {
            const provider = mockProvider(async () => ({ text }));
            expect(
                (await handlerFor(provider)(request(), live())).output,
            ).toBe(text);
        }
    });

    it("reports missing usage as null", async () => {
        const provider = mockProvider(async () => ({ text: "ok" }));

        expect(await handlerFor(provider)(request(), live())).toEqual({
            output: "ok",
            usage: null,
        });
    });
});

describe("inside the engine", () => {
    async function run(
        handlers: ReturnType<typeof createAgentWorkflowHandlers>,
        shape = linear,
        input = "hi",
    ) {
        const events: WorkflowEvent[] = [];
        const result = await runWorkflow({
            runId: "run-1",
            definition: shape,
            input,
            handlers,
            now: () => new Date(0),
            onEvent: (event) => {
                events.push(event);
            },
        });
        return { result, events };
    }

    const handlersFor = (provider: AIProvider) =>
        createAgentWorkflowHandlers({
            supabase: fakeSupabase(),
            userId: USER_ID,
            getProvider: () => provider,
        });

    it("runs agent then simulated tool, and replays", async () => {
        const { result, events } = await run(handlersFor(mockProvider()));

        expect(result).toMatchObject({
            status: "succeeded",
            outputs: [{ nodeId: "out", output: "REPLY TO: HI" }],
        });
        expect(replayEvents(events).status).toBe("succeeded");
    });

    it("records an inactive agent as a stable, bounded failure", async () => {
        store.agents = [agentRow({ status: "Inactive" })];
        const provider = mockProvider();

        const { result, events } = await run(handlersFor(provider));

        expect(result).toMatchObject({
            status: "failed",
            failure: { nodeId: "ai", error: { code: "AGENT_INACTIVE" } },
        });
        expect(provider.generateResponse).not.toHaveBeenCalled();
        expect(replayEvents(events).status).toBe("failed");
    });

    it("records a provider timeout without its details", async () => {
        const provider = mockProvider(async () => {
            throw new AIProviderError("timeout");
        });

        const { result } = await run(handlersFor(provider));

        expect(result).toMatchObject({
            failure: { error: { code: "PROVIDER_TIMEOUT" } },
        });
    });

    it("lets the run's abort win over a handler that is still working", async () => {
        const controller = new AbortController();
        const provider = mockProvider(
            () => new Promise<AIProviderResult>(() => {}),
        );
        const events: WorkflowEvent[] = [];

        const running = runWorkflow({
            runId: "run-1",
            definition: linear,
            input: "hi",
            handlers: handlersFor(provider),
            signal: controller.signal,
            now: () => new Date(0),
            onEvent: (event) => {
                events.push(event);
            },
        });
        await vi.waitFor(() =>
            expect(provider.generateResponse).toHaveBeenCalled(),
        );
        controller.abort();

        expect(await running).toMatchObject({
            status: "failed",
            failure: { error: { code: "RUN_CANCELLED" } },
        });
    });

    it("stops at an agent that was deactivated between two nodes", async () => {
        const twoAgents = configured(
            definition(
                [
                    node("in", "input"),
                    node("a1", "agent"),
                    node("a2", "agent"),
                    node("out", "output"),
                ],
                [edge("in", "a1"), edge("a1", "a2"), edge("a2", "out")],
            ),
            { a1: { agentId: AGENT_ID }, a2: { agentId: AGENT_ID } },
        );
        const provider = mockProvider(async (prompt) => {
            // Deactivated while the first node was running.
            store.agents = [agentRow({ status: "Inactive" })];
            return { text: `1:${prompt}` };
        });

        const { result } = await run(handlersFor(provider), twoAgents);

        expect(result).toMatchObject({
            status: "failed",
            failure: { nodeId: "a2", error: { code: "AGENT_INACTIVE" } },
        });
        expect(provider.generateResponse).toHaveBeenCalledTimes(1);
    });

    it("leaves the simulated tools exactly as they are", () => {
        expect(
            createAgentWorkflowHandlers({
                supabase: fakeSupabase(),
                userId: USER_ID,
            }).tool,
        ).toBe(runSimulatedTool);
    });
});
