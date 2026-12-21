import type { ReactNode } from "react";
import { AppShell } from "@/components/layout/app-shell";
import { AgentsProvider } from "@/features/agents/agents-context";

type DashboardLayoutProps = {
    children: ReactNode;
};

export default function DashboardLayout({ children }: DashboardLayoutProps) {
    return (
        <AgentsProvider>
            <AppShell>{children}</AppShell>
        </AgentsProvider>
    );
}
