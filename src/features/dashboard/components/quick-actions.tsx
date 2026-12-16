import {
    ArrowUpRight,
    Plus,
    Sparkles,
    Workflow,
    type LucideIcon,
} from "lucide-react";

type QuickAction = {
    title: string;
    description: string;
    icon: LucideIcon;
    onClick: () => void;
};

type QuickActionsProps = {
    onCreateAgent: () => void;
    onExploreTemplates: () => void;
    onViewExecutions: () => void;
};

export function QuickActions({
    onCreateAgent,
    onExploreTemplates,
    onViewExecutions,
}: QuickActionsProps) {
    const actions: QuickAction[] = [
        {
            title: "Create Agent",
            description: "Build a workflow from scratch",
            icon: Plus,
            onClick: onCreateAgent,
        },
        {
            title: "Explore Templates",
            description: "Start with a proven setup",
            icon: Sparkles,
            onClick: onExploreTemplates,
        },
        {
            title: "View Executions",
            description: "Inspect task history and logs",
            icon: Workflow,
            onClick: onViewExecutions,
        },
    ];

    return (
        <section
            aria-label="Quick actions"
            className="grid min-w-0 gap-3 sm:grid-cols-2 lg:grid-cols-3"
        >
            {actions.map(({ title, description, icon: Icon, onClick }) => (
                <button
                    key={title}
                    type="button"
                    onClick={onClick}
                    className="group flex min-w-0 items-center gap-3 rounded-xl border border-border/80 bg-card p-4 text-left transition hover:border-primary/40 hover:bg-accent/40"
                >
                    <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                        <Icon className="size-4" aria-hidden="true" />
                    </span>
                    <span className="min-w-0 flex-1">
                        <span className="block text-xs font-medium">
                            {title}
                        </span>
                        <span className="mt-1 block truncate text-[11px] text-muted-foreground">
                            {description}
                        </span>
                    </span>
                    <ArrowUpRight
                        className="size-3.5 shrink-0 text-muted-foreground transition group-hover:text-foreground"
                        aria-hidden="true"
                    />
                </button>
            ))}
        </section>
    );
}
