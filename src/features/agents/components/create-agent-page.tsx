"use client";

import { createElement, useMemo, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import {
    ArrowLeft,
    Check,
    ChevronDown,
    Lightbulb,
} from "lucide-react";
import {
    type Agent,
    type AgentInput,
    type AgentCategory,
    type AgentIconId,
    type AgentResponseStyle,
} from "@/features/agents/agents-data";
import { getAgentIcon } from "@/features/agents/agent-icons";
import { useAgents } from "@/features/agents/agents-context";
import type { AgentTemplate } from "@/features/templates/templates-data";

const categories: AgentCategory[] = [
    "Research",
    "Writing",
    "Support",
    "Development",
    "Analysis",
];

const modelOptions = {
    Anthropic: ["Claude 3.7 Sonnet", "Claude 3.5 Haiku"],
    OpenAI: ["GPT-4.1", "GPT-4.1 mini"],
    Google: ["Gemini 2.5 Pro", "Gemini 2.0 Flash"],
} as const;

const avatarOptions = [
    { label: "Bot", iconId: "bot" },
    { label: "Research", iconId: "search" },
    { label: "Writing", iconId: "file-text" },
    { label: "Support", iconId: "headphones" },
    { label: "Development", iconId: "code" },
    { label: "Creative", iconId: "sparkles" },
    { label: "Team", iconId: "users" },
    { label: "Email", iconId: "mail" },
] as const satisfies readonly {
    label: string;
    iconId: AgentIconId;
}[];

const instructionStarters = [
    {
        label: "Research analyst",
        text: "You are a thorough research analyst. Evaluate sources carefully, distinguish facts from opinions, and summarize findings with clear citations and practical takeaways.",
    },
    {
        label: "Helpful support",
        text: "You are a thoughtful customer support specialist. Listen carefully, answer with empathy, and give clear step-by-step guidance. If you are unsure, say so and recommend the right next step.",
    },
    {
        label: "Writing partner",
        text: "You are a skilled writing partner. Match the requested audience and tone, prioritize clarity, and keep every draft focused on its intended purpose.",
    },
] as const;

const fieldClass =
    "h-10 w-full min-w-0 rounded-lg bg-background px-3 text-sm text-foreground outline-none transition placeholder:text-muted-foreground";
const standardFieldStateClass =
    "border border-input focus:border-ring focus:ring-2 focus:ring-ring/20";
const invalidFieldStateClass =
    "border-2 border-destructive focus:border-destructive focus:ring-2 focus:ring-destructive/20";
const labelClass = "text-[13px] font-medium text-foreground";
const helpClass = "text-xs leading-relaxed text-muted-foreground";
const validationErrorClass = "text-xs leading-relaxed text-destructive";

type Provider = keyof typeof modelOptions;
type CapabilityKey =
    | "structuredResponses"
    | "webResearch"
    | "conversationContext";

type AgentFormPageProps =
    | {
          mode: "create";
          agent?: never;
          template?: AgentTemplate;
          templateNotFound?: boolean;
      }
    | {
          mode: "edit";
          agent: Agent;
          template?: never;
          templateNotFound?: never;
      };

function isAgentCategory(value: string): value is AgentCategory {
    return categories.some((category) => category === value);
}

function isProvider(value: string): value is Provider {
    return Object.keys(modelOptions).some((provider) => provider === value);
}

function getErrorMessage(error: unknown) {
    return error instanceof Error ? error.message : "An unexpected error occurred.";
}

function SectionHeading({
    number,
    title,
    description,
}: {
    number: string;
    title: string;
    description: string;
}) {
    return (
        <div className="mb-5 flex items-start gap-3">
            <span className="flex size-7 shrink-0 items-center justify-center rounded-lg border border-border bg-muted/60 text-[11px] font-semibold text-muted-foreground">
                {number}
            </span>
            <div>
                <h2 className="text-sm font-semibold tracking-[-0.02em]">
                    {title}
                </h2>
                <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                    {description}
                </p>
            </div>
        </div>
    );
}

export function CreateAgentPage({
    template,
    templateNotFound = false,
}: {
    template?: AgentTemplate;
    templateNotFound?: boolean;
}) {
    return (
        <AgentFormPage
            mode="create"
            template={template}
            templateNotFound={templateNotFound}
        />
    );
}

export function AgentFormPage({
    mode,
    agent,
    template,
    templateNotFound = false,
}: AgentFormPageProps) {
    const router = useRouter();
    const {
        addAgent,
        updateAgent,
        isHydrationReady,
        loadStatus,
        loadError,
        retryLoad,
        isCreating,
    } = useAgents();
    const initialProvider =
        template && isProvider(template.provider)
            ? template.provider
            : agent && isProvider(agent.provider)
              ? agent.provider
              : "Anthropic";
    const templateIconId = template?.iconId ?? agent?.iconId;
    const initialIcon =
        templateIconId &&
        avatarOptions.find((option) => option.iconId === templateIconId);
    const [name, setName] = useState(template?.name ?? agent?.name ?? "");
    const [description, setDescription] = useState(
        template?.description ?? agent?.description ?? "",
    );
    const [category, setCategory] = useState<AgentCategory>(
        template?.configuration.category ??
            agent?.configuration?.category ??
            "Research",
    );
    const [avatar, setAvatar] =
        useState<(typeof avatarOptions)[number]["label"]>(
            initialIcon?.label ?? "Bot",
        );
    const [instructions, setInstructions] = useState(
        template?.configuration.systemInstructions ??
            agent?.configuration?.systemInstructions ??
            "",
    );
    const [provider, setProvider] = useState<Provider>(initialProvider);
    const [model, setModel] = useState<string>(
        template &&
            template.provider === initialProvider &&
            modelOptions[initialProvider].some(
                (option) => option === template.model,
            )
            ? template.model
            : agent &&
                agent.provider === initialProvider &&
                modelOptions[initialProvider].some(
                    (option) => option === agent.model,
                )
              ? agent.model
              : modelOptions[initialProvider][0],
    );
    const [temperature, setTemperature] = useState(
        template?.configuration.temperature ??
            agent?.configuration?.temperature ??
            0.4,
    );
    const [tokens, setTokens] = useState(
        String(
            template?.configuration.maxOutputTokens ??
                agent?.configuration?.maxOutputTokens ??
                2048,
        ),
    );
    const [responseStyle, setResponseStyle] =
        useState<AgentResponseStyle>(
            template?.configuration.responseStyle ??
                agent?.configuration?.responseStyle ??
                "Balanced",
        );
    const [capabilities, setCapabilities] = useState<
        Record<CapabilityKey, boolean>
    >({
        structuredResponses:
            template?.configuration.structuredResponses ??
            agent?.configuration?.structuredResponses ??
            false,
        webResearch:
            template?.configuration.webResearch ??
            agent?.configuration?.webResearch ??
            true,
        conversationContext:
            template?.configuration.conversationContext ??
            agent?.configuration?.conversationContext ??
            true,
    });
    const [attemptedSave, setAttemptedSave] = useState(false);
    const [saveError, setSaveError] = useState("");
    const [isSaving, setIsSaving] = useState(false);

    const selectedAvatar =
        avatarOptions.find((option) => option.label === avatar) ??
        avatarOptions[0];
    const enabledCapabilities = useMemo(
        () =>
            [
                capabilities.structuredResponses &&
                    "Structured responses",
                capabilities.webResearch && "Web research",
                capabilities.conversationContext &&
                    "Conversation context",
            ].filter((capability): capability is string => Boolean(capability)),
        [capabilities],
    );
    const validTokens =
        Number.isInteger(Number(tokens)) &&
        Number(tokens) >= 1 &&
        Number(tokens) <= 32768;
    const nameInvalid = attemptedSave && !name.trim();
    const instructionsInvalid = attemptedSave && !instructions.trim();
    const tokensInvalid = attemptedSave && !validTokens;

    const updateProvider = (nextProvider: Provider) => {
        setProvider(nextProvider);
        setModel(modelOptions[nextProvider][0]);
    };

    const updateCapability = (key: CapabilityKey, value: boolean) => {
        setCapabilities((current) => ({ ...current, [key]: value }));
    };

    const formId = "agent-form";
    const saveLabel = mode === "create" ? "Save Agent" : "Save Changes";
    const returnHref =
        mode === "edit" ? `/agents/${agent.id}` : "/agents";
    const handleCancel = () => router.push(returnHref);

    const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        if (isSaving || (mode === "create" && isCreating)) return;
        setAttemptedSave(true);
        setSaveError("");
        if (!name.trim() || !instructions.trim() || !validTokens) return;
        if (!isHydrationReady) {
            setSaveError(
                loadStatus === "error"
                    ? `Agent data could not be loaded: ${loadError}`
                    : "Agent data is still loading. Please try again.",
            );
            return;
        }

        const configuration = {
            category,
            systemInstructions: instructions.trim(),
            temperature,
            maxOutputTokens: Number(tokens),
            responseStyle,
            ...capabilities,
        };

        if (mode === "edit") {
            const updatedAgent: Agent = {
                ...agent,
                name: name.trim(),
                description: description.trim(),
                iconId: selectedAvatar.iconId,
                provider,
                model,
                configuration,
            };
            setIsSaving(true);
            try {
                const savedAgent = await updateAgent(updatedAgent);
                router.push(`/agents/${savedAgent.id}`);
            } catch (error) {
                setSaveError(
                    `Could not save changes: ${getErrorMessage(error)}`,
                );
            } finally {
                setIsSaving(false);
            }
            return;
        }

        const newAgent: AgentInput = {
            name: name.trim(),
            description: description.trim(),
            iconId: selectedAvatar.iconId,
            status: "Inactive",
            provider,
            model,
            configuration,
        };

        setIsSaving(true);
        try {
            const savedAgent = await addAgent(newAgent);
            router.push(`/agents/${savedAgent.id}`);
        } catch (error) {
            setSaveError(`Could not create agent: ${getErrorMessage(error)}`);
        } finally {
            setIsSaving(false);
        }
    };

    const toggleOptions: {
        key: CapabilityKey;
        label: string;
        detail: string;
    }[] = [
        {
            key: "structuredResponses",
            label: "Structured responses",
            detail: "Prefer organized output such as lists and sections.",
        },
        {
            key: "webResearch",
            label: "Web research",
            detail: "Set a preference for research when this is supported.",
        },
        {
            key: "conversationContext",
            label: "Conversation context",
            detail: "Use previous messages as context for responses.",
        },
    ];

    return (
        <div className="mx-auto flex min-w-0 max-w-6xl flex-col gap-6 pb-32 sm:pb-8">
            <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
                <div className="min-w-0">
                    <button
                        type="button"
                        onClick={handleCancel}
                        className="mb-4 inline-flex min-h-9 items-center gap-2 rounded-lg px-2 text-xs font-medium text-muted-foreground transition hover:bg-accent hover:text-foreground"
                    >
                        <ArrowLeft className="size-4" aria-hidden="true" />
                        {mode === "create" ? "Agents" : "Agent details"}
                    </button>
                    <h1 className="text-balance text-[28px] font-semibold tracking-[-0.045em] sm:text-[32px]">
                        {mode === "create" ? "Create Agent" : "Edit Agent"}
                    </h1>
                    <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
                        {mode === "create"
                            ? "Configure your agent's identity, instructions, and behavior."
                            : "Update your agent's identity, instructions, and behavior."}
                    </p>
                    {mode === "create" && template && (
                        <p className="mt-3 inline-flex rounded-full border border-primary/25 bg-primary/10 px-2.5 py-1 text-xs font-medium text-primary">
                            Creating from {template.name} template
                        </p>
                    )}
                </div>
                <div className="hidden items-center justify-end sm:flex">
                    <FormActions
                        formId={formId}
                        saveLabel={
                            isSaving
                                ? mode === "create"
                                    ? "Creating..."
                                    : "Saving..."
                                : saveLabel
                        }
                        disabled={
                            !isHydrationReady ||
                            isSaving ||
                            (mode === "create" && isCreating)
                        }
                        onCancel={handleCancel}
                    />
                </div>
            </div>

            <form
                id={formId}
                onSubmit={handleSubmit}
                noValidate
                className="grid min-w-0 items-start gap-5 lg:grid-cols-[minmax(0,1fr)_320px]"
            >
                <div className="flex min-w-0 flex-col gap-5">
                    {mode === "create" && templateNotFound && (
                        <p
                            role="status"
                            className="rounded-lg border border-border bg-muted/40 px-3.5 py-3 text-xs text-muted-foreground"
                        >
                            That template could not be found. You can create a
                            new agent from a blank form.
                        </p>
                    )}
                    {loadStatus === "error" && (
                        <div
                            role="alert"
                            className="rounded-lg border border-destructive/30 bg-card px-3.5 py-3 text-xs text-muted-foreground"
                        >
                            <p>Agent data could not be loaded: {loadError}</p>
                            <button
                                type="button"
                                onClick={retryLoad}
                                className="mt-2 font-medium text-primary hover:underline"
                            >
                                Try again
                            </button>
                        </div>
                    )}
                    <section className="min-w-0 rounded-xl border border-border/80 bg-card p-4 sm:p-6">
                        <SectionHeading
                            number="01"
                            title="Basic information"
                            description="Give your agent a name and a clear purpose."
                        />
                        <div className="flex flex-col gap-5">
                            <div className="flex min-w-0 flex-col gap-2">
                                <label htmlFor="agent-name" className={labelClass}>
                                    Agent name{" "}
                                    <span className="text-destructive">*</span>
                                </label>
                                <input
                                    id="agent-name"
                                    value={name}
                                    onChange={(event) =>
                                        setName(event.target.value)
                                    }
                                    placeholder="e.g. Research Assistant"
                                    maxLength={60}
                                    aria-invalid={nameInvalid}
                                    aria-describedby={
                                        nameInvalid
                                            ? "agent-name-error"
                                            : "agent-name-help"
                                    }
                                    className={`${fieldClass} ${
                                        nameInvalid
                                            ? invalidFieldStateClass
                                            : standardFieldStateClass
                                    }`}
                                />
                                {nameInvalid ? (
                                    <p
                                        id="agent-name-error"
                                        className={validationErrorClass}
                                    >
                                        Enter a name for your agent.
                                    </p>
                                ) : (
                                    <p
                                        id="agent-name-help"
                                        className={helpClass}
                                    >
                                        Choose a short, recognizable name. Up
                                        to 60 characters.
                                    </p>
                                )}
                            </div>
                            <div className="flex min-w-0 flex-col gap-2">
                                <label
                                    htmlFor="agent-description"
                                    className={labelClass}
                                >
                                    Description{" "}
                                    <span className="font-normal text-muted-foreground">
                                        (optional)
                                    </span>
                                </label>
                                <textarea
                                    id="agent-description"
                                    value={description}
                                    onChange={(event) =>
                                        setDescription(event.target.value)
                                    }
                                    placeholder="What will this agent help with?"
                                    maxLength={180}
                                    rows={2}
                                    className="w-full min-w-0 resize-y rounded-lg border border-input bg-background px-3 py-2.5 text-sm leading-relaxed text-foreground outline-none transition placeholder:text-muted-foreground focus:border-ring focus:ring-2 focus:ring-ring/20"
                                />
                                <p className={helpClass}>
                                    A quick summary that helps your team
                                    understand the agent&apos;s purpose.
                                </p>
                            </div>
                            <div className="grid min-w-0 gap-5 sm:grid-cols-2">
                                <div className="flex min-w-0 flex-col gap-2">
                                    <span className={labelClass}>
                                        Agent icon
                                    </span>
                                    <div
                                        className="flex flex-wrap gap-2"
                                        role="group"
                                        aria-label="Select agent icon"
                                    >
                                        {avatarOptions.map(
                                            ({ label, iconId }) => {
                                                return (
                                                    <button
                                                        type="button"
                                                        key={label}
                                                        onClick={() =>
                                                            setAvatar(label)
                                                        }
                                                        aria-label={`${label} icon`}
                                                        aria-pressed={
                                                            avatar === label
                                                        }
                                                        className={`flex size-10 items-center justify-center rounded-lg border transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                                                            avatar === label
                                                                ? "border-primary bg-primary/10 text-primary"
                                                                : "border-border bg-background text-muted-foreground hover:bg-accent hover:text-foreground"
                                                        }`}
                                                    >
                                                        {createElement(
                                                            getAgentIcon(iconId),
                                                            {
                                                                className:
                                                                    "size-4",
                                                                "aria-hidden": true,
                                                            },
                                                        )}
                                                    </button>
                                                );
                                            },
                                        )}
                                    </div>
                                </div>
                                <div className="flex min-w-0 flex-col gap-2">
                                    <label
                                        htmlFor="agent-category"
                                        className={labelClass}
                                    >
                                        Category
                                    </label>
                                    <div className="relative">
                                        <select
                                            id="agent-category"
                                            value={category}
                                            onChange={(event) => {
                                                const value =
                                                    event.target.value;
                                                if (isAgentCategory(value)) {
                                                    setCategory(value);
                                                }
                                            }}
                                            className={`${fieldClass} ${standardFieldStateClass} appearance-none pr-9`}
                                        >
                                            {categories.map((option) => (
                                                <option key={option}>
                                                    {option}
                                                </option>
                                            ))}
                                        </select>
                                        <ChevronDown
                                            className="pointer-events-none absolute right-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
                                            aria-hidden="true"
                                        />
                                    </div>
                                </div>
                            </div>
                        </div>
                    </section>

                    <section className="min-w-0 rounded-xl border border-border/80 bg-card p-4 sm:p-6">
                        <SectionHeading
                            number="02"
                            title="System instructions"
                            description="Define the agent's role, behavior, and response style."
                        />
                        <div className="flex min-w-0 flex-col gap-2">
                            <label
                                htmlFor="system-instructions"
                                className={labelClass}
                            >
                                Instructions{" "}
                                <span className="text-destructive">*</span>
                            </label>
                            <textarea
                                id="system-instructions"
                                value={instructions}
                                onChange={(event) =>
                                    setInstructions(event.target.value)
                                }
                                placeholder={
                                    "You are a helpful research assistant.\n\nYour role is to...\n\nWhen responding, you should..."
                                }
                                aria-invalid={instructionsInvalid}
                                aria-describedby={
                                    instructionsInvalid
                                        ? "instructions-error"
                                        : "instructions-help"
                                }
                                rows={9}
                                className={`min-h-56 w-full min-w-0 resize-y rounded-lg bg-background px-4 py-3 font-mono text-[13px] leading-relaxed text-foreground outline-none transition placeholder:text-muted-foreground/70 ${
                                    instructionsInvalid
                                        ? invalidFieldStateClass
                                        : standardFieldStateClass
                                }`}
                            />
                            <div className="flex min-w-0 items-start justify-between gap-3">
                                <p
                                    id={
                                        instructionsInvalid
                                            ? "instructions-error"
                                            : "instructions-help"
                                    }
                                    className={`max-w-lg ${
                                        instructionsInvalid
                                            ? validationErrorClass
                                            : helpClass
                                    }`}
                                >
                                    {instructionsInvalid
                                        ? "Write system instructions to define how your agent should behave."
                                        : "Be specific about the agent's role, goals, constraints, and preferred tone."}
                                </p>
                                <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">
                                    {instructions.length.toLocaleString()}{" "}
                                    characters
                                </span>
                            </div>
                            <div className="flex flex-wrap items-center gap-2 pt-1">
                                <span className="mr-1 inline-flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
                                    <Lightbulb
                                        className="size-3.5"
                                        aria-hidden="true"
                                    />
                                    Start with a template
                                </span>
                                {instructionStarters.map((starter) => (
                                    <button
                                        key={starter.label}
                                        type="button"
                                        onClick={() =>
                                            setInstructions(starter.text)
                                        }
                                        className="min-h-8 rounded-full border border-border bg-background px-3 text-[11px] text-muted-foreground transition hover:border-primary/40 hover:text-foreground"
                                    >
                                        {starter.label}
                                    </button>
                                ))}
                            </div>
                        </div>
                    </section>

                    <section className="min-w-0 rounded-xl border border-border/80 bg-card p-4 sm:p-6">
                        <SectionHeading
                            number="03"
                            title="Model configuration"
                            description="Choose a demonstration model and tune how it responds."
                        />
                        <div className="grid min-w-0 gap-5 sm:grid-cols-2">
                            <div className="flex min-w-0 flex-col gap-2">
                                <label htmlFor="provider" className={labelClass}>
                                    Provider
                                </label>
                                <div className="relative">
                                    <select
                                        id="provider"
                                        value={provider}
                                        onChange={(event) => {
                                            const value = event.target.value;
                                            if (isProvider(value)) {
                                                updateProvider(value);
                                            }
                                        }}
                                        className={`${fieldClass} ${standardFieldStateClass} appearance-none pr-9`}
                                    >
                                        {Object.keys(modelOptions).map(
                                            (option) => (
                                                <option key={option}>
                                                    {option}
                                                </option>
                                            ),
                                        )}
                                    </select>
                                    <ChevronDown
                                        className="pointer-events-none absolute right-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
                                        aria-hidden="true"
                                    />
                                </div>
                                <p className={helpClass}>
                                    Mock options only. No provider connection.
                                </p>
                            </div>
                            <div className="flex min-w-0 flex-col gap-2">
                                <label htmlFor="model" className={labelClass}>
                                    Model
                                </label>
                                <div className="relative">
                                    <select
                                        id="model"
                                        value={model}
                                        onChange={(event) =>
                                            setModel(event.target.value)
                                        }
                                        className={`${fieldClass} ${standardFieldStateClass} appearance-none pr-9`}
                                    >
                                        {modelOptions[provider].map(
                                            (option) => (
                                                <option key={option}>
                                                    {option}
                                                </option>
                                            ),
                                        )}
                                    </select>
                                    <ChevronDown
                                        className="pointer-events-none absolute right-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
                                        aria-hidden="true"
                                    />
                                </div>
                                <p className={helpClass}>
                                    Select a model for this configuration.
                                </p>
                            </div>
                            <div className="flex min-w-0 flex-col gap-2">
                                <div className="flex items-center justify-between gap-3">
                                    <label
                                        htmlFor="temperature"
                                        className={labelClass}
                                    >
                                        Temperature
                                    </label>
                                    <span className="rounded-md bg-muted px-2 py-1 font-mono text-xs tabular-nums">
                                        {temperature.toFixed(2)}
                                    </span>
                                </div>
                                <input
                                    id="temperature"
                                    type="range"
                                    min="0"
                                    max="1"
                                    step="0.05"
                                    value={temperature}
                                    onChange={(event) =>
                                        setTemperature(
                                            Number(event.target.value),
                                        )
                                    }
                                    className="mt-2 h-2 w-full cursor-pointer accent-primary"
                                />
                                <div className="flex justify-between text-[11px] text-muted-foreground">
                                    <span>Precise</span>
                                    <span>Creative</span>
                                </div>
                                <p className={helpClass}>
                                    Lower values are more focused; higher
                                    values add variety.
                                </p>
                            </div>
                            <div className="flex min-w-0 flex-col gap-2">
                                <label
                                    htmlFor="max-tokens"
                                    className={labelClass}
                                >
                                    Maximum output tokens
                                </label>
                                <input
                                    id="max-tokens"
                                    type="number"
                                    min="1"
                                    max="32768"
                                    step="1"
                                    value={tokens}
                                    onChange={(event) =>
                                        setTokens(event.target.value)
                                    }
                                    aria-invalid={tokensInvalid}
                                    aria-describedby={
                                        tokensInvalid
                                            ? "max-tokens-error"
                                            : "max-tokens-help"
                                    }
                                    className={`${fieldClass} tabular-nums ${
                                        tokensInvalid
                                            ? invalidFieldStateClass
                                            : standardFieldStateClass
                                    }`}
                                />
                                <p
                                    id={
                                        tokensInvalid
                                            ? "max-tokens-error"
                                            : "max-tokens-help"
                                    }
                                    className={
                                        tokensInvalid
                                            ? validationErrorClass
                                            : helpClass
                                    }
                                >
                                    {tokensInvalid
                                        ? "Enter a whole number between 1 and 32,768."
                                        : "Limit the length of a single response (1–32,768)."}
                                </p>
                            </div>
                        </div>
                    </section>

                    <section className="min-w-0 rounded-xl border border-border/80 bg-card p-4 sm:p-6">
                        <SectionHeading
                            number="04"
                            title="Agent behavior"
                            description="Set preferences for how this agent should respond."
                        />
                        <div className="flex min-w-0 flex-col gap-5">
                            <fieldset>
                                <legend className={`${labelClass} mb-2`}>
                                    Response style
                                </legend>
                                <div className="grid grid-cols-3 gap-2">
                                    {(
                                        [
                                            "Concise",
                                            "Balanced",
                                            "Detailed",
                                        ] as const
                                    ).map((option) => (
                                        <button
                                            type="button"
                                            key={option}
                                            onClick={() =>
                                                setResponseStyle(option)
                                            }
                                            aria-pressed={
                                                responseStyle === option
                                            }
                                            className={`min-h-10 rounded-lg border px-2 text-xs font-medium transition sm:px-3 ${
                                                responseStyle === option
                                                    ? "border-primary bg-primary/10 text-primary"
                                                    : "border-border bg-background text-muted-foreground hover:bg-accent hover:text-foreground"
                                            }`}
                                        >
                                            {option}
                                        </button>
                                    ))}
                                </div>
                            </fieldset>
                            <div className="divide-y divide-border/70">
                                {toggleOptions.map((option) => (
                                    <label
                                        key={option.key}
                                        className="flex min-h-[68px] cursor-pointer items-center justify-between gap-4 py-3"
                                    >
                                        <span className="min-w-0">
                                            <span className="block text-[13px] font-medium">
                                                {option.label}
                                            </span>
                                            <span className="mt-1 block text-xs leading-relaxed text-muted-foreground">
                                                {option.detail}
                                            </span>
                                        </span>
                                        <span className="relative h-6 w-11 shrink-0">
                                            <input
                                                type="checkbox"
                                                role="switch"
                                                checked={
                                                    capabilities[option.key]
                                                }
                                                aria-checked={
                                                    capabilities[option.key]
                                                }
                                                onChange={(event) =>
                                                    updateCapability(
                                                        option.key,
                                                        event.target.checked,
                                                    )
                                                }
                                                aria-label={option.label}
                                                className="peer absolute inset-0 z-10 size-full cursor-pointer appearance-none opacity-0"
                                            />
                                            <span
                                                aria-hidden="true"
                                                className="pointer-events-none absolute inset-0 rounded-full border border-border bg-muted transition-colors duration-150 peer-checked:border-primary peer-checked:bg-primary peer-focus-visible:ring-2 peer-focus-visible:ring-ring/40"
                                            />
                                            <span
                                                aria-hidden="true"
                                                className="pointer-events-none absolute left-[3px] top-[3px] size-[18px] rounded-full bg-background shadow-sm transition-transform duration-150 ease-out peer-checked:translate-x-5"
                                            />
                                        </span>
                                    </label>
                                ))}
                            </div>
                            <p className="rounded-lg border border-border bg-muted/40 px-3 py-2.5 text-xs leading-relaxed text-muted-foreground">
                                These are configuration preferences only. They
                                do not enable web research or other AI tools.
                            </p>
                        </div>
                    </section>

                    {saveError ||
                    (attemptedSave &&
                        (!name.trim() || !instructions.trim() || !validTokens)) ? (
                        <p role="alert" className="text-xs text-destructive">
                            {saveError ||
                                "Complete the required fields and check the token limit before saving."}
                        </p>
                    ) : null}
                </div>

                <aside
                    aria-label="Configuration preview"
                    className="flex min-w-0 flex-col gap-4 lg:sticky lg:top-5"
                >
                    <section className="min-w-0 overflow-hidden rounded-xl border border-border/80 bg-card">
                        <div className="flex items-center justify-between gap-3 border-b border-border/70 px-4 py-3">
                            <h2 className="text-xs font-semibold">
                                Configuration preview
                            </h2>
                            <span className="rounded-full border border-border bg-muted/60 px-2 py-1 text-[10px] text-muted-foreground">
                                Live
                            </span>
                        </div>
                        <div className="flex min-w-0 flex-col gap-4 p-4">
                            <div className="flex min-w-0 items-center gap-3">
                                <span className="flex size-10 shrink-0 items-center justify-center rounded-xl border border-primary/20 bg-primary/10 text-primary">
                                    {createElement(
                                        getAgentIcon(selectedAvatar.iconId),
                                        {
                                            className: "size-5",
                                            "aria-hidden": true,
                                        },
                                    )}
                                </span>
                                <div className="min-w-0">
                                    <p className="truncate text-sm font-semibold">
                                        {name.trim() || "Your agent name"}
                                    </p>
                                    <p className="mt-0.5 text-xs text-muted-foreground">
                                        {category}
                                    </p>
                                </div>
                            </div>
                            <p className="break-words text-xs leading-relaxed text-muted-foreground">
                                {description.trim() ||
                                    "Your agent description will appear here."}
                            </p>
                            <div className="flex min-w-0 flex-col gap-2 border-t border-border/70 pt-4">
                                <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
                                    Model
                                </p>
                                <PreviewRow
                                    label="Provider"
                                    value={provider}
                                />
                                <PreviewRow label="Model" value={model} />
                                <PreviewRow
                                    label="Temperature"
                                    value={temperature.toFixed(2)}
                                />
                                <PreviewRow
                                    label="Max tokens"
                                    value={tokens || "—"}
                                />
                            </div>
                            <div className="flex min-w-0 flex-col gap-2 border-t border-border/70 pt-4">
                                <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
                                    Behavior
                                </p>
                                <PreviewRow
                                    label="Response style"
                                    value={responseStyle}
                                />
                                <div className="flex flex-wrap gap-1.5">
                                    {enabledCapabilities.length > 0 ? (
                                        enabledCapabilities.map((capability) => (
                                            <span
                                                key={capability}
                                                className="rounded-md border border-border bg-muted/60 px-2 py-1 text-[10px] text-muted-foreground"
                                            >
                                                {capability}
                                            </span>
                                        ))
                                    ) : (
                                        <span className="text-xs text-muted-foreground">
                                            No preferences selected
                                        </span>
                                    )}
                                </div>
                            </div>
                            <div className="flex min-w-0 flex-col gap-2 border-t border-border/70 pt-4">
                                <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
                                    System instructions
                                </p>
                                <p className="line-clamp-5 min-h-10 whitespace-pre-wrap break-words text-xs leading-relaxed text-muted-foreground">
                                    {instructions.trim() ||
                                        "Your system instructions will appear here as you write them."}
                                </p>
                            </div>
                        </div>
                    </section>
                    <div className="rounded-xl border border-border/80 bg-muted/30 p-4">
                        <p className="text-xs font-medium">
                            Saved configuration
                        </p>
                        <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
                            Agent settings are saved to Supabase. Model
                            execution is not connected.
                        </p>
                    </div>
                </aside>
            </form>
            <div
                className="fixed inset-x-0 bottom-0 z-30 border-t border-border bg-background/95 px-4 pt-3 backdrop-blur sm:hidden"
                style={{
                    paddingBottom: "calc(0.75rem + env(safe-area-inset-bottom))",
                }}
            >
                <FormActions
                    mobile
                    formId={formId}
                    saveLabel={
                        isSaving
                            ? mode === "create"
                                ? "Creating..."
                                : "Saving..."
                            : saveLabel
                    }
                    disabled={
                        !isHydrationReady ||
                        isSaving ||
                        (mode === "create" && isCreating)
                    }
                    onCancel={handleCancel}
                />
            </div>
        </div>
    );
}

function FormActions({
    onCancel,
    mobile = false,
    formId,
    saveLabel,
    disabled,
}: {
    onCancel: () => void;
    mobile?: boolean;
    formId: string;
    saveLabel: string;
    disabled: boolean;
}) {
    return (
        <div
            className={`flex gap-2 ${
                mobile ? "w-full" : "items-center justify-end"
            }`}
        >
            <button
                type="button"
                onClick={onCancel}
                className={`rounded-lg border border-border bg-card text-xs font-medium transition hover:bg-accent ${
                    mobile ? "h-12 flex-1" : "h-10 px-4"
                }`}
            >
                Cancel
            </button>
            <button
                type="submit"
                form={formId}
                disabled={disabled}
                className={`inline-flex items-center justify-center gap-2 rounded-lg bg-primary text-xs font-medium text-primary-foreground transition hover:brightness-110 ${
                    mobile ? "h-12 flex-[1.4] px-4" : "h-10 px-4"
                } disabled:cursor-not-allowed disabled:opacity-50`}
            >
                <Check className="size-4" aria-hidden="true" />
                {saveLabel}
            </button>
        </div>
    );
}

function PreviewRow({ label, value }: { label: string; value: string }) {
    return (
        <div className="flex min-w-0 items-center justify-between gap-3">
            <span className="shrink-0 text-xs text-muted-foreground">
                {label}
            </span>
            <span className="truncate text-right text-xs font-medium">
                {value}
            </span>
        </div>
    );
}
