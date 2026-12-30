import "server-only";

import { ApiError, GoogleGenAI } from "@google/genai";
import { AIProviderError } from "@/lib/ai/errors";
import type {
    AIProvider,
    AIProviderOptions,
    AIProviderResult,
    AIUsage,
} from "@/lib/ai/types";

const REQUEST_TIMEOUT_MS = 20_000;
const DEFAULT_MODEL = "gemini-3.8-flash";

function getProviderError(error: unknown, signal?: AbortSignal) {
    // Checked first: an abort from the caller surfaces as an AbortError, which
    // would otherwise be taken for the provider's own timeout.
    if (signal?.aborted) return new AIProviderError("cancelled");

    if (error instanceof ApiError) {
        if (error.status === 429) return new AIProviderError("rate_limit");
        if (error.status === 408 || error.status === 504) {
            return new AIProviderError("timeout");
        }
        if (error.status === 401 || error.status === 403) {
            return new AIProviderError("configuration");
        }
    }

    if (error instanceof Error) {
        if (error.name === "TimeoutError" || error.name === "AbortError") {
            return new AIProviderError("timeout");
        }

        if ("code" in error && typeof error.code === "string") {
            if (
                error.code === "ETIMEDOUT" ||
                error.code === "UND_ERR_CONNECT_TIMEOUT"
            ) {
                return new AIProviderError("timeout");
            }
        }
    }

    return new AIProviderError("unavailable");
}

function toTokenCount(value: number | undefined) {
    return typeof value === "number" && Number.isInteger(value) && value >= 0
        ? value
        : null;
}

function getUsage(
    metadata:
        | {
              promptTokenCount?: number;
              candidatesTokenCount?: number;
              totalTokenCount?: number;
          }
        | undefined,
): AIUsage | null {
    if (!metadata) return null;

    const usage = {
        inputTokens: toTokenCount(metadata.promptTokenCount),
        outputTokens: toTokenCount(metadata.candidatesTokenCount),
        totalTokens: toTokenCount(metadata.totalTokenCount),
    };

    return usage.inputTokens === null &&
        usage.outputTokens === null &&
        usage.totalTokens === null
        ? null
        : usage;
}

export class GeminiAIProvider implements AIProvider {
    readonly name = "gemini" as const;
    private readonly client: GoogleGenAI;
    private readonly model: string;

    constructor(apiKey: string) {
        this.client = new GoogleGenAI({
            apiKey,
            httpOptions: {
                timeout: REQUEST_TIMEOUT_MS,
                retryOptions: { attempts: 1 },
            },
        });
        this.model = process.env.GEMINI_MODEL?.trim() || DEFAULT_MODEL;
    }

    async generateResponse(
        prompt: string,
        options?: AIProviderOptions,
    ): Promise<AIProviderResult> {
        const signal = options?.signal;
        // No request is made for a caller that has already given up.
        if (signal?.aborted) throw new AIProviderError("cancelled");

        try {
            const contents = options?.messages?.length
                ? [
                      ...options.messages.map((message) => ({
                          role: message.role === "assistant" ? "model" : "user",
                          parts: [{ text: message.content }],
                      })),
                      { role: "user", parts: [{ text: prompt }] },
                  ]
                : prompt;
            const response = await this.client.models.generateContent({
                model: options?.model ?? this.model,
                contents,
                config: {
                    maxOutputTokens: options?.maxOutputTokens ?? 256,
                    temperature: options?.temperature ?? 0.2,
                    systemInstruction: options?.systemInstruction,
                    ...(options?.structuredResponses
                        ? { responseMimeType: "application/json" }
                        : {}),
                    httpOptions: {
                        timeout: REQUEST_TIMEOUT_MS,
                        retryOptions: { attempts: 1 },
                    },
                    ...(signal ? { abortSignal: signal } : {}),
                },
            });
            // A response that lands after the caller gave up is discarded.
            if (signal?.aborted) throw new AIProviderError("cancelled");
            const text = response.text?.trim();

            if (!text) throw new AIProviderError("empty_response");

            return { text, usage: getUsage(response.usageMetadata) };
        } catch (error) {
            if (signal?.aborted) throw new AIProviderError("cancelled");
            if (error instanceof AIProviderError) throw error;
            throw getProviderError(error, signal);
        }
    }
}
