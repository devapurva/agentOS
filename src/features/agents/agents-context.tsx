"use client";

import {
    createContext,
    useEffect,
    useContext,
    useRef,
    useState,
    type ReactNode,
} from "react";
import { agents as mockAgents, type Agent } from "@/features/agents/agents-data";
import {
    loadAgentsFromStorage,
    saveAgentsToStorage,
} from "@/features/agents/agents-storage";

type AgentsContextValue = {
    agents: Agent[];
    isHydrationReady: boolean;
    agentNotice: string;
    addAgent: (agent: Agent) => AgentMutationResult;
    updateAgent: (agent: Agent) => AgentMutationResult | { status: "not-found" };
    deleteAgent: (id: string) => AgentMutationResult | { status: "not-found" };
    duplicateAgent: (id: string) => AgentMutationResult | { status: "not-found" };
    toggleAgentStatus: (id: string) => AgentMutationResult | { status: "not-found" };
    clearAgentNotice: () => void;
};

export type AgentMutationResult =
    | { status: "saved"; agent: Agent }
    | { status: "session-only"; agent: Agent };

const AgentsContext = createContext<AgentsContextValue | null>(null);

function makeUniqueAgent(agents: Agent[], agent: Agent): Agent {
    const baseId = agent.id || "agent";
    let id = baseId;
    let suffix = 2;
    while (agents.some((existingAgent) => existingAgent.id === id)) {
        id = `${baseId}-${suffix}`;
        suffix += 1;
    }
    return { ...agent, id };
}

export function AgentsProvider({ children }: { children: ReactNode }) {
    const [agents, setAgents] = useState<Agent[]>(mockAgents);
    const agentsRef = useRef(mockAgents);
    const [isHydrationReady, setIsHydrationReady] = useState(false);
    const hydrationReadyRef = useRef(false);
    const storageWritableRef = useRef(false);
    const pendingAddsRef = useRef<Agent[]>([]);
    const [agentNotice, setAgentNotice] = useState("");

    useEffect(() => {
        const result = loadAgentsFromStorage();
        storageWritableRef.current =
            result.status === "missing" || result.status === "loaded";

        let restoredAgents =
            result.status === "loaded" ? result.agents : mockAgents;
        const pendingAdds = pendingAddsRef.current;
        pendingAddsRef.current = [];
        for (const agent of pendingAdds) {
            restoredAgents = [
                makeUniqueAgent(restoredAgents, agent),
                ...restoredAgents,
            ];
        }

        agentsRef.current = restoredAgents;
        // Storage is only available after hydration, so restore provider state here.
        // eslint-disable-next-line react-hooks/set-state-in-effect
        setAgents(restoredAgents);
        hydrationReadyRef.current = true;
        setIsHydrationReady(true);

        if (result.status === "malformed") {
            setAgentNotice(
                "Saved agent data is malformed. It was left untouched; the mock agent list is shown instead.",
            );
        } else if (result.status === "invalid") {
            setAgentNotice(
                "Saved agent data has an unsupported format. It was left untouched; the mock agent list is shown instead.",
            );
        } else if (result.status === "unavailable") {
            setAgentNotice(
                "Browser storage is unavailable. Agents are available for this session only.",
            );
        } else if (result.status === "read-failed") {
            setAgentNotice(
                "Saved agents could not be read. Stored data was left untouched; agents are available for this session only.",
            );
        }

        if (pendingAdds.length > 0) {
            if (!storageWritableRef.current) {
                setAgentNotice(
                    "The new agent was added for this session only; existing stored data was left untouched.",
                );
            } else {
                const saveResult = saveAgentsToStorage(restoredAgents);
                setAgentNotice(
                    saveResult.status === "saved"
                        ? "The new agent was saved to this browser."
                        : "The new agent was added for this session only because browser storage could not save it.",
                );
            }
        }
    }, []);

    const addAgent = (agent: Agent): AgentMutationResult => {
        if (!hydrationReadyRef.current) {
            pendingAddsRef.current.push(agent);
            return { status: "session-only", agent } as const;
        }

        const addedAgent = makeUniqueAgent(agentsRef.current, agent);
        const nextAgents = [addedAgent, ...agentsRef.current];
        agentsRef.current = nextAgents;
        setAgents(nextAgents);

        if (!storageWritableRef.current) {
            setAgentNotice(
                `${addedAgent.name} was added for this session only; existing stored data was left untouched.`,
            );
            return { status: "session-only", agent: addedAgent };
        }

        const result = saveAgentsToStorage(nextAgents);
        setAgentNotice(
            result.status === "saved"
                ? `${addedAgent.name} was saved to this browser.`
                : `${addedAgent.name} was added for this session only because browser storage could not save it.`,
        );
        const mutationResult: AgentMutationResult = {
            status: result.status === "saved" ? "saved" : "session-only",
            agent: addedAgent,
        };
        return mutationResult;
    };

    const updateAgent = (agent: Agent) => {
        const existingAgent = agentsRef.current.find(
            (candidate) => candidate.id === agent.id,
        );
        if (!existingAgent) return { status: "not-found" as const };

        const updatedAgent: Agent = {
            ...agent,
            id: existingAgent.id,
            createdAt: existingAgent.createdAt ?? agent.createdAt,
            status: existingAgent.status,
            tasks: existingAgent.tasks,
            lastActive: existingAgent.lastActive,
            successRate: existingAgent.successRate,
            history: existingAgent.history,
        };
        const nextAgents = agentsRef.current.map((candidate) =>
            candidate.id === existingAgent.id ? updatedAgent : candidate,
        );
        agentsRef.current = nextAgents;
        setAgents(nextAgents);

        const persisted =
            storageWritableRef.current &&
            saveAgentsToStorage(nextAgents).status === "saved";
        setAgentNotice(
            persisted
                ? `${updatedAgent.name} changes were saved to this browser.`
                : storageWritableRef.current
                  ? `${updatedAgent.name} changes are available for this session only because browser storage could not save them.`
                  : `${updatedAgent.name} changes are available for this session only; existing stored data was left untouched.`,
        );
        const mutationResult: AgentMutationResult = {
            status: persisted ? "saved" : "session-only",
            agent: updatedAgent,
        };
        return mutationResult;
    };

    const deleteAgent = (id: string) => {
        const deletedAgent = agentsRef.current.find(
            (candidate) => candidate.id === id,
        );
        if (!deletedAgent) return { status: "not-found" as const };

        const nextAgents = agentsRef.current.filter(
            (candidate) => candidate.id !== id,
        );
        agentsRef.current = nextAgents;
        setAgents(nextAgents);

        const persisted =
            storageWritableRef.current &&
            saveAgentsToStorage(nextAgents).status === "saved";
        setAgentNotice(
            persisted
                ? `${deletedAgent.name} was deleted and saved to this browser.`
                : storageWritableRef.current
                  ? `${deletedAgent.name} was deleted for this session only because browser storage could not save the change.`
                  : `${deletedAgent.name} was deleted for this session only; existing stored data was left untouched.`,
        );
        return {
            status: persisted ? ("saved" as const) : ("session-only" as const),
            agent: deletedAgent,
        };
    };

    const duplicateAgent = (id: string) => {
        const source = agentsRef.current.find(
            (candidate) => candidate.id === id,
        );
        if (!source) return { status: "not-found" as const };

        const currentAgents = agentsRef.current;
        const baseName = `Copy of ${source.name}`;
        let name = baseName;
        let nameSuffix = 2;
        while (
            currentAgents.some(
                (candidate) =>
                    candidate.name.toLocaleLowerCase() ===
                    name.toLocaleLowerCase(),
            )
        ) {
            name = `${baseName} (${nameSuffix})`;
            nameSuffix += 1;
        }

        const baseId = `${source.id}-copy-${Date.now().toString(36)}`;
        let idSuffix = 2;
        let duplicateId = baseId;
        while (currentAgents.some((candidate) => candidate.id === duplicateId)) {
            duplicateId = `${baseId}-${idSuffix}`;
            idSuffix += 1;
        }

        const timestamp = new Date().toISOString();
        const duplicate: Agent = {
            ...source,
            id: duplicateId,
            name,
            createdAt: timestamp,
            updatedAt: timestamp,
            status: "Inactive",
            tasks: 0,
            lastActive: "Never",
            successRate: "—",
            updated: "Created just now",
            history: [],
            configuration: source.configuration
                ? { ...source.configuration }
                : undefined,
        };
        const nextAgents = [duplicate, ...currentAgents];
        agentsRef.current = nextAgents;
        setAgents(nextAgents);

        const persisted =
            storageWritableRef.current &&
            saveAgentsToStorage(nextAgents).status === "saved";
        setAgentNotice(
            persisted
                ? `${name} was duplicated and saved to this browser.`
                : storageWritableRef.current
                  ? `${name} was duplicated for this session only because browser storage could not save the change.`
                  : `${name} was duplicated for this session only; existing stored data was left untouched.`,
        );
        return {
            status: persisted ? ("saved" as const) : ("session-only" as const),
            agent: duplicate,
        };
    };

    const toggleAgentStatus = (id: string) => {
        const existingAgent = agentsRef.current.find(
            (candidate) => candidate.id === id,
        );
        if (!existingAgent) return { status: "not-found" as const };

        const timestamp = new Date().toISOString();
        const updatedAgent: Agent = {
            ...existingAgent,
            status: existingAgent.status === "Active" ? "Inactive" : "Active",
            updatedAt: timestamp,
            updated: "Updated just now",
        };
        const nextAgents = agentsRef.current.map((candidate) =>
            candidate.id === id ? updatedAgent : candidate,
        );
        agentsRef.current = nextAgents;
        setAgents(nextAgents);

        const persisted =
            storageWritableRef.current &&
            saveAgentsToStorage(nextAgents).status === "saved";
        setAgentNotice(
            persisted
                ? `${updatedAgent.name} status was saved to this browser.`
                : storageWritableRef.current
                  ? `${updatedAgent.name} status is available for this session only because browser storage could not save it.`
                  : `${updatedAgent.name} status is available for this session only; existing stored data was left untouched.`,
        );
        return {
            status: persisted ? ("saved" as const) : ("session-only" as const),
            agent: updatedAgent,
        };
    };

    return (
        <AgentsContext.Provider
            value={{
                agents,
                isHydrationReady,
                agentNotice,
                addAgent,
                updateAgent,
                deleteAgent,
                duplicateAgent,
                toggleAgentStatus,
                clearAgentNotice: () => setAgentNotice(""),
            }}
        >
            {children}
        </AgentsContext.Provider>
    );
}

export function useAgents() {
    const context = useContext(AgentsContext);
    if (!context) {
        throw new Error("useAgents must be used within the AgentsProvider.");
    }
    return context;
}
