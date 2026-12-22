import { Suspense, type ReactNode } from "react";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { AppShell } from "@/components/layout/app-shell";
import { AgentsProvider } from "@/features/agents/agents-context";
import { createSupabaseServerClient } from "@/lib/supabase/server";

type DashboardLayoutProps = {
    children: ReactNode;
};

export default function DashboardLayout({
    children,
}: DashboardLayoutProps) {
    return (
        <Suspense
            fallback={
                <div
                    aria-label="Loading workspace"
                    className="h-dvh animate-pulse bg-background"
                />
            }
        >
            <DashboardRouteGuard>{children}</DashboardRouteGuard>
        </Suspense>
    );
}

async function DashboardRouteGuard({ children }: DashboardLayoutProps) {
    await connection();

    const supabase = await createSupabaseServerClient();
    const {
        data: { user },
    } = await supabase.auth.getUser();

    if (!user) redirect("/login");

    const metadataDisplayName = user.user_metadata?.display_name;
    const emailName = user.email
        ?.split("@", 1)[0]
        .split("+", 1)[0]
        .replace(/[._-]+/g, " ")
        .trim()
        .replace(/\b[a-z]/g, (letter) => letter.toUpperCase());
    const displayName =
        typeof metadataDisplayName === "string" && metadataDisplayName.trim()
            ? metadataDisplayName.trim()
            : emailName || "AgentOS user";
    const identity = { displayName, email: user.email ?? null };

    return (
        <AgentsProvider>
            <AppShell identity={identity}>{children}</AppShell>
        </AgentsProvider>
    );
}
