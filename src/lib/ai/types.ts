export type AIProviderName = "mock" | "gemini";

export interface AIProvider {
    readonly name: AIProviderName;
    generateResponse(prompt: string): Promise<string>;
}
