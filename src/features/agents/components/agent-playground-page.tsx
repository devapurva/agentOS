"use client";

import {
    createElement,
    useEffect,
    useRef,
    useState,
    type FormEvent,
} from "react";
import Link from "next/link";
import {
    ArrowLeft,
    Bot,
    CircleAlert,
    LoaderCircle,
    Play,
    RotateCcw,
    Send,
    Sparkles,
    UserRound,
} from "lucide-react";
import { useAgents } from "@/features/agents/agents-context";
import { getAgentIcon } from "@/features/agents/agent-icons";
import type { AIConversationMessage } from "@/lib/ai/types";

const MAX_PROMPT_LENGTH = 4_000;
const MAX_CONTEXT_MESSAGES = 12;

type ConversationMessage = AIConversationMessage & {
    id: string;
    provider?: string;
    executionId?: string;
};

type ConversationState = {
    agentId: string;
    messages: ConversationMessage[];
};

type APIResponse = {
    data?: {
        response?: unknown;
        provider?: unknown;
        executionId?: unknown;
        historySaved?: unknown;
        historyWarning?: unknown;
    } | null;
    error?: {
        message?: unknown;
        historySaved?: unknown;
    } | null;
};

const FAILED_RUN_HISTORY_WARNING =
    "The run failed, and this failed run could not be saved to execution history.";

class RunRequestError extends Error {
    constructor(
        message: string,
        readonly historyNotSaved: boolean,
    ) {
        super(message);
        this.name = "RunRequestError";
    }
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null;
}

function getErrorMessage(payload: unknown) {
    if (
        isRecord(payload) &&
        isRecord(payload.error) &&
        typeof payload.error.message === "string"
    ) {
        return payload.error.message;
    }

    return "The AI provider could not complete this request. Please try again.";
}

function isHistoryNotSaved(payload: unknown) {
    return (
        isRecord(payload) &&
        isRecord(payload.error) &&
        payload.error.historySaved === false
    );
}

function getResponse(payload: unknown) {
    if (
        !isRecord(payload) ||
        !isRecord(payload.data) ||
        typeof payload.data.response !== "string" ||
        !payload.data.response.trim()
    ) {
        throw new Error(
            "The AI provider returned an invalid response. Please try again.",
        );
    }

    return {
        response: payload.data.response,
        provider:
            typeof payload.data.provider === "string"
                ? payload.data.provider
                : undefined,
        executionId:
            typeof payload.data.executionId === "string"
                ? payload.data.executionId
                : undefined,
        historyWarning:
            typeof payload.data.historyWarning === "string" &&
            payload.data.historyWarning.trim()
                ? payload.data.historyWarning
                : undefined,
    };
}

export function AgentPlaygroundPage({ agentId }: { agentId: string }) {
    const { agents, loadStatus, loadError, retryLoad } = useAgents();
    const [conversation, setConversation] = useState<ConversationState>({
        agentId,
        messages: [],
    });
    const [prompt, setPrompt] = useState("");
    const [errorMessage, setErrorMessage] = useState("");
    const [historyNotice, setHistoryNotice] = useState("");
    const [isRunning, setIsRunning] = useState(false);
    const requestRef = useRef<AbortController | null>(null);
    const messageSequenceRef = useRef(0);
    const agent = agents.find((currentAgent) => currentAgent.id === agentId);
    const messages =
        conversation.agentId === agentId ? conversation.messages : [];

    useEffect(
        () => () => {
            requestRef.current?.abort();
        },
        [],
    );

    if (loadStatus === "loading") {
        return (
            <p className="text-sm text-muted-foreground" role="status">
                Loading your agent...
            </p>
        );
    }

    if (loadStatus === "error") {
        return (
            <div
                role="alert"
                className="rounded-xl border border-destructive/30 bg-card p-5"
            >
                <h1 className="text-lg font-semibold">
                    The Playground could not load your agents.
                </h1>
                <p className="mt-2 text-sm text-muted-foreground">
                    {loadError}
                </p>
                <button
                    type="button"
                    onClick={retryLoad}
                    className="mt-4 rounded-lg border border-border bg-background px-3 py-2 text-xs font-medium transition hover:bg-accent"
                >
                    Try again
                </button>
            </div>
        );
    }

    if (!agent) {
        return (
            <div className="rounded-xl border border-border/80 bg-card p-5">
                <h1 className="text-lg font-semibold">Agent not available</h1>
                <p className="mt-2 text-sm text-muted-foreground">
                    This agent is not available in your workspace.
                </p>
                <Link
                    href="/agents"
                    className="mt-4 inline-flex text-xs font-medium text-primary hover:underline"
                >
                    Back to Agents
                </Link>
            </div>
        );
    }

    const canRun = Boolean(agent.configuration);

    const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        const submittedPrompt = prompt.trim();
        if (
            !submittedPrompt ||
            submittedPrompt.length > MAX_PROMPT_LENGTH ||
            !canRun ||
            requestRef.current
        ) {
            return;
        }

        const controller = new AbortController();
        requestRef.current = controller;
        setIsRunning(true);
        setErrorMessage("");
        setHistoryNotice("");
        setPrompt("");

        const userMessage: ConversationMessage = {
            id: `message-${++messageSequenceRef.current}`,
            role: "user",
            content: submittedPrompt,
        };
        const currentMessages = [...messages, userMessage];
        setConversation({ agentId, messages: currentMessages });

        try {
            const response = await fetch("/api/ai/respond", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                signal: controller.signal,
                body: JSON.stringify({
                    agentId,
                    prompt: submittedPrompt,
                    messages: messages
                        .slice(-MAX_CONTEXT_MESSAGES)
                        .map(({ role, content }) => ({ role, content })),
                }),
            });
            let payload: unknown;
            try {
                payload = (await response.json()) as APIResponse;
            } catch {
                throw new Error(
                    "The AI service returned an invalid response. Please try again.",
                );
            }

            if (!response.ok) {
                throw new RunRequestError(
                    getErrorMessage(payload),
                    isHistoryNotSaved(payload),
                );
            }

            const result = getResponse(payload);
            if (requestRef.current !== controller) return;

            setConversation((current) =>
                current.agentId === agentId
                    ? {
                          ...current,
                          messages: [
                              ...current.messages,
                              {
                                  id: `message-${++messageSequenceRef.current}`,
                                  role: "assistant",
                                  content: result.response,
                                  provider: result.provider,
                                  executionId: result.executionId,
                              },
                          ],
                      }
                    : current,
            );
            setHistoryNotice(result.historyWarning ?? "");
        } catch (error) {
            if (controller.signal.aborted) return;
            if (
                error instanceof RunRequestError &&
                error.historyNotSaved &&
                requestRef.current === controller
            ) {
                setHistoryNotice(FAILED_RUN_HISTORY_WARNING);
            }
            setErrorMessage(
                error instanceof TypeError
                    ? "The AI service could not be reached. Check your connection and try again."
                    : error instanceof Error
                      ? error.message
                      : "The AI provider could not complete this request. Please try again.",
            );
        } finally {
            if (requestRef.current === controller) {
                requestRef.current = null;
                setIsRunning(false);
            }
        }
    };

    const clearConversation = () => {
        if (isRunning) return;
        setConversation({ agentId, messages: [] });
        setErrorMessage("");
        setHistoryNotice("");
    };

    return (
        <div className="mx-auto flex w-full max-w-5xl flex-col gap-6 pb-4">
            <div>
                <Link
                    href={`/agents/${agent.id}`}
                    className="mb-4 inline-flex items-center gap-1.5 text-xs text-muted-foreground transition hover:text-foreground"
                >
                    <ArrowLeft className="size-3.5" aria-hidden="true" />
                    Back to agent
                </Link>
                <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
                    <div className="flex min-w-0 items-start gap-3">
                        <span className="flex size-11 shrink-0 items-center justify-center rounded-xl border border-primary/20 bg-primary/10 text-primary">
                            {createElement(getAgentIcon(agent.iconId), {
                                className: "size-5",
                                "aria-hidden": true,
                            })}
                        </span>
                        <div className="min-w-0">
                            <p className="text-xs font-medium text-primary">
                                Agent Playground
                            </p>
                            <h1 className="mt-1 break-words text-[25px] font-semibold tracking-[-0.04em] sm:text-[30px]">
                                {agent.name}
                            </h1>
                            <p className="mt-1 max-w-2xl text-sm leading-relaxed text-muted-foreground">
                                {agent.description}
                            </p>
                        </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-2 sm:pt-1">
                        <span className="rounded-lg border border-border bg-card px-2.5 py-1.5 text-xs font-medium text-foreground">
                            {agent.provider}
                        </span>
                        <span className="max-w-40 truncate rounded-lg border border-border bg-card px-2.5 py-1.5 text-xs text-muted-foreground">
                            {agent.model}
                        </span>
                    </div>
                </div>
            </div>

            {!canRun && (
                <div
                    role="alert"
                    className="flex items-start gap-2.5 rounded-xl border border-destructive/30 bg-card px-4 py-3"
                >
                    <CircleAlert
                        className="mt-0.5 size-4 shrink-0 text-destructive"
                        aria-hidden="true"
                    />
                    <p className="text-sm leading-relaxed text-muted-foreground">
                        This agent has no saved configuration. Add its system
                        instructions and generation settings before running it.
                    </p>
                </div>
            )}

            <section className="overflow-hidden rounded-xl border border-border/80 bg-card">
                <div className="flex min-h-14 flex-wrap items-center justify-between gap-3 border-b border-border/80 px-4 py-3 sm:px-5">
                    <div>
                        <h2 className="text-sm font-semibold">Conversation</h2>
                        <p className="mt-0.5 text-xs text-muted-foreground">
                            Runs use this agent&apos;s saved instructions and
                            generation settings.
                        </p>
                    </div>
                    <button
                        type="button"
                        onClick={clearConversation}
                        disabled={!messages.length || isRunning}
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border px-2.5 text-xs font-medium text-muted-foreground transition hover:bg-accent hover:text-foreground disabled:cursor-not-allowed disabled:opacity-45"
                    >
                        <RotateCcw className="size-3.5" aria-hidden="true" />
                        Clear conversation
                    </button>
                </div>

                <div
                    role="log"
                    aria-label="Conversation messages"
                    aria-live="polite"
                    aria-busy={isRunning}
                    className="flex min-h-[300px] flex-col gap-5 px-4 py-5 sm:min-h-[380px] sm:px-6 sm:py-6"
                >
                    {!messages.length && !isRunning ? (
                        <div className="flex flex-1 flex-col items-center justify-center py-10 text-center">
                            <span className="flex size-12 items-center justify-center rounded-2xl border border-primary/20 bg-primary/10 text-primary">
                                <Sparkles
                                    className="size-5"
                                    aria-hidden="true"
                                />
                            </span>
                            <h3 className="mt-4 text-sm font-semibold">
                                Ready when you are
                            </h3>
                            <p className="mt-1 max-w-sm text-xs leading-relaxed text-muted-foreground">
                                Send a task to {agent.name} to see how it
                                responds. Your conversation stays here while you
                                work in this Playground.
                            </p>
                        </div>
                    ) : (
                        messages.map((message) => {
                            const isAssistant =
                                message.role === "assistant";
                            return (
                                <article
                                    key={message.id}
                                    className={`flex min-w-0 gap-3 ${
                                        isAssistant
                                            ? "mr-4 sm:mr-12"
                                            : "ml-4 flex-row-reverse sm:ml-12"
                                    }`}
                                >
                                    <span
                                        className={`flex size-8 shrink-0 items-center justify-center rounded-lg border ${
                                            isAssistant
                                                ? "border-primary/20 bg-primary/10 text-primary"
                                                : "border-border bg-muted text-muted-foreground"
                                        }`}
                                    >
                                        {isAssistant ? (
                                            <Bot
                                                className="size-4"
                                                aria-hidden="true"
                                            />
                                        ) : (
                                            <UserRound
                                                className="size-4"
                                                aria-hidden="true"
                                            />
                                        )}
                                    </span>
                                    <div
                                        className={`min-w-0 max-w-full rounded-xl border px-3.5 py-3 sm:px-4 ${
                                            isAssistant
                                                ? "border-border/80 bg-background"
                                                : "border-primary/15 bg-primary/5"
                                        }`}
                                    >
                                        <div className="mb-1.5 flex flex-wrap items-center gap-x-2 gap-y-1">
                                            <p className="text-xs font-semibold">
                                                {isAssistant
                                                    ? agent.name
                                                    : "You"}
                                            </p>
                                            {isAssistant &&
                                                message.provider && (
                                                    <span className="text-[10px] text-muted-foreground">
                                                        {message.provider}
                                                    </span>
                                                )}
                                        </div>
                                        <p className="whitespace-pre-wrap break-words text-sm leading-relaxed">
                                            {message.content}
                                        </p>
                                    </div>
                                </article>
                            );
                        })
                    )}
                    {isRunning && (
                        <div
                            className="mr-4 flex items-center gap-3 sm:mr-12"
                            role="status"
                        >
                            <span className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-primary/20 bg-primary/10 text-primary">
                                <Bot className="size-4" aria-hidden="true" />
                            </span>
                            <div className="flex items-center gap-2 rounded-xl border border-border/80 bg-background px-4 py-3 text-xs text-muted-foreground">
                                <LoaderCircle
                                    className="size-3.5 animate-spin"
                                    aria-hidden="true"
                                />
                                {agent.name} is thinking...
                            </div>
                        </div>
                    )}
                </div>

                {errorMessage && (
                    <div
                        role="alert"
                        className="mx-4 mb-4 flex items-start gap-2.5 rounded-lg border border-destructive/30 bg-destructive/5 px-3.5 py-3 sm:mx-5"
                    >
                        <CircleAlert
                            className="mt-0.5 size-4 shrink-0 text-destructive"
                            aria-hidden="true"
                        />
                        <div>
                            <p className="text-xs font-semibold text-foreground">
                                Run failed
                            </p>
                            <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                                {errorMessage}
                            </p>
                        </div>
                    </div>
                )}

                {historyNotice && (
                    <div
                        role="status"
                        className="mx-4 mb-4 flex items-start gap-2.5 rounded-lg border border-border bg-muted/40 px-3.5 py-3 sm:mx-5"
                    >
                        <CircleAlert
                            className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                            aria-hidden="true"
                        />
                        <div>
                            <p className="text-xs font-semibold text-foreground">
                                Execution history not saved
                            </p>
                            <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                                {historyNotice}
                            </p>
                        </div>
                    </div>
                )}

                <form
                    onSubmit={handleSubmit}
                    className="border-t border-border/80 bg-muted/20 p-3 sm:p-4"
                >
                    <label htmlFor="playground-prompt" className="sr-only">
                        Describe a task for {agent.name}
                    </label>
                    <textarea
                        id="playground-prompt"
                        value={prompt}
                        onChange={(event) => {
                            setPrompt(event.target.value);
                            setErrorMessage("");
                        }}
                        maxLength={MAX_PROMPT_LENGTH}
                        rows={3}
                        disabled={!canRun || isRunning}
                        placeholder="Describe a task for this agent..."
                        className="min-h-24 w-full resize-y rounded-lg border border-input bg-background px-3.5 py-3 text-sm leading-relaxed text-foreground outline-none transition placeholder:text-muted-foreground focus:border-ring focus:ring-2 focus:ring-ring/20 disabled:cursor-not-allowed disabled:opacity-60"
                    />
                    <div className="mt-2 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                        <p className="text-[11px] text-muted-foreground">
                            {prompt.length.toLocaleString()} /{" "}
                            {MAX_PROMPT_LENGTH.toLocaleString()} characters
                        </p>
                        <button
                            type="submit"
                            disabled={
                                !canRun || !prompt.trim() || isRunning
                            }
                            className="inline-flex h-10 items-center justify-center gap-2 rounded-lg bg-primary px-4 text-xs font-semibold text-primary-foreground transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
                        >
                            {isRunning ? (
                                <>
                                    <LoaderCircle
                                        className="size-4 animate-spin"
                                        aria-hidden="true"
                                    />
                                    Running...
                                </>
                            ) : (
                                <>
                                    <Play
                                        className="size-3.5"
                                        aria-hidden="true"
                                    />
                                    Run agent
                                    <Send
                                        className="size-3.5"
                                        aria-hidden="true"
                                    />
                                </>
                            )}
                        </button>
                    </div>
                </form>
            </section>
        </div>
    );
}
