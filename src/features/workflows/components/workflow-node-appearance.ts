import {
    Bot,
    GitBranch,
    LogIn,
    LogOut,
    UserCheck,
    Wrench,
    type LucideIcon,
} from "lucide-react";
import type { WorkflowNodeType } from "@/features/workflows/workflows-data";

export const workflowNodeAppearance: Record<
    WorkflowNodeType,
    { Icon: LucideIcon; className: string; description: string }
> = {
    input: {
        Icon: LogIn,
        className: "bg-sky-500/12 text-sky-700 dark:text-sky-400",
        description: "Where the workflow starts",
    },
    agent: {
        Icon: Bot,
        className: "bg-primary/12 text-primary",
        description: "A step handled by an agent",
    },
    condition: {
        Icon: GitBranch,
        className: "bg-amber-500/15 text-amber-700 dark:text-amber-400",
        description: "Splits into True and False",
    },
    approval: {
        Icon: UserCheck,
        className: "bg-rose-500/12 text-rose-700 dark:text-rose-400",
        description: "A step for a person to approve",
    },
    tool: {
        Icon: Wrench,
        className: "bg-teal-500/12 text-teal-700 dark:text-teal-400",
        description: "A step handled by a tool",
    },
    output: {
        Icon: LogOut,
        className: "bg-emerald-500/12 text-emerald-700 dark:text-emerald-400",
        description: "Where the workflow ends",
    },
};
