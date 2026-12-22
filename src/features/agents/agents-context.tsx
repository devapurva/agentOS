"use client";

import {
    createContext,
    useCallback,
    useEffect,
    useContext,
    useRef,
    useState,
    type ReactNode,
} from "react";
import {
    createAgent as createAgentRecord,
    deleteAgent as deleteAgentRecord,
    duplicateAgent as duplicateAgentRecord,
    fetchAgents,
    updateAgent as updateAgentRecord,
    updateAgentStatus,
} from "@/features/agents/agents-repository";
import type { Agent, AgentInput } from "@/features/agents/agents-data";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";

export type AgentLoadStatus = "loading" | "loaded" | "error" | "signed-out";

type AgentsContextValue = {
    agents: Agent[];
    loadStatus: AgentLoadStatus;
    loadError: string;
    isHydrationReady: boolean;
    isCreating: boolean;
    pendingAgentIds: ReadonlySet<string>;
    agentNotice: string;
    addAgent: (agent: AgentInput) => Promise<Agent>;
    updateAgent: (agent: Agent) => Promise<Agent>;
    deleteAgent: (id: string) => Promise<Agent>;
    duplicateAgent: (id: string) => Promise<Agent>;
    toggleAgentStatus: (id: string) => Promise<Agent>;
    retryLoad: () => void;
    clearAgentNotice: () => void;
};

type AgentOperation = (userId: string) => Promise<Agent>;
type ApplyMutation = (agents: Agent[], result: Agent) => Agent[];

const CREATE_OPERATION_KEY = "__create__";
const AgentsContext = createContext<AgentsContextValue | null>(null);

function getErrorMessage(error: unknown) {
    return error instanceof Error ? error.message : "An unexpected error occurred.";
}

export function AgentsProvider({ children }: { children: ReactNode }) {
    const [agents, setAgents] = useState<Agent[]>([]);
    const agentsRef = useRef<Agent[]>([]);
    const [loadStatus, setLoadStatus] =
        useState<AgentLoadStatus>("loading");
    const loadStatusRef = useRef<AgentLoadStatus>("loading");
    const [loadError, setLoadError] = useState("");
    const [agentNotice, setAgentNotice] = useState("");
    const [pendingAgentIds, setPendingAgentIds] = useState<Set<string>>(
        new Set(),
    );
    const pendingOperationsRef = useRef(new Map<string, symbol>());
    const activeUserIdRef = useRef<string | null>(null);
    const authVersionRef = useRef(0);
    const loadRequestVersionRef = useRef(0);
    const mutationVersionRef = useRef(0);

    const setCollection = useCallback((nextAgents: Agent[]) => {
        agentsRef.current = nextAgents;
        setAgents(nextAgents);
    }, []);

    const loadAgentsForUser = useCallback(async (expectedUserId?: string) => {
        const requestVersion = ++loadRequestVersionRef.current;
        const authVersion = authVersionRef.current;
        const mutationVersion = mutationVersionRef.current;
        loadStatusRef.current = "loading";
        setLoadStatus("loading");
        setLoadError("");

        try {
            const result = await fetchAgents(expectedUserId);
            if (
                requestVersion !== loadRequestVersionRef.current ||
                authVersion !== authVersionRef.current
            ) {
                return;
            }

            activeUserIdRef.current = result.userId;
            if (mutationVersion === mutationVersionRef.current) {
                setCollection(result.agents);
            }
            loadStatusRef.current = "loaded";
            setLoadStatus("loaded");
        } catch (error) {
            if (
                requestVersion !== loadRequestVersionRef.current ||
                authVersion !== authVersionRef.current
            ) {
                return;
            }
            if (mutationVersion !== mutationVersionRef.current) {
                loadStatusRef.current = "loaded";
                setLoadStatus("loaded");
                return;
            }
            const message = getErrorMessage(error);
            loadStatusRef.current = "error";
            setLoadStatus("error");
            setLoadError(message);
        }
    }, [setCollection]);

    const retryLoad = useCallback(() => {
        void loadAgentsForUser(activeUserIdRef.current ?? undefined);
    }, [loadAgentsForUser]);

    useEffect(() => {
        const supabase = createSupabaseBrowserClient();
        let reloadTimer: ReturnType<typeof setTimeout> | undefined;
        const {
            data: { subscription },
        } = supabase.auth.onAuthStateChange((event, session) => {
            const nextUserId = session?.user.id ?? null;
            const userChanged = nextUserId !== activeUserIdRef.current;

            if (event === "SIGNED_OUT" || userChanged) {
                authVersionRef.current += 1;
                loadRequestVersionRef.current += 1;
                activeUserIdRef.current = nextUserId;
                pendingOperationsRef.current.clear();
                setPendingAgentIds(new Set());
                setCollection([]);
                setAgentNotice("");
                setLoadError("");
                loadStatusRef.current = nextUserId ? "loading" : "signed-out";
                setLoadStatus(loadStatusRef.current);
            }

            if (!nextUserId) {
                if (event === "INITIAL_SESSION") {
                    loadStatusRef.current = "signed-out";
                    setLoadStatus("signed-out");
                }
                return;
            }
            if (!userChanged && event !== "SIGNED_IN") return;
            if (
                !userChanged &&
                loadStatusRef.current !== "error"
            ) {
                return;
            }

            if (reloadTimer) clearTimeout(reloadTimer);
            reloadTimer = setTimeout(() => {
                if (activeUserIdRef.current === nextUserId) {
                    void loadAgentsForUser(nextUserId);
                }
            }, 0);
        });

        return () => {
            authVersionRef.current += 1;
            loadRequestVersionRef.current += 1;
            if (reloadTimer) clearTimeout(reloadTimer);
            subscription.unsubscribe();
        };
    }, [loadAgentsForUser, setCollection]);

    const performMutation = useCallback(
        async (
            operationKey: string,
            operationName: string,
            successMessage: (agent: Agent) => string,
            operation: AgentOperation,
            applyMutation: ApplyMutation,
        ) => {
            const userId = activeUserIdRef.current;
            if (loadStatusRef.current !== "loaded" || !userId) {
                throw new Error("Agent data is not ready. Please try again.");
            }
            if (pendingOperationsRef.current.has(operationKey)) {
                throw new Error("This agent operation is already in progress.");
            }

            const operationToken = Symbol(operationName);
            const authVersion = authVersionRef.current;
            pendingOperationsRef.current.set(operationKey, operationToken);
            setPendingAgentIds(new Set(pendingOperationsRef.current.keys()));

            try {
                const savedAgent = await operation(userId);
                if (
                    authVersion !== authVersionRef.current ||
                    userId !== activeUserIdRef.current
                ) {
                    throw new Error(
                        "Your session changed before the operation completed. Please reload the workspace.",
                    );
                }

                mutationVersionRef.current += 1;
                setCollection(applyMutation(agentsRef.current, savedAgent));
                loadStatusRef.current = "loaded";
                setLoadStatus("loaded");
                setLoadError("");
                setAgentNotice(successMessage(savedAgent));
                return savedAgent;
            } catch (error) {
                if (
                    authVersion === authVersionRef.current &&
                    userId === activeUserIdRef.current
                ) {
                    setAgentNotice(`${operationName} failed: ${getErrorMessage(error)}`);
                }
                throw error;
            } finally {
                if (pendingOperationsRef.current.get(operationKey) === operationToken) {
                    pendingOperationsRef.current.delete(operationKey);
                    setPendingAgentIds(new Set(pendingOperationsRef.current.keys()));
                }
            }
        },
        [setCollection],
    );

    const addAgent = useCallback(
        (agent: AgentInput) =>
            performMutation(
                CREATE_OPERATION_KEY,
                "Create agent",
                (savedAgent) =>
                    `${savedAgent.name} was saved to your AgentOS workspace.`,
                (userId) => createAgentRecord(agent, userId),
                (currentAgents, savedAgent) => [savedAgent, ...currentAgents],
            ),
        [performMutation],
    );

    const updateAgent = useCallback(
        (agent: Agent) =>
            performMutation(
                agent.id,
                "Save changes",
                (savedAgent) =>
                    `${savedAgent.name} changes were saved to your AgentOS workspace.`,
                (userId) => updateAgentRecord(agent, userId),
                (currentAgents, savedAgent) =>
                    currentAgents.map((currentAgent) =>
                        currentAgent.id === savedAgent.id
                            ? savedAgent
                            : currentAgent,
                    ),
            ),
        [performMutation],
    );

    const deleteAgent = useCallback(
        (id: string) =>
            performMutation(
                id,
                "Delete agent",
                (deletedAgent) =>
                    `${deletedAgent.name} was deleted from your AgentOS workspace.`,
                (userId) => deleteAgentRecord(id, userId),
                (currentAgents, deletedAgent) =>
                    currentAgents.filter(
                        (currentAgent) => currentAgent.id !== deletedAgent.id,
                    ),
            ),
        [performMutation],
    );

    const duplicateAgent = useCallback(
        (id: string) =>
            performMutation(
                id,
                "Duplicate agent",
                (duplicate) =>
                    `${duplicate.name} was saved to your AgentOS workspace.`,
                (userId) => duplicateAgentRecord(id, userId),
                (currentAgents, duplicate) => [duplicate, ...currentAgents],
            ),
        [performMutation],
    );

    const toggleAgentStatus = useCallback(
        (id: string) =>
            performMutation(
                id,
                "Update agent status",
                (savedAgent) =>
                    `${savedAgent.name} status was saved to your AgentOS workspace.`,
                (userId) => {
                    const agent = agentsRef.current.find(
                        (currentAgent) => currentAgent.id === id,
                    );
                    if (!agent) {
                        throw new Error("This agent is no longer available.");
                    }
                    const nextStatus =
                        agent.status === "Active" ? "Inactive" : "Active";
                    return updateAgentStatus(id, nextStatus, userId);
                },
                (currentAgents, savedAgent) =>
                    currentAgents.map((currentAgent) =>
                        currentAgent.id === savedAgent.id
                            ? savedAgent
                            : currentAgent,
                    ),
            ),
        [performMutation],
    );

    return (
        <AgentsContext.Provider
            value={{
                agents,
                loadStatus,
                loadError,
                isHydrationReady: loadStatus === "loaded",
                isCreating: pendingAgentIds.has(CREATE_OPERATION_KEY),
                pendingAgentIds,
                agentNotice,
                addAgent,
                updateAgent,
                deleteAgent,
                duplicateAgent,
                toggleAgentStatus,
                retryLoad,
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
