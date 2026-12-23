import "server-only";

import type { AIProvider } from "@/lib/ai/types";

export class MockAIProvider implements AIProvider {
    readonly name = "mock" as const;

    async generateResponse(prompt: string) {
        const normalizedPrompt = prompt.trim();
        return `You asked: "${normalizedPrompt}". A useful next step is to clarify the desired outcome, note any constraints, and choose one concrete action.`;
    }
}
