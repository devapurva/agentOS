/**
 * What it takes to run a saved agent against a provider: validating what the
 * database returned, and turning it into provider options. Shared by the
 * single-agent route and the workflow agent handler so that both apply the
 * same rules. Pure: it reads and writes nothing.
 */
import {
    agentModelOptions,
    type AgentConfiguration,
    type AgentResponseStyle,
} from "@/features/agents/agents-data";

export const MAX_SYSTEM_INSTRUCTIONS_LENGTH = 8_000;

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isAgentConfiguration(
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

export function isSupportedAgentModel(provider: string, model: string) {
    return Object.entries(agentModelOptions).some(
        ([supportedProvider, models]) =>
            provider === supportedProvider &&
            models.some((supportedModel) => model === supportedModel),
    );
}

export function getGeminiModel(provider: string, model: string) {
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

export function getSystemInstruction(configuration: AgentConfiguration) {
    const responseStyleInstruction = {
        Concise: "Keep the response concise.",
        Balanced: "Balance clarity with useful detail.",
        Detailed: "Provide a detailed response with clear reasoning.",
    }[configuration.responseStyle];

    return `${configuration.systemInstructions.trim()}\n\n${responseStyleInstruction}`;
}
