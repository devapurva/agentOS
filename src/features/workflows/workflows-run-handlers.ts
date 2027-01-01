/**
 * Handlers for running workflows without a provider. The agent is simulated:
 * it makes no request, reads nothing and records nothing, so a run is a pure
 * function of its input. A real provider replaces it by passing other handlers
 * to the engine.
 */
import { runSimulatedTool } from "@/features/workflows/engine/tools";
import {
    ENGINE_MAX_TEXT_LENGTH,
    type NodeHandlers,
} from "@/features/workflows/engine/types";

export const STUB_AGENT_PREFIX = "Simulated agent reply: ";

/**
 * Cuts text to a length in UTF-16 units without splitting a character, which
 * would leave half of a surrogate pair that cannot be stored.
 */
function truncate(text: string, limit: number) {
    if (text.length <= limit) return text;
    let end = 0;
    for (const character of text) {
        if (end + character.length > limit) break;
        end += character.length;
    }
    return text.slice(0, end);
}

/**
 * Echoes the input behind a fixed prefix, cut to the engine's output limit.
 * The configuration, which names an agent, is deliberately not looked at: the
 * agent is not resolved, so nothing can depend on it. Usage is null, as for a
 * provider that does not report any.
 */
export const runStubAgent: NodeHandlers["agent"] = async (
    { input },
    { signal },
) => {
    // The engine never starts a handler once aborted; this covers other callers.
    signal.throwIfAborted();
    return {
        output: truncate(STUB_AGENT_PREFIX + input, ENGINE_MAX_TEXT_LENGTH),
        usage: null,
    };
};

export function createStubHandlers(): NodeHandlers {
    return { agent: runStubAgent, tool: runSimulatedTool };
}
