"use client";

import {
    createContext,
    useContext,
    useState,
    type ReactNode,
} from "react";
import { agents as mockAgents, type Agent } from "@/features/agents/agents-data";

type AgentsContextValue = {
    agents: Agent[];
    creationNotice: string;
    addAgent: (agent: Agent) => void;
    clearCreationNotice: () => void;
};

const AgentsContext = createContext<AgentsContextValue | null>(null);

export function AgentsProvider({ children }: { children: ReactNode }) {
    const [agents, setAgents] = useState(mockAgents);
    const [creationNotice, setCreationNotice] = useState("");

    const addAgent = (agent: Agent) => {
        setAgents((currentAgents) => [agent, ...currentAgents]);
        setCreationNotice(
            `${agent.name} was added for this session only. It has not been saved permanently.`,
        );
    };

    return (
        <AgentsContext.Provider
            value={{
                agents,
                creationNotice,
                addAgent,
                clearCreationNotice: () => setCreationNotice(""),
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
