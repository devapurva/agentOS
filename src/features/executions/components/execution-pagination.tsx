import Link from "next/link";
import { ChevronLeft, ChevronRight } from "lucide-react";
import {
    buildExecutionListHref,
    type ExecutionListParams,
    type ExecutionListResult,
} from "@/features/executions/executions-data";

type ExecutionPaginationProps = {
    result: ExecutionListResult;
    /** Active filters, preserved in every pagination link. */
    filters: Pick<ExecutionListParams, "query" | "status">;
};

const buttonClassName =
    "inline-flex h-8 items-center gap-1 rounded-lg border border-border bg-card px-2.5 text-xs font-medium transition";

export function ExecutionPagination({
    result,
    filters,
}: ExecutionPaginationProps) {
    const { page, pageSize, totalCount, totalPages } = result;
    const firstItem = (page - 1) * pageSize + 1;
    const lastItem = Math.min(page * pageSize, totalCount);
    const hasPrevious = page > 1;
    const hasNext = page < totalPages;

    return (
        <nav
            aria-label="Execution pagination"
            className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between"
        >
            <p className="text-xs text-muted-foreground" aria-live="polite">
                Showing {firstItem.toLocaleString("en-US")}–
                {lastItem.toLocaleString("en-US")} of{" "}
                {totalCount.toLocaleString("en-US")}{" "}
                {totalCount === 1 ? "execution" : "executions"}
            </p>
            <div className="flex items-center gap-2">
                {hasPrevious ? (
                    <Link
                        href={buildExecutionListHref({
                            ...filters,
                            page: page - 1,
                        })}
                        rel="prev"
                        className={`${buttonClassName} hover:bg-accent`}
                    >
                        <ChevronLeft className="size-3.5" aria-hidden="true" />
                        Previous
                    </Link>
                ) : (
                    <span
                        aria-disabled="true"
                        className={`${buttonClassName} cursor-not-allowed opacity-45`}
                    >
                        <ChevronLeft className="size-3.5" aria-hidden="true" />
                        Previous
                    </span>
                )}
                <span className="px-1 text-xs text-muted-foreground">
                    Page {page.toLocaleString("en-US")} of{" "}
                    {totalPages.toLocaleString("en-US")}
                </span>
                {hasNext ? (
                    <Link
                        href={buildExecutionListHref({
                            ...filters,
                            page: page + 1,
                        })}
                        rel="next"
                        className={`${buttonClassName} hover:bg-accent`}
                    >
                        Next
                        <ChevronRight className="size-3.5" aria-hidden="true" />
                    </Link>
                ) : (
                    <span
                        aria-disabled="true"
                        className={`${buttonClassName} cursor-not-allowed opacity-45`}
                    >
                        Next
                        <ChevronRight className="size-3.5" aria-hidden="true" />
                    </span>
                )}
            </div>
        </nav>
    );
}
