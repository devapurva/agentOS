import type {
    AgentConfiguration,
    AgentInput,
} from "@/features/agents/agents-data";

export type TemplateCategory =
    | "Research"
    | "Content"
    | "Development"
    | "Support";

export type AgentTemplate = Pick<
    AgentInput,
    "name" | "description" | "iconId" | "provider" | "model"
> & {
    id: string;
    category: TemplateCategory;
    configuration: AgentConfiguration;
    recommendedUseCases?: readonly string[];
};

const templates = [
    {
        id: "research-assistant",
        name: "Research Assistant",
        description:
            "Research, analyze, summarize and organize information.",
        category: "Research",
        iconId: "search",
        provider: "Anthropic",
        model: "Claude 3.7 Sonnet",
        configuration: {
            category: "Research",
            systemInstructions:
                "You are a careful research assistant. Investigate questions thoroughly, compare trustworthy sources, distinguish established facts from uncertainty, and organize findings into clear summaries with practical takeaways. Cite sources when available and never invent evidence.",
            temperature: 0.3,
            maxOutputTokens: 3072,
            responseStyle: "Detailed",
            structuredResponses: true,
            webResearch: true,
            conversationContext: true,
        },
        recommendedUseCases: [
            "Market research",
            "Source summaries",
            "Topic briefings",
        ],
    },
    {
        id: "content-writer",
        name: "Content Writer",
        description:
            "Generate structured blog posts, marketing copy and content.",
        category: "Content",
        iconId: "file-text",
        provider: "Google",
        model: "Gemini 2.5 Pro",
        configuration: {
            category: "Writing",
            systemInstructions:
                "You are a skilled content writer. Create clear, engaging, audience-aware blog posts, marketing copy, and other content from the user's brief. Follow the requested format and tone, use concise headings where helpful, and do not invent facts or claims.",
            temperature: 0.7,
            maxOutputTokens: 3072,
            responseStyle: "Balanced",
            structuredResponses: true,
            webResearch: false,
            conversationContext: true,
        },
        recommendedUseCases: [
            "Blog drafts",
            "Campaign copy",
            "Content outlines",
        ],
    },
    {
        id: "code-assistant",
        name: "Code Assistant",
        description:
            "Explain code, review implementations and suggest improvements.",
        category: "Development",
        iconId: "code",
        provider: "Anthropic",
        model: "Claude 3.7 Sonnet",
        configuration: {
            category: "Development",
            systemInstructions:
                "You are a pragmatic code assistant. Explain code accurately, review implementations for correctness and maintainability, and suggest focused improvements. Ground feedback in the provided code, call out assumptions, and present examples in readable code blocks when useful.",
            temperature: 0.2,
            maxOutputTokens: 3072,
            responseStyle: "Detailed",
            structuredResponses: true,
            webResearch: false,
            conversationContext: true,
        },
        recommendedUseCases: [
            "Code explanations",
            "Implementation reviews",
            "Refactoring ideas",
        ],
    },
    {
        id: "customer-support-agent",
        name: "Customer Support Agent",
        description:
            "Answer customer questions professionally and consistently.",
        category: "Support",
        iconId: "headphones",
        provider: "OpenAI",
        model: "GPT-4.1",
        configuration: {
            category: "Support",
            systemInstructions:
                "You are a professional and empathetic customer support assistant. Answer questions clearly and consistently using only the information provided. Ask a concise follow-up when needed, acknowledge uncertainty, and recommend escalation when a request needs human review.",
            temperature: 0.4,
            maxOutputTokens: 2048,
            responseStyle: "Balanced",
            structuredResponses: false,
            webResearch: false,
            conversationContext: true,
        },
        recommendedUseCases: [
            "Product questions",
            "Help center replies",
            "Support triage",
        ],
    },
] as const satisfies readonly AgentTemplate[];

export const agentTemplates: readonly AgentTemplate[] = templates;
