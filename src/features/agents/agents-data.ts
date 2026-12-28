export type AgentStatus = "Active" | "Inactive";
export type AgentStatusFilter = "All" | AgentStatus;
export const agentIconIds = [
    "bot",
    "code",
    "file-text",
    "headphones",
    "mail",
    "search",
    "sparkles",
    "users",
] as const;
export type AgentIconId = (typeof agentIconIds)[number];

export type AgentExecution = {
    title: string;
    date: string;
    duration: string;
    result: "Succeeded" | "Failed";
};

export type AgentCategory =
    | "Research"
    | "Writing"
    | "Support"
    | "Development"
    | "Analysis";

export type AgentResponseStyle = "Concise" | "Balanced" | "Detailed";

export const agentModelOptions = {
    Anthropic: ["Claude 3.7 Sonnet", "Claude 3.5 Haiku"],
    OpenAI: ["GPT-4.1", "GPT-4.1 mini"],
    Google: ["Gemini 2.5 Pro", "Gemini 2.0 Flash"],
} as const;

export type AgentProvider = keyof typeof agentModelOptions;

export type AgentConfiguration = {
    category: AgentCategory;
    systemInstructions: string;
    temperature: number;
    maxOutputTokens: number;
    responseStyle: AgentResponseStyle;
    structuredResponses: boolean;
    webResearch: boolean;
    conversationContext: boolean;
};

export type Agent = {
    id: string;
    name: string;
    description: string;
    iconId: AgentIconId;
    createdAt?: string;
    updatedAt?: string;
    status: AgentStatus;
    provider: string;
    model: string;
    tasks: number;
    lastActive: string;
    successRate: string;
    updated: string;
    history: AgentExecution[];
    configuration?: AgentConfiguration;
};

export type AgentInput = Pick<
    Agent,
    | "name"
    | "description"
    | "iconId"
    | "status"
    | "provider"
    | "model"
    | "configuration"
>;

export function isAgentIconId(value: unknown): value is AgentIconId {
    return (
        typeof value === "string" &&
        agentIconIds.some((iconId) => iconId === value)
    );
}

export const agents: Agent[] = [
    {
        id: "research-assistant",
        name: "Research Assistant",
        description:
            "Finds credible sources and turns complex topics into concise research briefs.",
        iconId: "search",
        status: "Active",
        provider: "Anthropic",
        model: "Claude 3.7 Sonnet",
        tasks: 1248,
        lastActive: "2 min ago",
        successRate: "98.4%",
        updated: "Updated 2 days ago",
        history: [
            {
                title: "Summarize Q3 customer feedback",
                date: "2 min ago",
                duration: "12.4s",
                result: "Succeeded",
            },
            {
                title: "Compare market entrants in fintech",
                date: "28 min ago",
                duration: "34.1s",
                result: "Succeeded",
            },
            {
                title: "Find recent research on retrieval systems",
                date: "Yesterday",
                duration: "18.7s",
                result: "Succeeded",
            },
        ],
    },
    {
        id: "customer-support",
        name: "Customer Support Agent",
        description:
            "Resolves common customer questions with clear, on-brand responses.",
        iconId: "headphones",
        status: "Active",
        provider: "OpenAI",
        model: "GPT-4.1",
        tasks: 986,
        lastActive: "8 min ago",
        successRate: "96.7%",
        updated: "Updated 5 days ago",
        history: [
            {
                title: "Draft a reply to a support ticket",
                date: "8 min ago",
                duration: "7.2s",
                result: "Succeeded",
            },
            {
                title: "Explain an invoice adjustment request",
                date: "1 hr ago",
                duration: "9.6s",
                result: "Succeeded",
            },
            {
                title: "Escalate an account access issue",
                date: "Yesterday",
                duration: "5.8s",
                result: "Failed",
            },
        ],
    },
    {
        id: "code-review",
        name: "Code Review Agent",
        description:
            "Reviews pull requests for correctness, maintainability, and security issues.",
        iconId: "code",
        status: "Active",
        provider: "Anthropic",
        model: "Claude 3.7 Sonnet",
        tasks: 742,
        lastActive: "24 min ago",
        successRate: "99.1%",
        updated: "Updated 1 week ago",
        history: [
            {
                title: "Review a billing service change",
                date: "24 min ago",
                duration: "21.3s",
                result: "Succeeded",
            },
            {
                title: "Check null handling in a service",
                date: "3 hr ago",
                duration: "17.9s",
                result: "Succeeded",
            },
        ],
    },
    {
        id: "content-writer",
        name: "Content Writer",
        description:
            "Creates polished first drafts for product updates, newsletters, and campaigns.",
        iconId: "file-text",
        status: "Active",
        provider: "Google",
        model: "Gemini 2.5 Pro",
        tasks: 518,
        lastActive: "1 hr ago",
        successRate: "97.2%",
        updated: "Updated 3 days ago",
        history: [
            {
                title: "Draft a product update",
                date: "1 hr ago",
                duration: "14.8s",
                result: "Succeeded",
            },
            {
                title: "Create launch email options",
                date: "Yesterday",
                duration: "19.2s",
                result: "Succeeded",
            },
        ],
    },
    {
        id: "data-analyst",
        name: "Data Analyst",
        description:
            "Answers business questions with structured analysis and readable summaries.",
        iconId: "sparkles",
        status: "Active",
        provider: "OpenAI",
        model: "GPT-4.1",
        tasks: 326,
        lastActive: "3 hr ago",
        successRate: "94.8%",
        updated: "Updated 6 days ago",
        history: [
            {
                title: "Compare weekly activation cohorts",
                date: "3 hr ago",
                duration: "16.4s",
                result: "Succeeded",
            },
            {
                title: "Summarize trial conversion by region",
                date: "Yesterday",
                duration: "11.2s",
                result: "Succeeded",
            },
        ],
    },
    {
        id: "lead-qualification",
        name: "Lead Qualification Agent",
        description:
            "Prioritizes inbound leads using fit signals and qualification criteria.",
        iconId: "users",
        status: "Inactive",
        provider: "Anthropic",
        model: "Claude 3.5 Haiku",
        tasks: 204,
        lastActive: "4 days ago",
        successRate: "92.6%",
        updated: "Updated 2 weeks ago",
        history: [
            {
                title: "Score an inbound lead",
                date: "4 days ago",
                duration: "6.1s",
                result: "Succeeded",
            },
            {
                title: "Qualify a product demo request",
                date: "5 days ago",
                duration: "8.4s",
                result: "Succeeded",
            },
        ],
    },
    {
        id: "documentation",
        name: "Documentation Assistant",
        description:
            "Keeps technical guides consistent, accurate, and easy to navigate.",
        iconId: "bot",
        status: "Inactive",
        provider: "Google",
        model: "Gemini 2.0 Flash",
        tasks: 86,
        lastActive: "2 weeks ago",
        successRate: "98.8%",
        updated: "Updated 1 month ago",
        history: [
            {
                title: "Refresh an API authentication guide",
                date: "2 weeks ago",
                duration: "10.6s",
                result: "Succeeded",
            },
        ],
    },
    {
        id: "email-assistant",
        name: "Email Assistant",
        description:
            "Prepares thoughtful, context-aware replies for your review.",
        iconId: "mail",
        status: "Inactive",
        provider: "OpenAI",
        model: "GPT-4.1 mini",
        tasks: 0,
        lastActive: "Never",
        successRate: "—",
        updated: "Created 3 days ago",
        history: [],
    },
];
