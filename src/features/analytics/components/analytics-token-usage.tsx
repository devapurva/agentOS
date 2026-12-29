import type { TokenUsageSummary } from "@/features/analytics/analytics-data";
import { formatCount, formatRate } from "@/features/analytics/analytics-format";

export function AnalyticsTokenUsage({ tokens }: { tokens: TokenUsageSummary }) {
    const hasUsage = tokens.totalTokens !== null;

    return (
        <section
            aria-labelledby="analytics-tokens-title"
            className="min-w-0 rounded-xl border border-border/80 bg-card p-4 sm:p-5"
        >
            <h2
                id="analytics-tokens-title"
                className="text-[15px] font-semibold tracking-[-0.02em]"
            >
                Token usage
            </h2>
            <p className="mt-1 text-xs text-muted-foreground">
                Reported by the AI provider for each execution
            </p>

            <p
                className={`mt-4 leading-none tracking-[-0.045em] ${
                    hasUsage
                        ? "text-2xl font-semibold"
                        : "text-lg font-medium text-muted-foreground"
                }`}
            >
                {tokens.totalTokens === null
                    ? "Not reported"
                    : `${formatCount(tokens.totalTokens)} tokens`}
            </p>

            {hasUsage ? (
                <>
                    <div
                        role="img"
                        aria-label={`${formatCount(tokens.reportedCount)} of ${formatCount(tokens.reportedCount + tokens.unreportedCount)} executions reported token usage`}
                        className="mt-4 h-2 w-full overflow-hidden rounded-full bg-muted"
                    >
                        <span
                            className="block h-full bg-primary"
                            style={{
                                width: `${(tokens.coverage ?? 0) * 100}%`,
                            }}
                        />
                    </div>
                    <dl className="mt-3 grid grid-cols-2 gap-3 text-xs">
                        <div>
                            <dt className="text-muted-foreground">
                                Reported usage
                            </dt>
                            <dd className="mt-0.5 font-medium">
                                {formatCount(tokens.reportedCount)}{" "}
                                <span className="font-normal text-muted-foreground">
                                    ({formatRate(tokens.coverage)})
                                </span>
                            </dd>
                        </div>
                        <div>
                            <dt className="text-muted-foreground">
                                No usage reported
                            </dt>
                            <dd className="mt-0.5 font-medium">
                                {formatCount(tokens.unreportedCount)}
                            </dd>
                        </div>
                    </dl>
                </>
            ) : (
                <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
                    No execution in this period reported token usage, so no
                    total can be shown.
                </p>
            )}

            <p className="mt-4 text-[11px] leading-relaxed text-muted-foreground">
                {hasUsage && tokens.unreportedCount === 0
                    ? "Every execution in this period reported usage."
                    : "The total includes only executions that reported usage. Executions without it are not counted as zero tokens, so the real total may be higher."}
            </p>
        </section>
    );
}
