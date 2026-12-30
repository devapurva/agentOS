/**
 * The agent node handler: runs the saved agent a node names, through the AI
 * provider, for the signed-in user.
 *
 * Every execution of an agent node resolves the agent again, scoped to the
 * user, and requires it to be Active at that moment. Nothing is cached or
 * snapshotted, so an agent that was deactivated, deleted or edited after the
 * run started is honoured at its next node. Between the status check and the
 * provider request there is no await, but the provider call itself cannot be
 * made atomic with the database: an agent deactivated in those milliseconds
 * still serves that one request.
 *
 * Nothing is written to public.executions, which is the analytics table of the
 * single-agent playground. A workflow run's history is its own events.
 *
 * Failures are recorded with stable codes and fixed messages. Provider and
 * database errors are never read for their text, only for their kind.
 */
import "server-only";

import {
    getGeminiModel,
    getSystemInstruction,
    isAgentConfiguration,
    isSupportedAgentModel,
} from "@/features/agents/agents-runtime";
import type { AgentStatus } from "@/features/agents/agents-data";
import { runSimulatedTool } from "@/features/workflows/engine/tools";
import {
    ENGINE_MAX_TEXT_LENGTH,
    NodeExecutionError,
    type NodeHandlers,
} from "@/features/workflows/engine/types";
import type { WorkflowsSupabaseClient } from "@/features/workflows/workflows-repository";
import { isStorableText } from "@/features/workflows/workflows-schema";
import { AIProviderError, type AIProviderErrorKind } from "@/lib/ai/errors";
import { getAIProvider } from "@/lib/ai";
import type { AIProvider } from "@/lib/ai/types";

export type AgentHandlerOptions = {
    supabase: WorkflowsSupabaseClient;
    /** Already authenticated by the caller. Every agent lookup is scoped to it. */
    userId: string;
    /** Replaced in tests. Called for each node, after the agent is checked. */
    getProvider?: () => AIProvider;
};

/** Stable codes, with the only messages ever recorded for them. */
const failures = {
    AGENT_NOT_FOUND: "The agent selected for this node isn't available.",
    AGENT_INACTIVE: "The agent selected for this node is inactive.",
    AGENT_LOOKUP_FAILED: "The agent could not be loaded. Please try again.",
    AGENT_CONFIG_INVALID:
        "The agent selected for this node has no valid saved configuration.",
    AGENT_MODEL_UNSUPPORTED:
        "The model of the agent selected for this node is not supported.",
    PROVIDER_CONFIGURATION: "The AI provider is not configured correctly.",
    PROVIDER_RATE_LIMITED: "The AI provider is receiving too many requests.",
    PROVIDER_TIMEOUT: "The AI provider did not respond in time.",
    PROVIDER_UNAVAILABLE: "The AI provider is temporarily unavailable.",
    PROVIDER_EMPTY_RESPONSE: "The AI provider returned no response.",
    OUTPUT_TOO_LARGE: `The agent output is longer than ${ENGINE_MAX_TEXT_LENGTH} characters.`,
    INVALID_OUTPUT: "The agent output contains characters that can't be saved.",
    RUN_CANCELLED: "The run was cancelled.",
} as const;

type FailureCode = keyof typeof failures;

function fail(code: FailureCode): NodeExecutionError {
    // Codes only: never agent names, input, output or provider messages.
    if (code !== "RUN_CANCELLED") {
        console.error(`Workflow agent node failed (code: ${code}).`);
    }
    return new NodeExecutionError(code, failures[code]);
}

const providerFailures: Record<AIProviderErrorKind, FailureCode> = {
    cancelled: "RUN_CANCELLED",
    configuration: "PROVIDER_CONFIGURATION",
    empty_response: "PROVIDER_EMPTY_RESPONSE",
    rate_limit: "PROVIDER_RATE_LIMITED",
    timeout: "PROVIDER_TIMEOUT",
    unavailable: "PROVIDER_UNAVAILABLE",
};

function describeProviderFailure(error: unknown, signal: AbortSignal) {
    // The workflow's own abort wins over whatever the provider made of it.
    if (signal.aborted) return fail("RUN_CANCELLED");
    return fail(
        error instanceof AIProviderError
            ? providerFailures[error.kind]
            : "PROVIDER_UNAVAILABLE",
    );
}

type AgentRecord = {
    id: string;
    status: AgentStatus | string;
    provider: string;
    model: string;
    configuration: unknown;
};

/**
 * The agent as stored, only if the user owns it. An agent that does not exist
 * and one that belongs to someone else are indistinguishable.
 */
async function loadAgent(
    supabase: WorkflowsSupabaseClient,
    userId: string,
    agentId: string,
    signal: AbortSignal,
): Promise<AgentRecord | null> {
    let result;
    try {
        result = await supabase
            .from("agents")
            .select("id,status,provider,model,configuration")
            // The schema allows upper-case UUIDs; the database stores lower.
            .eq("id", agentId.toLowerCase())
            .eq("user_id", userId)
            .abortSignal(signal)
            .maybeSingle()
            .overrideTypes<AgentRecord | null, { merge: false }>();
    } catch {
        throw signal.aborted ? fail("RUN_CANCELLED") : fail("AGENT_LOOKUP_FAILED");
    }
    if (signal.aborted) throw fail("RUN_CANCELLED");
    if (result.error) throw fail("AGENT_LOOKUP_FAILED");
    return result.data;
}

export function createAgentHandler({
    supabase,
    userId,
    getProvider = getAIProvider,
}: AgentHandlerOptions): NodeHandlers["agent"] {
    return async ({ input, config }, { signal }) => {
        if (signal.aborted) throw fail("RUN_CANCELLED");

        const agent = await loadAgent(supabase, userId, config.agentId, signal);
        if (!agent) throw fail("AGENT_NOT_FOUND");

        // From here to the provider request nothing is awaited, so the status
        // that was read is the status the request is made under.
        if (agent.status !== "Active") throw fail("AGENT_INACTIVE");
        if (!isSupportedAgentModel(agent.provider, agent.model)) {
            throw fail("AGENT_MODEL_UNSUPPORTED");
        }
        if (!isAgentConfiguration(agent.configuration)) {
            throw fail("AGENT_CONFIG_INVALID");
        }
        const configuration = agent.configuration;

        let provider: AIProvider;
        try {
            provider = getProvider();
        } catch (error) {
            throw describeProviderFailure(error, signal);
        }
        const model =
            provider.name === "gemini"
                ? getGeminiModel(agent.provider, agent.model)
                : undefined;
        if (provider.name === "gemini" && !model) {
            throw fail("AGENT_MODEL_UNSUPPORTED");
        }
        if (signal.aborted) throw fail("RUN_CANCELLED");

        let response;
        try {
            response = await provider.generateResponse(input, {
                ...(model ? { model } : {}),
                systemInstruction: getSystemInstruction(configuration),
                temperature: configuration.temperature,
                maxOutputTokens: configuration.maxOutputTokens,
                structuredResponses: configuration.structuredResponses,
                // A node has no conversation: its input is its whole prompt.
                messages: [],
                signal,
            });
        } catch (error) {
            throw describeProviderFailure(error, signal);
        }

        const text: unknown = response?.text;
        if (typeof text !== "string" || text.length === 0) {
            throw fail("PROVIDER_EMPTY_RESPONSE");
        }
        if (text.length > ENGINE_MAX_TEXT_LENGTH) throw fail("OUTPUT_TOO_LARGE");
        if (!isStorableText(text)) throw fail("INVALID_OUTPUT");
        return { output: text, usage: response.usage ?? null };
    };
}

/** Real agents, and the simulated tools exactly as they are. */
export function createAgentWorkflowHandlers(
    options: AgentHandlerOptions,
): NodeHandlers {
    return { agent: createAgentHandler(options), tool: runSimulatedTool };
}
