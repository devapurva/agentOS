import {
    AlertCircle,
    Ban,
    Check,
    Clock3,
    Hourglass,
    type LucideIcon,
} from "lucide-react";
import type { ExecutionStatus } from "@/features/executions/executions-data";
import { executionStatusLabels } from "@/features/executions/executions-format";

const statusStyles: Record<
    ExecutionStatus,
    { Icon: LucideIcon; className: string }
> = {
    pending: {
        Icon: Hourglass,
        className: "bg-muted text-muted-foreground",
    },
    running: {
        Icon: Clock3,
        className: "bg-primary/10 text-primary",
    },
    succeeded: {
        Icon: Check,
        className: "bg-accent text-foreground",
    },
    failed: {
        Icon: AlertCircle,
        className: "bg-destructive/10 text-destructive",
    },
    cancelled: {
        Icon: Ban,
        className: "bg-muted text-muted-foreground",
    },
};

export function ExecutionStatusBadge({
    status,
}: {
    status: ExecutionStatus;
}) {
    const { Icon, className } = statusStyles[status];

    return (
        <span
            className={`inline-flex items-center gap-1 rounded-full px-2 py-1 text-[10px] font-medium ${className}`}
        >
            <Icon className="size-3" aria-hidden="true" />
            {executionStatusLabels[status]}
        </span>
    );
}
