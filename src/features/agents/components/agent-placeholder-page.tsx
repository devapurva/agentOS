import Link from "next/link";
import { ArrowLeft, Bot } from "lucide-react";

type AgentPlaceholderPageProps = {
    title: string;
    description: string;
    backHref?: string;
    backLabel?: string;
};

export function AgentPlaceholderPage({
    title,
    description,
    backHref = "/agents",
    backLabel = "Back to Agents",
}: AgentPlaceholderPageProps) {
    return (
        <div className="mx-auto flex min-h-80 max-w-xl flex-col items-center justify-center text-center">
            <Link
                href={backHref}
                className="mb-8 inline-flex items-center gap-1.5 self-start text-xs text-muted-foreground transition hover:text-foreground"
            >
                <ArrowLeft className="size-3.5" aria-hidden="true" />
                {backLabel}
            </Link>
            <span className="flex size-12 items-center justify-center rounded-xl border border-border bg-card text-primary">
                <Bot className="size-5" aria-hidden="true" />
            </span>
            <h1 className="mt-4 text-xl font-semibold tracking-[-0.03em]">
                {title}
            </h1>
            <p className="mt-2 max-w-md text-sm leading-relaxed text-muted-foreground">
                {description}
            </p>
        </div>
    );
}
