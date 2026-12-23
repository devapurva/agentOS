import { NextResponse, type NextRequest } from "next/server";
import { AIProviderError } from "@/lib/ai/errors";
import { getAIProvider } from "@/lib/ai";
import { createSupabaseServerClient } from "@/lib/supabase/server";

const MAX_PROMPT_LENGTH = 4_000;
const MAX_REQUEST_SIZE = 16_384;

function errorResponse(
    status: number,
    code: string,
    message: string,
) {
    return NextResponse.json(
        { data: null, error: { code, message } },
        { status },
    );
}

function hasPrompt(value: unknown): value is { prompt: unknown } {
    return (
        typeof value === "object" &&
        value !== null &&
        !Array.isArray(value) &&
        "prompt" in value
    );
}

function getProviderErrorResponse(error: unknown) {
    if (!(error instanceof AIProviderError)) {
        return errorResponse(
            502,
            "AI_PROVIDER_UNAVAILABLE",
            "The AI provider is temporarily unavailable.",
        );
    }

    switch (error.kind) {
        case "configuration":
            return errorResponse(
                502,
                "AI_PROVIDER_CONFIGURATION",
                "The AI provider is not configured correctly.",
            );
        case "empty_response":
        case "unavailable":
            return errorResponse(
                502,
                "AI_PROVIDER_UNAVAILABLE",
                "The AI provider is temporarily unavailable.",
            );
        case "rate_limit":
            return errorResponse(
                429,
                "AI_PROVIDER_RATE_LIMITED",
                "The AI provider is receiving too many requests. Please try again later.",
            );
        case "timeout":
            return errorResponse(
                504,
                "AI_PROVIDER_TIMEOUT",
                "The AI provider did not respond in time. Please try again.",
            );
    }
}

export async function POST(request: NextRequest) {
    let supabase;
    try {
        supabase = await createSupabaseServerClient();
    } catch {
        return errorResponse(
            503,
            "AUTH_UNAVAILABLE",
            "Authentication is temporarily unavailable.",
        );
    }

    let authResult;
    try {
        authResult = await supabase.auth.getUser();
    } catch {
        return errorResponse(
            503,
            "AUTH_UNAVAILABLE",
            "Authentication is temporarily unavailable.",
        );
    }

    if (authResult.error) {
        const status =
            authResult.error.status === 400 ||
            authResult.error.status === 401 ||
            authResult.error.status === 403
                ? 401
                : 503;
        return errorResponse(
            status,
            status === 401 ? "UNAUTHENTICATED" : "AUTH_UNAVAILABLE",
            status === 401
                ? "You must be signed in to use this endpoint."
                : "Authentication is temporarily unavailable.",
        );
    }

    if (!authResult.data.user) {
        return errorResponse(
            401,
            "UNAUTHENTICATED",
            "You must be signed in to use this endpoint.",
        );
    }

    const contentLength = Number(request.headers.get("content-length"));
    if (Number.isFinite(contentLength) && contentLength > MAX_REQUEST_SIZE) {
        return errorResponse(
            413,
            "REQUEST_TOO_LARGE",
            "The request body is too large.",
        );
    }

    let body: unknown;
    try {
        body = await request.json();
    } catch {
        return errorResponse(
            400,
            "INVALID_REQUEST",
            "Provide a valid JSON request body.",
        );
    }

    if (!hasPrompt(body) || typeof body.prompt !== "string") {
        return errorResponse(
            400,
            "INVALID_PROMPT",
            "The request body must include a prompt string.",
        );
    }

    if (!body.prompt.trim()) {
        return errorResponse(
            400,
            "EMPTY_PROMPT",
            "The prompt cannot be empty.",
        );
    }

    if (body.prompt.length > MAX_PROMPT_LENGTH) {
        return errorResponse(
            413,
            "PROMPT_TOO_LONG",
            `The prompt must be ${MAX_PROMPT_LENGTH} characters or fewer.`,
        );
    }

    try {
        const provider = getAIProvider();
        const response = await provider.generateResponse(body.prompt);
        return NextResponse.json({
            data: { response, provider: provider.name },
            error: null,
        });
    } catch (error) {
        return getProviderErrorResponse(error);
    }
}
