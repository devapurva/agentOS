import { NextResponse, type NextRequest } from "next/server";
import { AIProviderError } from "@/lib/ai/errors";
import { getAIProvider } from "@/lib/ai";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import {
    agentModelOptions,
    type AgentConfiguration,
    type AgentResponseStyle,
} from "@/features/agents/agents-data";
import type { AIConversationMessage } from "@/lib/ai/types";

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

function errorResponse(
    status: number,
    code: string,
    message: string,
) {
    return NextResponse.json(
        { data: null, error: { code, message } },
        { status },
    );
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

function getProviderErrorResponse(error: unknown) {
    if (!(error instanceof AIProviderError)) {
        return errorResponse(
            502,
            "AI_PROVIDER_UNAVAILABLE",
            "The AI provider is temporarily unavailable.",
        );
    }

    switch (error.kind) {
        case "configuration":
            return errorResponse(
                502,
                "AI_PROVIDER_CONFIGURATION",
                "The AI provider is not configured correctly.",
            );
        case "empty_response":
        case "unavailable":
            return errorResponse(
                502,
                "AI_PROVIDER_UNAVAILABLE",
                "The AI provider is temporarily unavailable.",
            );
        case "rate_limit":
            return errorResponse(
                429,
                "AI_PROVIDER_RATE_LIMITED",
                "The AI provider is receiving too many requests. Please try again later.",
            );
        case "timeout":
            return errorResponse(
                504,
                "AI_PROVIDER_TIMEOUT",
                "The AI provider did not respond in time. Please try again.",
            );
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

    let savedAgent: SavedAgent | null = null;
    let agentConfiguration: AgentConfiguration | undefined;
    if (body.agentId) {
        let agentResult;
        try {
            agentResult = await supabase
                .from("agents")
                .select("provider,model,configuration")
                .eq("id", body.agentId)
                .eq("user_id", authResult.data.user.id)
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
        if (
            !isSupportedAgentModel(savedAgent.provider, savedAgent.model)
        ) {
            return errorResponse(
                422,
                "UNSUPPORTED_AGENT_MODEL",
                "This agent's saved provider or model is not supported.",
            );
        }
        if (!isAgentConfiguration(savedAgent.configuration)) {
            return errorResponse(
                422,
                "INVALID_AGENT_CONFIGURATION",
                "This agent needs valid saved instructions and generation settings before it can run.",
            );
        }
        agentConfiguration = savedAgent.configuration;
    } else if (body.messages !== undefined) {
        return errorResponse(
            400,
            "INVALID_REQUEST",
            "Conversation messages require a saved agent ID.",
        );
    }

    try {
        const provider = getAIProvider();
        const configuration = agentConfiguration;
        const model =
            provider.name === "gemini" && savedAgent
                ? getGeminiModel(savedAgent.provider, savedAgent.model)
                : undefined;
        if (provider.name === "gemini" && savedAgent && !model) {
            return errorResponse(
                422,
                "UNSUPPORTED_AGENT_MODEL",
                "The selected agent model is not supported by the configured AI provider.",
            );
        }
        const response = await provider.generateResponse(body.prompt, {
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
        return NextResponse.json({
            data: { response, provider: provider.name },
            error: null,
        });
    } catch (error) {
        return getProviderErrorResponse(error);
    }
}
