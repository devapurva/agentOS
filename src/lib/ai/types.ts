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

export interface AIProvider {
    readonly name: AIProviderName;
    generateResponse(
        prompt: string,
        options?: AIProviderOptions,
    ): Promise<string>;
}
