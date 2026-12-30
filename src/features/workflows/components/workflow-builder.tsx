"use client";

import { useEffect, useState } from "react";
import { ReactFlowProvider } from "@xyflow/react";
import { createBuilderStore } from "@/features/workflows/builder/builder-store";
import {
    BuilderStoreContext,
    useBuilderStore,
} from "@/features/workflows/builder/builder-store-context";
import { RunPanel } from "@/features/workflows/components/run-panel";
import { createRunApi } from "@/features/workflows/run/run-api";
import {
    createBrowserRunStorage,
    createRunStore,
} from "@/features/workflows/run/run-store";
import { RunStoreContext } from "@/features/workflows/run/run-store-context";
import { WorkflowCanvas } from "@/features/workflows/components/workflow-canvas";
import { WorkflowToolbar } from "@/features/workflows/components/workflow-toolbar";
import { saveWorkflowAction } from "@/features/workflows/workflows-actions";
import type {
    SaveWorkflowResult,
    Workflow,
} from "@/features/workflows/workflows-data";

/** Render with `key={workflow.id}` so each workflow gets its own store. */
export function WorkflowBuilder({ workflow }: { workflow: Workflow }) {
    const [store] = useState(() => createBuilderStore(workflow));
    // The state of the run being watched is kept apart from the workflow's, so
    // that nothing that happens to a run can mark the workflow unsaved.
    const [runStore] = useState(() =>
        createRunStore({
            workflowId: workflow.id,
            api: createRunApi(),
            getRevision: () => store.getState().revision,
            storage: createBrowserRunStorage(workflow.id),
        }),
    );

    // Picks up the run remembered for this workflow, and stops all polling when
    // the builder goes away. Leaving never stops the run on the server.
    useEffect(() => {
        runStore.getState().resume();
        return () => runStore.getState().dispose();
    }, [runStore]);

    // Next.js can keep this page mounted while it is hidden, so returning to
    // it may deliver a newer version to a store that already exists.
    useEffect(() => {
        store.getState().syncFromServer(workflow);
    }, [store, workflow]);

    useEffect(() => {
        const warnAboutUnsavedChanges = (event: BeforeUnloadEvent) => {
            const { isDirty, saveStatus } = store.getState();
            if (isDirty || saveStatus === "saving") event.preventDefault();
        };
        window.addEventListener("beforeunload", warnAboutUnsavedChanges);
        return () =>
            window.removeEventListener("beforeunload", warnAboutUnsavedChanges);
    }, [store]);

    const save = async () => {
        const snapshot = store.getState().beginSave();
        if (!snapshot) return;

        let result: SaveWorkflowResult;
        try {
            result = await saveWorkflowAction({
                id: workflow.id,
                revision: snapshot.revision,
                definition: snapshot.definition,
            });
        } catch {
            result = {
                status: "error",
                message:
                    "The server could not be reached. Check your connection and try again.",
            };
        }
        store.getState().finishSave(snapshot, result);
    };

    return (
        <BuilderStoreContext.Provider value={store}>
            <RunStoreContext.Provider value={runStore}>
                <ReactFlowProvider>
                    {/* 11rem is the shell's header plus the page padding. */}
                    <div className="flex h-[calc(100dvh-11rem)] min-h-[34rem] min-w-0 flex-col overflow-hidden rounded-xl border border-border/80 bg-card">
                        <WorkflowToolbar
                            name={workflow.name}
                            onSave={() => void save()}
                        />
                        <SaveProblem />
                        <WorkflowCanvas />
                        <RunPanel />
                    </div>
                </ReactFlowProvider>
            </RunStoreContext.Provider>
        </BuilderStoreContext.Provider>
    );
}

function SaveProblem() {
    const saveStatus = useBuilderStore((state) => state.saveStatus);
    const saveError = useBuilderStore((state) => state.saveError);

    if (saveStatus !== "error" && saveStatus !== "conflict") return null;

    return (
        <div
            role="alert"
            className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-destructive/30 bg-destructive/8 px-4 py-2.5 text-xs"
        >
            {saveStatus === "error" ? (
                <p>{saveError} Your changes are still here.</p>
            ) : (
                <>
                    <p>
                        This workflow was changed in another tab or window. Your
                        changes are still here, but saving them would overwrite
                        the newer version.
                    </p>
                    {/* The browser asks for confirmation before discarding. */}
                    <button
                        type="button"
                        onClick={() => window.location.reload()}
                        className="rounded-lg border border-border bg-background px-3 py-1.5 font-medium transition hover:bg-accent"
                    >
                        Discard mine and load latest
                    </button>
                </>
            )}
        </div>
    );
}
