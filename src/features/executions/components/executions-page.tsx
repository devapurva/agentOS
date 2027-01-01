import { redirect } from "next/navigation";
import { connection } from "next/server";
import { ExecutionEmptyState } from "@/features/executions/components/execution-empty-state";
import { ExecutionErrorState } from "@/features/executions/components/execution-error-state";
import { ExecutionFilters } from "@/features/executions/components/execution-filters";
import { ExecutionPagination } from "@/features/executions/components/execution-pagination";
import { ExecutionsTable } from "@/features/executions/components/executions-table";
import {
    buildExecutionListHref,
    hasActiveExecutionFilters,
    parseExecutionListParams,
    type ExecutionListResult,
    type ExecutionSearchParams,
} from "@/features/executions/executions-data";
import {
    ExecutionQueryError,
    listExecutions,
} from "@/features/executions/executions-repository";
import { createSupabaseServerClient } from "@/lib/supabase/server";

type ExecutionsPageProps = {
    searchParams: Promise<ExecutionSearchParams>;
};

type LoadOutcome =
    | { kind: "loaded"; result: ExecutionListResult }
    | { kind: "unauthenticated" }
    | { kind: "error"; message: string };

const GENERIC_ERROR_MESSAGE =
    "Something went wrong while loading your execution history. Please try again.";

async function loadExecutions(
    params: ReturnType<typeof parseExecutionListParams>,
): Promise<LoadOutcome> {
    try {
        // Authentication happens inside listExecutions, next to the query.
        const supabase = await createSupabaseServerClient();
        return {
            kind: "loaded",
            result: await listExecutions(supabase, params),
        };
    } catch (error) {
        if (error instanceof ExecutionQueryError) {
            if (error.kind === "unauthenticated") {
                return { kind: "unauthenticated" };
            }
            if (error.kind === "search_too_broad") {
                return {
                    kind: "error",
                    message:
                        "Your search matches too many agents. Try a more specific search.",
                };
            }
        }
        return { kind: "error", message: GENERIC_ERROR_MESSAGE };
    }
}

export async function ExecutionsPage({ searchParams }: ExecutionsPageProps) {
    const params = parseExecutionListParams(await searchParams);
    // Supabase auth reads the current time (token expiry) while loading the
    // user, so wait for a real request before touching it.
    await connection();
    const outcome = await loadExecutions(params);

    // redirect() throws, so it must run outside the try/catch above.
    if (outcome.kind === "unauthenticated") redirect("/login");

    if (
        outcome.kind === "loaded" &&
        outcome.result.items.length === 0 &&
        params.page > outcome.result.totalPages
    ) {
        redirect(
            buildExecutionListHref({
                ...params,
                page: outcome.result.totalPages,
            }),
        );
    }

    const hasFilters = hasActiveExecutionFilters(params);

    return (
        <div className="flex min-w-0 flex-col gap-5 sm:gap-8">
            <section>
                <p className="mb-1.5 text-xs font-medium text-primary sm:mb-2">
                    Workspace / Executions
                </p>
                <h1 className="text-balance text-[26px] font-semibold tracking-[-0.045em] sm:text-[32px]">
                    Execution History
                </h1>
                <p className="mt-1 text-[13px] leading-snug text-muted-foreground sm:mt-2 sm:text-sm sm:leading-relaxed">
                    Review and monitor your agent executions.
                </p>
            </section>

            <ExecutionFilters query={params.query} status={params.status} />

            <section aria-label="Execution list" className="flex flex-col gap-4">
                {outcome.kind === "error" && (
                    <ExecutionErrorState message={outcome.message} />
                )}
                {outcome.kind === "loaded" &&
                    (outcome.result.totalCount === 0 ? (
                        <ExecutionEmptyState hasFilters={hasFilters} />
                    ) : (
                        <>
                            <ExecutionsTable
                                items={outcome.result.items}
                                returnTo={buildExecutionListHref(params)}
                            />
                            <ExecutionPagination
                                result={outcome.result}
                                filters={{
                                    query: params.query,
                                    status: params.status,
                                }}
                            />
                        </>
                    ))}
            </section>
        </div>
    );
}
