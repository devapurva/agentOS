"use client";

import { createContext, useContext } from "react";
import { useStore } from "zustand";
import type {
    RunState,
    RunStore,
} from "@/features/workflows/run/run-store";

export const RunStoreContext = createContext<RunStore | null>(null);

export function useRunStoreApi() {
    const store = useContext(RunStoreContext);
    if (!store) {
        throw new Error("Run state must be used within the WorkflowBuilder.");
    }
    return store;
}

export function useRunStore<T>(selector: (state: RunState) => T) {
    return useStore(useRunStoreApi(), selector);
}
