import { redirect } from "next/navigation";
import { connection } from "next/server";
import {
    parseAnalyticsParams,
    type AnalyticsSearchParams,
} from "@/features/analytics/analytics-data";
import {
    AnalyticsQueryError,
    getAnalytics,
    type AnalyticsResult,
} from "@/features/analytics/analytics-repository";
import { AnalyticsHeader, AnalyticsView } from "@/features/analytics/components/analytics-view";
import { AnalyticsErrorState } from "@/features/analytics/components/analytics-states";
import { createSupabaseServerClient } from "@/lib/supabase/server";

type AnalyticsPageProps = {
    searchParams: Promise<AnalyticsSearchParams>;
};

type LoadOutcome =
    | { kind: "loaded"; result: AnalyticsResult }
    | { kind: "unauthenticated" }
    | { kind: "error" };

async function loadAnalytics(
    params: ReturnType<typeof parseAnalyticsParams>,
): Promise<LoadOutcome> {
    try {
        // Authentication happens inside getAnalytics, next to the queries.
        const supabase = await createSupabaseServerClient();
        return { kind: "loaded", result: await getAnalytics(supabase, params) };
    } catch (error) {
        if (
            error instanceof AnalyticsQueryError &&
            error.kind === "unauthenticated"
        ) {
            return { kind: "unauthenticated" };
        }
        return { kind: "error" };
    }
}

export async function AnalyticsPage({ searchParams }: AnalyticsPageProps) {
    // Untrusted URL input: invalid values fall back to defaults.
    const params = parseAnalyticsParams(await searchParams);
    // Supabase auth reads the current time while loading the user, so wait
    // for a real request before touching it.
    await connection();
    const outcome = await loadAnalytics(params);

    // redirect() throws, so it must run outside the try/catch above.
    if (outcome.kind === "unauthenticated") redirect("/login");

    if (outcome.kind === "error") {
        return (
            <div className="flex min-w-0 flex-col gap-5 sm:gap-8">
                <AnalyticsHeader params={params} />
                <AnalyticsErrorState message="Something went wrong while loading your analytics. Please try again." />
            </div>
        );
    }

    return <AnalyticsView result={outcome.result} params={params} />;
}
