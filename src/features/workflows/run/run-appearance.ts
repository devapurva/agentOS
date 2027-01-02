import {
    CircleCheck,
    CircleDashed,
    CircleX,
    Hourglass,
    LoaderCircle,
    Pause,
    OctagonAlert,
    SkipForward,
    type LucideIcon,
} from "lucide-react";
import type { NodeRunStatus } from "@/features/workflows/run/run-state";
import type { WorkflowEventType } from "@/features/workflows/engine/events";
import type { WorkflowRunStatus } from "@/features/workflows/run/run-data";

type Appearance = {
    label: string;
    Icon: LucideIcon;
    /** Colours for a chip. Meaning is always also in the label and icon. */
    chip: string;
    /** Border and ring of a node card. */
    card: string;
    spin?: boolean;
};

export const nodeStatusAppearance: Record<NodeRunStatus, Appearance> = {
    pending: {
        label: "Pending",
        Icon: CircleDashed,
        chip: "bg-muted text-muted-foreground",
        card: "",
    },
    running: {
        label: "Running",
        Icon: LoaderCircle,
        chip: "bg-primary/12 text-primary",
        card: "border-primary ring-2 ring-primary/30",
        spin: true,
    },
    waiting: {
        label: "Waiting for approval",
        Icon: Hourglass,
        chip: "bg-amber-500/15 text-amber-700 dark:text-amber-400",
        card: "border-amber-500/70 ring-2 ring-amber-500/25",
    },
    succeeded: {
        label: "Completed",
        Icon: CircleCheck,
        chip: "bg-emerald-500/12 text-emerald-700 dark:text-emerald-400",
        card: "border-emerald-500/70",
    },
    failed: {
        label: "Failed",
        Icon: CircleX,
        chip: "bg-destructive/12 text-destructive",
        card: "border-destructive ring-2 ring-destructive/25",
    },
    skipped: {
        label: "Skipped",
        Icon: SkipForward,
        chip: "bg-muted text-muted-foreground",
        card: "border-dashed opacity-70",
    },
    interrupted: {
        label: "Interrupted",
        Icon: OctagonAlert,
        chip: "bg-amber-500/15 text-amber-700 dark:text-amber-400",
        card: "border-amber-500/70",
    },
};

export const runStatusAppearance: Record<WorkflowRunStatus, Appearance> = {
    running: nodeStatusAppearance.running,
    paused: {
        label: "Paused",
        Icon: Pause,
        chip: "bg-amber-500/15 text-amber-700 dark:text-amber-400",
        card: "",
    },
    succeeded: { ...nodeStatusAppearance.succeeded, label: "Succeeded" },
    failed: nodeStatusAppearance.failed,
    cancelled: {
        label: "Cancelled",
        Icon: OctagonAlert,
        chip: "bg-amber-500/15 text-amber-700 dark:text-amber-400",
        card: "",
    },
};

export const eventTypeLabels = {
    "run.started": "Run started",
    "node.started": "Node started",
    "node.waiting": "Node waiting",
    "approval.decided": "Approval decided",
    "node.completed": "Node completed",
    "node.failed": "Node failed",
    "node.skipped": "Node skipped",
    "run.paused": "Run paused",
    "run.resumed": "Run resumed",
    "run.succeeded": "Run succeeded",
    "run.failed": "Run failed",
} as const satisfies Record<WorkflowEventType, string>;

/** HH:MM:SS.mmm in the viewer's time zone, the same on every machine. */
export function formatEventTime(timestamp: string) {
    const date = new Date(timestamp);
    if (Number.isNaN(date.getTime())) return "";
    const pad = (value: number, size = 2) => String(value).padStart(size, "0");
    return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}`;
}
