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
