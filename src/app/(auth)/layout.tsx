import { Suspense, type ReactNode } from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { Command } from "lucide-react";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export default function AuthLayout({
    children,
}: {
    children: ReactNode;
}) {
    return (
        <main className="flex min-h-dvh items-center justify-center bg-background px-4 py-10 text-foreground">
            <div className="w-full max-w-md">
                <Link
                    href="/"
                    className="mb-7 flex items-center justify-center gap-2.5"
                    aria-label="AgentOS"
                >
                    <span className="flex size-9 items-center justify-center rounded-[10px] bg-primary text-primary-foreground shadow-[0_2px_12px_rgba(120,101,245,0.25)]">
                        <Command className="size-4.5" strokeWidth={2.4} />
                    </span>
                    <span className="text-lg font-semibold tracking-[-0.04em]">
                        Agent<span className="text-primary">OS</span>
                    </span>
                </Link>
                <Suspense
                    fallback={
                        <div
                            aria-label="Loading authentication"
                            className="h-80 animate-pulse rounded-2xl border border-border/80 bg-card"
                        />
                    }
                >
                    <AuthRouteGuard>{children}</AuthRouteGuard>
                </Suspense>
                <p className="mt-6 text-center text-xs text-muted-foreground">
                    Secure access to your AgentOS workspace
                </p>
            </div>
        </main>
    );
}

async function AuthRouteGuard({ children }: { children: ReactNode }) {
    await connection();

    const supabase = await createSupabaseServerClient();
    const {
        data: { user },
    } = await supabase.auth.getUser();

    if (user) redirect("/dashboard");

    return children;
}
