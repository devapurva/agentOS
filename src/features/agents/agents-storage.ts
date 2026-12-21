import {
    isAgentIconId,
    type Agent,
    type AgentCategory,
    type AgentExecution,
    type AgentResponseStyle,
    type AgentStatus,
} from "@/features/agents/agents-data";

export const AGENTS_STORAGE_KEY = "agentos-agents:v1";
const STORAGE_VERSION = 1;

export type LoadAgentsResult =
    | { status: "missing" }
    | { status: "loaded"; agents: Agent[] }
    | { status: "malformed" }
    | { status: "invalid" }
    | { status: "unavailable" }
    | { status: "read-failed" };

export type SaveAgentsResult =
    | { status: "saved" }
    | { status: "unavailable" }
    | { status: "failed" };

type StoredAgents = {
    version: number;
    agents: Agent[];
};

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isAgentStatus(value: unknown): value is AgentStatus {
    return value === "Active" || value === "Inactive";
}

function isAgentCategory(value: unknown): value is AgentCategory {
    return (
        value === "Research" ||
        value === "Writing" ||
        value === "Support" ||
        value === "Development" ||
        value === "Analysis"
    );
}

function isAgentResponseStyle(value: unknown): value is AgentResponseStyle {
    return value === "Concise" || value === "Balanced" || value === "Detailed";
}

function isAgentExecution(value: unknown): value is AgentExecution {
    if (!isRecord(value)) return false;
    return (
        typeof value.title === "string" &&
        typeof value.date === "string" &&
        typeof value.duration === "string" &&
        (value.result === "Succeeded" || value.result === "Failed")
    );
}

function isAgentConfiguration(value: unknown): boolean {
    if (!isRecord(value)) return false;
    return (
        isAgentCategory(value.category) &&
        typeof value.systemInstructions === "string" &&
        typeof value.temperature === "number" &&
        Number.isFinite(value.temperature) &&
        value.temperature >= 0 &&
        value.temperature <= 1 &&
        Number.isInteger(value.maxOutputTokens) &&
        Number(value.maxOutputTokens) > 0 &&
        Number(value.maxOutputTokens) <= 32768 &&
        isAgentResponseStyle(value.responseStyle) &&
        typeof value.structuredResponses === "boolean" &&
        typeof value.webResearch === "boolean" &&
        typeof value.conversationContext === "boolean"
    );
}

function isAgent(value: unknown): value is Agent {
    if (!isRecord(value)) return false;
    return (
        typeof value.id === "string" &&
        value.id.trim().length > 0 &&
        typeof value.name === "string" &&
        value.name.trim().length > 0 &&
        typeof value.description === "string" &&
        isAgentIconId(value.iconId) &&
        (value.createdAt === undefined ||
            (typeof value.createdAt === "string" &&
                Number.isFinite(Date.parse(value.createdAt)))) &&
        (value.updatedAt === undefined ||
            (typeof value.updatedAt === "string" &&
                Number.isFinite(Date.parse(value.updatedAt)))) &&
        isAgentStatus(value.status) &&
        typeof value.provider === "string" &&
        typeof value.model === "string" &&
        typeof value.tasks === "number" &&
        Number.isFinite(value.tasks) &&
        value.tasks >= 0 &&
        typeof value.lastActive === "string" &&
        typeof value.successRate === "string" &&
        typeof value.updated === "string" &&
        Array.isArray(value.history) &&
        value.history.every(isAgentExecution) &&
        (value.configuration === undefined ||
            isAgentConfiguration(value.configuration))
    );
}

function isStoredAgents(value: unknown): value is StoredAgents {
    if (!isRecord(value) || value.version !== STORAGE_VERSION) return false;
    if (!Array.isArray(value.agents)) return false;

    const ids = new Set<string>();
    for (const agent of value.agents) {
        if (!isAgent(agent) || ids.has(agent.id)) return false;
        ids.add(agent.id);
    }
    return true;
}

export function serializeAgents(agents: Agent[]): string {
    return JSON.stringify({ version: STORAGE_VERSION, agents });
}

export function deserializeAgents(
    serialized: string,
): Exclude<LoadAgentsResult, { status: "missing" | "unavailable" | "read-failed" }> {
    let value: unknown;
    try {
        value = JSON.parse(serialized);
    } catch {
        return { status: "malformed" };
    }

    if (!isStoredAgents(value)) return { status: "invalid" };
    return { status: "loaded", agents: value.agents };
}

export function loadAgentsFromStorage(): LoadAgentsResult {
    if (typeof window === "undefined") return { status: "unavailable" };

    let storage: Storage;
    try {
        storage = window.localStorage;
    } catch {
        return { status: "unavailable" };
    }

    let serialized: string | null;
    try {
        serialized = storage.getItem(AGENTS_STORAGE_KEY);
    } catch {
        return { status: "read-failed" };
    }
    if (serialized === null) return { status: "missing" };
    return deserializeAgents(serialized);
}

export function saveAgentsToStorage(agents: Agent[]): SaveAgentsResult {
    if (typeof window === "undefined") return { status: "unavailable" };

    let storage: Storage;
    try {
        storage = window.localStorage;
    } catch {
        return { status: "unavailable" };
    }

    try {
        storage.setItem(AGENTS_STORAGE_KEY, serializeAgents(agents));
        return { status: "saved" };
    } catch {
        return { status: "failed" };
    }
}
