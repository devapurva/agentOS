import {
    Bot,
    Code2,
    FileText,
    Headphones,
    Mail,
    Search,
    Sparkles,
    Users,
    type LucideIcon,
} from "lucide-react";
import type { AgentIconId } from "@/features/agents/agents-data";

const agentIcons: Record<AgentIconId, LucideIcon> = {
    bot: Bot,
    code: Code2,
    "file-text": FileText,
    headphones: Headphones,
    mail: Mail,
    search: Search,
    sparkles: Sparkles,
    users: Users,
};

export function getAgentIcon(iconId: AgentIconId): LucideIcon {
    return agentIcons[iconId];
}
