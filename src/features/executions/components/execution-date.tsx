"use client";

import { useSyncExternalStore } from "react";
import { formatExecutionDate } from "@/features/executions/executions-format";

function subscribe() {
    return () => {};
}

/**
 * Server rendering and hydration use UTC so both produce identical text.
 * Once mounted in the browser, the date switches to the user's time zone.
 */
export function ExecutionDate({ isoDate }: { isoDate: string }) {
    const isBrowser = useSyncExternalStore(
        subscribe,
        () => true,
        () => false,
    );

    return (
        <time dateTime={isoDate}>
            {formatExecutionDate(isoDate, isBrowser ? undefined : "UTC")}
        </time>
    );
}
