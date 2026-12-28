import { NextResponse, type NextRequest } from "next/server";
import { AIProviderError } from "@/lib/ai/errors";
import { getAIProvider } from "@/lib/ai";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import {
    agentModelOptions,
    type AgentConfiguration,
    type AgentResponseStyle,
} from "@/features/agents/agents-data";
import {
    deriveTaskDescription,
    type ExecutionUpdate,
} from "@/features/executions/executions-data";
import {
    createExecution,
    updateExecution,
    type ExecutionsSupabaseClient,
} from "@/features/executions/executions-repository";
import type {
    AIConversationMessage,
    AIProviderResult,
} from "@/lib/ai/types";

const MAX_PROMPT_LENGTH = 4_000;
const MAX_SYSTEM_INSTRUCTIONS_LENGTH = 8_000;
const MAX_REQUEST_SIZE = 65_536;
const MAX_CONTEXT_MESSAGES = 12;

type RequestBody = {
    prompt: string;
    agentId?: string;
    messages?: AIConversationMessage[];
};

type SavedAgent = {
    provider: string;
    model: string;
    configuration: unknown;
};

type ErrorDescriptor = {
    status: number;
    code: string;
    message: string;
};

type ActiveExecution = {
    id: string;
    startedAtMs: number;
    startedPerf: number;
};

function errorResponse(
    status: number,
    code: string,
    message: string,
    execution?: { executionId: string; historySaved: boolean },
) {
    return NextResponse.json(
        { data: null, error: { code, message, ...execution } },
        { status },
    );
}

/**
 * Writes the terminal state of an execution. Duration comes from the
 * monotonic clock; completed_at is derived from started_at plus that
 * duration so the database timestamp check can never fail on clock skew.
 * Returns false instead of throwing so callers can report the problem.
 */
async function finalizeExecution(
    supabase: ExecutionsSupabaseClient,
    userId: string,
    execution: ActiveExecution,
    update: Pick<ExecutionUpdate, "status" | "output" | "errorMessage" | "usage">,
) {
    const durationMs = Math.max(
        0,
        Math.round(performance.now() - execution.startedPerf),
    );

    try {
        await updateExecution(supabase, execution.id, userId, {
            ...update,
            completedAt: new Date(
                execution.startedAtMs + durationMs,
            ).toISOString(),
            durationMs,
        });
        return true;
    } catch {
        return false;
    }
}

async function failedResponse(
    supabase: ExecutionsSupabaseClient,
    userId: string,
    execution: ActiveExecution | null,
    failure: ErrorDescriptor,
) {
    if (!execution) {
        return errorResponse(failure.status, failure.code, failure.message);
    }

    // The message is one of this route's fixed, user-safe strings; raw SDK
    // errors are never persisted.
    const historySaved = await finalizeExecution(
        supabase,
        userId,
        execution,
        {
            status: "failed",
            errorMessage: `${failure.code}: ${failure.message}`,
        },
    );

    return errorResponse(failure.status, failure.code, failure.message, {
        executionId: execution.id,
        historySaved,
    });
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return (
        typeof value === "object" &&
        value !== null &&
        !Array.isArray(value)
    );
}

function isRequestBody(value: unknown): value is RequestBody {
    if (!isRecord(value)) return false;
    if (
        Object.keys(value).some(
            (key) => !["prompt", "agentId", "messages"].includes(key),
        ) ||
        typeof value.prompt !== "string"
    ) {
        return false;
    }

    if (
        value.agentId !== undefined &&
        (typeof value.agentId !== "string" ||
            !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
                value.agentId,
            ))
    ) {
        return false;
    }

    if (value.messages === undefined) return true;
    return (
        value.agentId !== undefined &&
        Array.isArray(value.messages) &&
        value.messages.length <= MAX_CONTEXT_MESSAGES &&
        value.messages.every(
            (message) =>
                isRecord(message) &&
                Object.keys(message).every((key) =>
                    ["role", "content"].includes(key),
                ) &&
                (message.role === "user" || message.role === "assistant") &&
                typeof message.content === "string" &&
                Boolean(message.content.trim()) &&
                message.content.length <= MAX_PROMPT_LENGTH,
        )
    );
}

function isAgentConfiguration(
    value: unknown,
): value is AgentConfiguration {
    if (!isRecord(value)) return false;
    const categories = [
        "Research",
        "Writing",
        "Support",
        "Development",
        "Analysis",
    ];
    const responseStyles: AgentResponseStyle[] = [
        "Concise",
        "Balanced",
        "Detailed",
    ];

    return (
        categories.includes(String(value.category)) &&
        typeof value.systemInstructions === "string" &&
        value.systemInstructions.trim().length > 0 &&
        value.systemInstructions.length <= MAX_SYSTEM_INSTRUCTIONS_LENGTH &&
        typeof value.temperature === "number" &&
        Number.isFinite(value.temperature) &&
        value.temperature >= 0 &&
        value.temperature <= 1 &&
        typeof value.maxOutputTokens === "number" &&
        Number.isInteger(value.maxOutputTokens) &&
        value.maxOutputTokens >= 1 &&
        value.maxOutputTokens <= 32_768 &&
        typeof value.responseStyle === "string" &&
        responseStyles.some(
            (responseStyle) => responseStyle === value.responseStyle,
        ) &&
        typeof value.structuredResponses === "boolean" &&
        typeof value.webResearch === "boolean" &&
        typeof value.conversationContext === "boolean"
    );
}

function isSupportedAgentModel(provider: string, model: string) {
    return Object.entries(agentModelOptions).some(
        ([supportedProvider, models]) =>
            provider === supportedProvider &&
            models.some((supportedModel) => model === supportedModel),
    );
}

function getGeminiModel(provider: string, model: string) {
    if (provider !== "Google") return null;
    switch (model) {
        case "Gemini 2.5 Pro":
            return "gemini-2.5-pro";
        case "Gemini 2.0 Flash":
            return "gemini-2.0-flash";
        default:
            return null;
    }
}

function getSystemInstruction(configuration: AgentConfiguration) {
    const responseStyleInstruction = {
        Concise: "Keep the response concise.",
        Balanced: "Balance clarity with useful detail.",
        Detailed: "Provide a detailed response with clear reasoning.",
    }[configuration.responseStyle];

    return `${configuration.systemInstructions.trim()}\n\n${responseStyleInstruction}`;
}

function describeProviderError(error: unknown): ErrorDescriptor {
    if (!(error instanceof AIProviderError)) {
        return {
            status: 502,
            code: "AI_PROVIDER_UNAVAILABLE",
            message: "The AI provider is temporarily unavailable.",
        };
    }

    switch (error.kind) {
        case "configuration":
            return {
                status: 502,
                code: "AI_PROVIDER_CONFIGURATION",
                message: "The AI provider is not configured correctly.",
            };
        case "empty_response":
        case "unavailable":
            return {
                status: 502,
                code: "AI_PROVIDER_UNAVAILABLE",
                message: "The AI provider is temporarily unavailable.",
            };
        case "rate_limit":
            return {
                status: 429,
                code: "AI_PROVIDER_RATE_LIMITED",
                message:
                    "The AI provider is receiving too many requests. Please try again later.",
            };
        case "timeout":
            return {
                status: 504,
                code: "AI_PROVIDER_TIMEOUT",
                message:
                    "The AI provider did not respond in time. Please try again.",
            };
    }
}

export async function POST(request: NextRequest) {
    let supabase;
    try {
        supabase = await createSupabaseServerClient();
    } catch {
        return errorResponse(
            503,
            "AUTH_UNAVAILABLE",
            "Authentication is temporarily unavailable.",
        );
    }

    let authResult;
    try {
        authResult = await supabase.auth.getUser();
    } catch {
        return errorResponse(
            503,
            "AUTH_UNAVAILABLE",
            "Authentication is temporarily unavailable.",
        );
    }

    if (authResult.error) {
        const status =
            authResult.error.status === 400 ||
            authResult.error.status === 401 ||
            authResult.error.status === 403
                ? 401
                : 503;
        return errorResponse(
            status,
            status === 401 ? "UNAUTHENTICATED" : "AUTH_UNAVAILABLE",
            status === 401
                ? "You must be signed in to use this endpoint."
                : "Authentication is temporarily unavailable.",
        );
    }

    if (!authResult.data.user) {
        return errorResponse(
            401,
            "UNAUTHENTICATED",
            "You must be signed in to use this endpoint.",
        );
    }

    const contentLength = Number(request.headers.get("content-length"));
    if (Number.isFinite(contentLength) && contentLength > MAX_REQUEST_SIZE) {
        return errorResponse(
            413,
            "REQUEST_TOO_LARGE",
            "The request body is too large.",
        );
    }

    let body: unknown;
    try {
        body = await request.json();
    } catch {
        return errorResponse(
            400,
            "INVALID_REQUEST",
            "Provide a valid JSON request body.",
        );
    }

    if (!isRequestBody(body)) {
        return errorResponse(
            400,
            "INVALID_REQUEST",
            "The request body must include a prompt and may only include an agent ID and conversation messages.",
        );
    }

    if (!body.prompt.trim()) {
        return errorResponse(
            400,
            "EMPTY_PROMPT",
            "The prompt cannot be empty.",
        );
    }

    if (body.prompt.length > MAX_PROMPT_LENGTH) {
        return errorResponse(
            413,
            "PROMPT_TOO_LONG",
            `The prompt must be ${MAX_PROMPT_LENGTH} characters or fewer.`,
        );
    }

    const userId = authResult.data.user.id;
    let savedAgent: SavedAgent | null = null;
    let agentConfiguration: AgentConfiguration | undefined;
    let execution: ActiveExecution | null = null;
    if (body.agentId) {
        let agentResult;
        try {
            agentResult = await supabase
                .from("agents")
                .select("provider,model,configuration")
                .eq("id", body.agentId)
                .eq("user_id", userId)
                .maybeSingle()
                .overrideTypes<SavedAgent | null, { merge: false }>();
        } catch {
            return errorResponse(
                503,
                "AGENT_UNAVAILABLE",
                "The selected agent configuration could not be loaded. Please try again.",
            );
        }

        if (agentResult.error) {
            return errorResponse(
                503,
                "AGENT_UNAVAILABLE",
                "The selected agent configuration could not be loaded. Please try again.",
            );
        }
        if (!agentResult.data) {
            return errorResponse(
                404,
                "AGENT_NOT_FOUND",
                "This agent is not available in your workspace.",
            );
        }
        savedAgent = agentResult.data;

        // The agent is resolved and owned by this user, so from here on the
        // run is recorded. If the record cannot be created, the provider is
        // never called.
        const startedAtMs = Date.now();
        const startedPerf = performance.now();
        try {
            const created = await createExecution(supabase, {
                agentId: body.agentId,
                userId,
                taskDescription: deriveTaskDescription(body.prompt),
                input: body.prompt,
                status: "running",
                startedAt: new Date(startedAtMs).toISOString(),
            });
            execution = { id: created.id, startedAtMs, startedPerf };
        } catch {
            return errorResponse(
                503,
                "EXECUTION_HISTORY_UNAVAILABLE",
                "Execution history could not be saved, so the agent was not run. Please try again.",
            );
        }

        if (
            !isSupportedAgentModel(savedAgent.provider, savedAgent.model)
        ) {
            return failedResponse(supabase, userId, execution, {
                status: 422,
                code: "UNSUPPORTED_AGENT_MODEL",
                message:
                    "This agent's saved provider or model is not supported.",
            });
        }
        if (!isAgentConfiguration(savedAgent.configuration)) {
            return failedResponse(supabase, userId, execution, {
                status: 422,
                code: "INVALID_AGENT_CONFIGURATION",
                message:
                    "This agent needs valid saved instructions and generation settings before it can run.",
            });
        }
        agentConfiguration = savedAgent.configuration;
    } else if (body.messages !== undefined) {
        return errorResponse(
            400,
            "INVALID_REQUEST",
            "Conversation messages require a saved agent ID.",
        );
    }

    let result: AIProviderResult;
    let providerName: string;
    try {
        const provider = getAIProvider();
        providerName = provider.name;
        const configuration = agentConfiguration;
        const model =
            provider.name === "gemini" && savedAgent
                ? getGeminiModel(savedAgent.provider, savedAgent.model)
                : undefined;
        if (provider.name === "gemini" && savedAgent && !model) {
            return await failedResponse(supabase, userId, execution, {
                status: 422,
                code: "UNSUPPORTED_AGENT_MODEL",
                message:
                    "The selected agent model is not supported by the configured AI provider.",
            });
        }
        result = await provider.generateResponse(body.prompt, {
            ...(model ? { model } : {}),
            ...(configuration
                ? {
                      systemInstruction: getSystemInstruction(configuration),
                      temperature: configuration.temperature,
                      maxOutputTokens: configuration.maxOutputTokens,
                      structuredResponses:
                          configuration.structuredResponses,
                      messages: configuration.conversationContext
                          ? (body.messages ?? [])
                          : [],
                  }
                : {}),
        });
    } catch (error) {
        return failedResponse(
            supabase,
            userId,
            execution,
            describeProviderError(error),
        );
    }

    // Requests without an agent ID have no owning agent, so they cannot be
    // stored in public.executions and are intentionally not recorded.
    let historySaved = false;
    let historyWarning: string | undefined;
    if (execution) {
        historySaved = await finalizeExecution(supabase, userId, execution, {
            status: "succeeded",
            output: result.text,
            usage: result.usage ?? null,
        });
        if (!historySaved) {
            historyWarning =
                "The response was generated, but this run could not be saved to execution history.";
        }
    }

    return NextResponse.json({
        data: {
            response: result.text,
            provider: providerName,
            // A row whose final update failed is still "running", so it is
            // not exposed as a usable execution ID.
            executionId: execution && historySaved ? execution.id : null,
            historySaved,
            ...(historyWarning ? { historyWarning } : {}),
        },
        error: null,
    });
}
