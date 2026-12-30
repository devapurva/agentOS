export type AIProviderName = "mock" | "gemini";

export type AIConversationMessage = {
    role: "user" | "assistant";
    content: string;
};

export type AIProviderOptions = {
    model?: string;
    systemInstruction?: string;
    temperature?: number;
    maxOutputTokens?: number;
    structuredResponses?: boolean;
    messages?: AIConversationMessage[];
    /**
     * Stops the request when aborted. The provider then rejects with an
     * AIProviderError of kind "cancelled", which is not the kind used for the
     * provider's own time limit. Providers may still bill for work already
     * started: aborting only stops waiting for it.
     */
    signal?: AbortSignal;
};

export type AIUsage = {
    inputTokens: number | null;
    outputTokens: number | null;
    totalTokens: number | null;
};

export type AIProviderResult = {
    text: string;
    /** Absent or null when the provider does not report token usage. */
    usage?: AIUsage | null;
};

export interface AIProvider {
    readonly name: AIProviderName;
    generateResponse(
        prompt: string,
        options?: AIProviderOptions,
    ): Promise<AIProviderResult>;
}
