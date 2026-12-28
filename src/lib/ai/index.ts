import "server-only";

import { AIProviderError } from "@/lib/ai/errors";
import { GeminiAIProvider } from "@/lib/ai/providers/gemini-provider";
import { MockAIProvider } from "@/lib/ai/providers/mock-provider";

export function getAIProvider() {
    const configuredProvider = process.env.AI_PROVIDER?.trim().toLowerCase();

    if (!configuredProvider || configuredProvider === "mock") {
        return new MockAIProvider();
    }

    if (configuredProvider === "gemini") {
        const apiKey = process.env.GEMINI_API_KEY;
        if (!apiKey?.trim()) throw new AIProviderError("configuration");

        return new GeminiAIProvider(apiKey.trim());
    }

    throw new AIProviderError("configuration");
}
