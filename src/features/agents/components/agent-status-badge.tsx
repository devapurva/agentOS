import type { AgentStatus } from "@/features/agents/agents-data";

type AgentStatusBadgeProps = {
    status: AgentStatus;
};

export function AgentStatusBadge({ status }: AgentStatusBadgeProps) {
    const active = status === "Active";

    return (
        <span
            className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[10px] font-medium ${
                active
                    ? "bg-primary/10 text-primary"
                    : "bg-muted text-muted-foreground"
            }`}
        >
            <span
                aria-hidden="true"
                className={`size-1.5 rounded-full ${
                    active ? "bg-primary" : "bg-muted-foreground/60"
                }`}
            />
            {status}
        </span>
    );
}
