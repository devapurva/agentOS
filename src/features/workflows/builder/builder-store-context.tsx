"use client";

import { createContext, useContext } from "react";
import { useStore } from "zustand";
import type {
    BuilderState,
    BuilderStore,
} from "@/features/workflows/builder/builder-store";

export const BuilderStoreContext = createContext<BuilderStore | null>(null);

/** The store itself, for reading the latest state inside event handlers. */
export function useBuilderStoreApi() {
    const store = useContext(BuilderStoreContext);
    if (!store) {
        throw new Error(
            "Builder state must be used within the WorkflowBuilder.",
        );
    }
    return store;
}

export function useBuilderStore<T>(selector: (state: BuilderState) => T) {
    return useStore(useBuilderStoreApi(), selector);
}
