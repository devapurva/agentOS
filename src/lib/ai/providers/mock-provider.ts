import "server-only";

import { AIProviderError } from "@/lib/ai/errors";
import type {
    AIProvider,
    AIProviderOptions,
    AIProviderResult,
} from "@/lib/ai/types";

export class MockAIProvider implements AIProvider {
    readonly name = "mock" as const;

    async generateResponse(
        prompt: string,
        options?: AIProviderOptions,
    ): Promise<AIProviderResult> {
        if (options?.signal?.aborted) throw new AIProviderError("cancelled");
        const normalizedPrompt = prompt.trim();
        const answer =
            `You asked: "${normalizedPrompt}". A useful next step is to clarify the desired outcome, note any constraints, and choose one concrete action.`;
        if (options?.structuredResponses) {
            return {
                text: JSON.stringify({
                    response: answer,
                    nextStep:
                        "Clarify the desired outcome, note constraints, and choose one concrete action.",
                }),
            };
        }

        const nextStep =
            options?.systemInstruction?.includes("Keep the response concise.")
                ? "Next, clarify the desired outcome and choose one concrete action."
                : "A useful next step is to clarify the desired outcome, note any constraints, and choose one concrete action.";
        // The mock provider has no tokenizer, so token usage is left unavailable.
        return { text: `You asked: "${normalizedPrompt}". ${nextStep}` };
    }
}
