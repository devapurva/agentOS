import {
    isAgentIconId,
    type Agent,
    type AgentConfiguration,
    type AgentInput,
    type AgentStatus,
} from "@/features/agents/agents-data";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";

const AGENT_COLUMNS =
    "id,user_id,name,description,icon_id,status,provider,model,configuration,created_at,updated_at";

type AgentRow = {
    id: string;
    user_id: string;
    name: string;
    description: string;
    icon_id: string;
    status: string;
    provider: string;
    model: string;
    configuration: AgentConfiguration | null;
    created_at: string;
    updated_at: string;
};

type AgentInsert = {
    user_id: string;
    name: string;
    description: string;
    icon_id: Agent["iconId"];
    status: AgentStatus;
    provider: string;
    model: string;
    configuration: AgentConfiguration | null;
};

type AgentUpdate = Omit<AgentInsert, "user_id">;

function mapConfiguration(
    configuration: AgentConfiguration | undefined,
): AgentConfiguration | null {
    if (!configuration) return null;

    return {
        category: configuration.category,
        systemInstructions: configuration.systemInstructions,
        temperature: configuration.temperature,
        maxOutputTokens: configuration.maxOutputTokens,
        responseStyle: configuration.responseStyle,
        structuredResponses: configuration.structuredResponses,
        webResearch: configuration.webResearch,
        conversationContext: configuration.conversationContext,
    };
}

function mapAgentRow(row: AgentRow): Agent {
    if (!isAgentIconId(row.icon_id)) {
        throw new Error(`Agent ${row.id} has an unsupported icon.`);
    }
    if (row.status !== "Active" && row.status !== "Inactive") {
        throw new Error(`Agent ${row.id} has an unsupported status.`);
    }

    return {
        id: row.id,
        name: row.name,
        description: row.description,
        iconId: row.icon_id,
        status: row.status,
        provider: row.provider,
        model: row.model,
        configuration: mapConfiguration(row.configuration ?? undefined) ?? undefined,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        // Execution metrics are display-only and are not stored in public.agents.
        tasks: 0,
        lastActive: "Not connected",
        successRate: "—",
        updated: `Updated ${new Date(row.updated_at).toLocaleDateString()}`,
        history: [],
    };
}

function mapAgentInsert(agent: AgentInput, userId: string): AgentInsert {
    return {
        user_id: userId,
        name: agent.name,
        description: agent.description,
        icon_id: agent.iconId,
        status: agent.status,
        provider: agent.provider,
        model: agent.model,
        configuration: mapConfiguration(agent.configuration),
    };
}

function mapAgentUpdate(agent: Agent): AgentUpdate {
    return {
        name: agent.name,
        description: agent.description,
        icon_id: agent.iconId,
        status: agent.status,
        provider: agent.provider,
        model: agent.model,
        configuration: mapConfiguration(agent.configuration),
    };
}

async function getAuthenticatedUserId(expectedUserId?: string) {
    const supabase = createSupabaseBrowserClient();
    const {
        data: { user },
        error,
    } = await supabase.auth.getUser();

    if (error) throw new Error(`Could not verify your session: ${error.message}`);
    if (!user) throw new Error("You must be signed in to manage agents.");
    if (expectedUserId !== undefined && user.id !== expectedUserId) {
        throw new Error("Your session changed. Please reload the workspace.");
    }

    return { supabase, userId: user.id };
}

async function insertAgent(
    supabase: ReturnType<typeof createSupabaseBrowserClient>,
    agent: AgentInput,
    userId: string,
) {
    const { data, error } = await supabase
        .from("agents")
        .insert(mapAgentInsert(agent, userId))
        .select(AGENT_COLUMNS)
        .single()
        .overrideTypes<AgentRow, { merge: false }>();

    if (error) throw new Error(`Could not create agent: ${error.message}`);
    return mapAgentRow(data);
}

async function getOwnedAgent(
    supabase: ReturnType<typeof createSupabaseBrowserClient>,
    id: string,
    userId: string,
) {
    const { data, error } = await supabase
        .from("agents")
        .select(AGENT_COLUMNS)
        .eq("id", id)
        .eq("user_id", userId)
        .maybeSingle()
        .overrideTypes<AgentRow, { merge: false }>();

    if (error) throw new Error(`Could not load agent: ${error.message}`);
    if (!data) throw new Error("This agent is no longer available.");
    return mapAgentRow(data);
}

export async function fetchAgents(expectedUserId?: string) {
    const { supabase, userId } = await getAuthenticatedUserId(expectedUserId);
    const { data, error } = await supabase
        .from("agents")
        .select(AGENT_COLUMNS)
        .eq("user_id", userId)
        .order("created_at", { ascending: false })
        .overrideTypes<AgentRow[], { merge: false }>();

    if (error) throw new Error(`Could not load agents: ${error.message}`);
    return {
        userId,
        agents: data.map(mapAgentRow),
    };
}

export async function createAgent(agent: AgentInput, expectedUserId: string) {
    const { supabase, userId } =
        await getAuthenticatedUserId(expectedUserId);
    return insertAgent(supabase, agent, userId);
}

export async function updateAgent(agent: Agent, expectedUserId: string) {
    const { supabase, userId } =
        await getAuthenticatedUserId(expectedUserId);
    const { data, error } = await supabase
        .from("agents")
        .update(mapAgentUpdate(agent))
        .eq("id", agent.id)
        .eq("user_id", userId)
        .select(AGENT_COLUMNS)
        .maybeSingle()
        .overrideTypes<AgentRow, { merge: false }>();

    if (error) throw new Error(`Could not update agent: ${error.message}`);
    if (!data) throw new Error("This agent is no longer available to update.");
    return mapAgentRow(data);
}

export async function deleteAgent(id: string, expectedUserId: string) {
    const { supabase, userId } =
        await getAuthenticatedUserId(expectedUserId);
    const { data, error } = await supabase
        .from("agents")
        .delete()
        .eq("id", id)
        .eq("user_id", userId)
        .select(AGENT_COLUMNS)
        .maybeSingle()
        .overrideTypes<AgentRow, { merge: false }>();

    if (error) throw new Error(`Could not delete agent: ${error.message}`);
    if (!data) throw new Error("This agent is no longer available to delete.");
    return mapAgentRow(data);
}

export async function duplicateAgent(id: string, expectedUserId: string) {
    const { supabase, userId } =
        await getAuthenticatedUserId(expectedUserId);
    const sourceAgent = await getOwnedAgent(supabase, id, userId);
    const { data, error } = await supabase
        .from("agents")
        .select("name")
        .eq("user_id", userId)
        .overrideTypes<{ name: string }[], { merge: false }>();

    if (error) throw new Error(`Could not check agent names: ${error.message}`);

    const existingNames = new Set(
        data.map(({ name }) => name.toLocaleLowerCase()),
    );
    const baseName = `Copy of ${sourceAgent.name}`;
    let name = baseName;
    let suffix = 2;
    while (existingNames.has(name.toLocaleLowerCase())) {
        name = `${baseName} (${suffix})`;
        suffix += 1;
    }

    const duplicate: AgentInput = {
        name,
        description: sourceAgent.description,
        iconId: sourceAgent.iconId,
        status: "Inactive",
        provider: sourceAgent.provider,
        model: sourceAgent.model,
        configuration: sourceAgent.configuration,
    };
    return insertAgent(supabase, duplicate, userId);
}

export async function updateAgentStatus(
    id: string,
    status: AgentStatus,
    expectedUserId: string,
) {
    const { supabase, userId } =
        await getAuthenticatedUserId(expectedUserId);
    const { data, error } = await supabase
        .from("agents")
        .update({ status })
        .eq("id", id)
        .eq("user_id", userId)
        .select(AGENT_COLUMNS)
        .maybeSingle()
        .overrideTypes<AgentRow, { merge: false }>();

    if (error) throw new Error(`Could not update agent status: ${error.message}`);
    if (!data) throw new Error("This agent is no longer available to update.");
    return mapAgentRow(data);
}
