import {
    eventTypeLabels,
    formatEventTime,
} from "@/features/workflows/run/run-appearance";
import type { TimelineEntry } from "@/features/workflows/run/run-state";

/**
 * The run's events in order. An event with a node can be picked to inspect that
 * node; the others, which belong to the run, are plain rows.
 */
export function RunTimeline({
    entries,
    labelFor,
    selectedNodeId,
    onSelectNode,
}: {
    entries: readonly TimelineEntry[];
    labelFor: (nodeId: string) => string;
    selectedNodeId: string | null;
    onSelectNode: (nodeId: string) => void;
}) {
    if (entries.length === 0) {
        return (
            <p className="text-xs text-muted-foreground">
                No events yet. They appear here as the run records them.
            </p>
        );
    }

    return (
        <ol
            aria-label="Run events"
            className="divide-y divide-border/60 rounded-lg border border-border/70"
        >
            {entries.map((entry) => {
                const selected =
                    entry.nodeId !== undefined && entry.nodeId === selectedNodeId;
                const body = (
                    <>
                        <span className="w-7 shrink-0 text-right font-mono text-[10px] text-muted-foreground">
                            {entry.seq}
                        </span>
                        <span className="min-w-0 flex-1">
                            <span className="block text-xs font-medium">
                                {eventTypeLabels[entry.type]}
                                {entry.nodeId !== undefined && (
                                    <span className="font-normal text-muted-foreground">
                                        {" · "}
                                        <span className="break-words">
                                            {labelFor(entry.nodeId)}
                                        </span>
                                    </span>
                                )}
                            </span>
                            <span className="block break-words text-[11px] text-muted-foreground">
                                {entry.summary}
                            </span>
                            {entry.failure && (
                                <span className="mt-1 block break-words rounded-md bg-destructive/8 px-2 py-1 text-[11px] text-destructive">
                                    <span className="font-mono">
                                        {entry.failure.code}
                                    </span>
                                    {": "}
                                    {entry.failure.message}
                                </span>
                            )}
                        </span>
                        <time
                            dateTime={entry.timestamp}
                            className="shrink-0 font-mono text-[10px] text-muted-foreground"
                        >
                            {formatEventTime(entry.timestamp)}
                        </time>
                    </>
                );
                return (
                    <li key={entry.seq}>
                        {entry.nodeId !== undefined ? (
                            <button
                                type="button"
                                aria-pressed={selected}
                                aria-label={`Event ${entry.seq}: ${eventTypeLabels[entry.type]}, ${labelFor(entry.nodeId)}. Inspect this node.`}
                                onClick={() => onSelectNode(entry.nodeId as string)}
                                className={`flex w-full items-start gap-2 px-2.5 py-1.5 text-left transition hover:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring ${selected ? "bg-accent" : ""}`}
                            >
                                {body}
                            </button>
                        ) : (
                            <div className="flex items-start gap-2 px-2.5 py-1.5">
                                {body}
                            </div>
                        )}
                    </li>
                );
            })}
        </ol>
    );
}
