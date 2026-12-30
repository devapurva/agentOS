import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const sdk = vi.hoisted(() => ({ generateContent: vi.fn() }));
vi.mock("@google/genai", async (original) => ({
    ...(await original<typeof import("@google/genai")>()),
    GoogleGenAI: class {
        models = { generateContent: sdk.generateContent };
    },
}));

import { ApiError } from "@google/genai";
import { AIProviderError } from "@/lib/ai/errors";
import { GeminiAIProvider } from "@/lib/ai/providers/gemini-provider";
import { MockAIProvider } from "@/lib/ai/providers/mock-provider";

const provider = new GeminiAIProvider("test-key-not-real");

const reply = (text = " Hello ") => ({
    text,
    usageMetadata: {
        promptTokenCount: 3,
        candidatesTokenCount: 4,
        totalTokenCount: 7,
    },
});

/** An SDK call that settles only when its signal aborts, as fetch does. */
function pendingUntilAborted() {
    sdk.generateContent.mockImplementation(
        ({ config }: { config: { abortSignal?: AbortSignal } }) =>
            new Promise((_resolve, reject) => {
                config.abortSignal?.addEventListener("abort", () =>
                    reject(new DOMException("This operation was aborted", "AbortError")),
                );
            }),
    );
}

const kindOf = async (promise: Promise<unknown>) =>
    promise.then(
        () => "resolved",
        (error: unknown) =>
            error instanceof AIProviderError ? error.kind : "other",
    );

beforeEach(() => {
    sdk.generateContent.mockReset();
});

describe("GeminiAIProvider cancellation", () => {
    it("completes normally with and without a signal", async () => {
        sdk.generateContent.mockResolvedValue(reply());
        const controller = new AbortController();

        await expect(
            provider.generateResponse("hi", { signal: controller.signal }),
        ).resolves.toEqual({
            text: "Hello",
            usage: { inputTokens: 3, outputTokens: 4, totalTokens: 7 },
        });
        await expect(provider.generateResponse("hi")).resolves.toMatchObject({
            text: "Hello",
        });
    });

    it("passes the signal to the SDK, and nothing extra without one", async () => {
        sdk.generateContent.mockResolvedValue(reply());
        const controller = new AbortController();

        await provider.generateResponse("hi", { signal: controller.signal });
        await provider.generateResponse("hi");

        const [withSignal, without] = sdk.generateContent.mock.calls.map(
            ([request]) => request.config,
        );
        expect(withSignal.abortSignal).toBe(controller.signal);
        expect("abortSignal" in without).toBe(false);
        // The provider's own request timeout is kept.
        expect(withSignal.httpOptions.timeout).toBe(20_000);
    });

    it("makes no request when already aborted", async () => {
        const controller = new AbortController();
        controller.abort();

        expect(
            await kindOf(
                provider.generateResponse("hi", { signal: controller.signal }),
            ),
        ).toBe("cancelled");
        expect(sdk.generateContent).not.toHaveBeenCalled();
    });

    it("rejects as cancelled when aborted during the request", async () => {
        pendingUntilAborted();
        const controller = new AbortController();

        const pending = kindOf(
            provider.generateResponse("hi", { signal: controller.signal }),
        );
        controller.abort(new Error("secret reason"));

        expect(await pending).toBe("cancelled");
    });

    it("tells the provider's own timeout from a cancellation", async () => {
        // The SDK aborts its own request when httpOptions.timeout passes.
        sdk.generateContent.mockRejectedValue(
            new DOMException("The operation timed out", "TimeoutError"),
        );
        const controller = new AbortController();

        expect(
            await kindOf(
                provider.generateResponse("hi", { signal: controller.signal }),
            ),
        ).toBe("timeout");

        sdk.generateContent.mockRejectedValue(
            new DOMException("aborted", "AbortError"),
        );
        // Not aborted by the caller: this is the SDK's timeout.
        expect(await kindOf(provider.generateResponse("hi"))).toBe("timeout");
    });

    it("still reports a response that arrives after an abort as cancelled", async () => {
        const controller = new AbortController();
        sdk.generateContent.mockImplementation(async () => {
            controller.abort();
            return reply();
        });

        expect(
            await kindOf(
                provider.generateResponse("hi", { signal: controller.signal }),
            ),
        ).toBe("cancelled");
    });
});

describe("GeminiAIProvider errors", () => {
    it.each([
        [429, "rate_limit"],
        [408, "timeout"],
        [504, "timeout"],
        [401, "configuration"],
        [403, "configuration"],
        [500, "unavailable"],
    ])("maps HTTP %i to %s", async (status, kind) => {
        sdk.generateContent.mockRejectedValue(
            new ApiError({ message: "x", status }),
        );

        expect(await kindOf(provider.generateResponse("hi"))).toBe(kind);
    });

    it("never carries the SDK's message, which may name keys or prompts", async () => {
        sdk.generateContent.mockRejectedValue(
            new Error("key=AIzaSECRET prompt=my private prompt"),
        );

        const error = await provider.generateResponse("hi").catch((e) => e);

        expect(error).toBeInstanceOf(AIProviderError);
        expect(error.message).toBe("unavailable");
        expect(JSON.stringify(error)).not.toContain("AIzaSECRET");
    });

    it("rejects an empty response", async () => {
        sdk.generateContent.mockResolvedValue(reply("   "));

        expect(await kindOf(provider.generateResponse("hi"))).toBe(
            "empty_response",
        );
    });
});

describe("MockAIProvider", () => {
    it("honours an aborted signal and otherwise answers as before", async () => {
        const mock = new MockAIProvider();
        const controller = new AbortController();

        await expect(
            mock.generateResponse("hi", { signal: controller.signal }),
        ).resolves.toMatchObject({ text: expect.stringContaining("hi") });

        controller.abort();
        expect(
            await kindOf(mock.generateResponse("hi", { signal: controller.signal })),
        ).toBe("cancelled");
    });
});
