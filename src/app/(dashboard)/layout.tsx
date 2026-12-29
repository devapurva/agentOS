import { Suspense, type ReactNode } from "react";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { AppShell } from "@/components/layout/app-shell";
import { loadNotificationState } from "@/features/activity/notifications-service";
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

    const { data: profile } = await supabase
        .from("profiles")
        .select("display_name")
        .eq("id", user.id)
        .maybeSingle()
        .overrideTypes<{ display_name: string | null }, { merge: false }>();
    const metadataDisplayName = user.user_metadata?.display_name;
    const emailName = user.email
        ?.split("@", 1)[0]
        .split("+", 1)[0]
        .replace(/[._-]+/g, " ")
        .trim()
        .replace(/\b[a-z]/g, (letter) => letter.toUpperCase());
    const profileDisplayName = profile?.display_name?.trim();
    const authDisplayName =
        typeof metadataDisplayName === "string"
            ? metadataDisplayName.trim()
            : "";
    const displayName =
        profileDisplayName ||
        authDisplayName ||
        emailName ||
        "AgentOS user";
    const identity = {
        userId: user.id,
        displayName,
        email: user.email ?? null,
    };

    // Never throws: a failed load becomes an explicit error state.
    const notifications = await loadNotificationState(supabase);

    return (
        <AgentsProvider>
            <AppShell identity={identity} notifications={notifications}>{children}</AppShell>
        </AgentsProvider>
    );
}
