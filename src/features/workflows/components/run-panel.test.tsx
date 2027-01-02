import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { createBuilderStore } from "@/features/workflows/builder/builder-store";
import { BuilderStoreContext } from "@/features/workflows/builder/builder-store-context";
import { RunPanel } from "@/features/workflows/components/run-panel";
import {
    RUN_ID,
    WORKFLOW_ID,
    approvalDecided,
    events,
    nodeCompleted,
    nodeStarted,
    nodeWaiting,
    runPaused,
    runResumed,
    runStarted,
    runSucceeded,
    runSummary,
} from "@/features/workflows/run/fixtures";
import type { RunApi } from "@/features/workflows/run/run-api";
import type { RunSummary } from "@/features/workflows/run/run-data";
import {
    createRunStore,
    type RunState,
} from "@/features/workflows/run/run-store";
import { RunStoreContext } from "@/features/workflows/run/run-store-context";
import type { WorkflowDefinition } from "@/features/workflows/workflows-data";

const definition: WorkflowDefinition = {
    schemaVersion: 1,
    nodes: [
        ["in", "input", "Start"],
        ["ok", "approval", "Manager sign-off"],
        ["out", "output", "Finish"],
    ].map(([id, type, label], index) => ({
        id,
        type,
        position: { x: index * 100, y: 0 },
        data: { label },
    })) as WorkflowDefinition["nodes"],
    edges: [
        { id: "a", source: "in", target: "ok" },
        { id: "b", source: "ok", target: "out" },
    ],
};

const toApproval = events(
    runStarted("in", "ok", "out"),
    nodeStarted("in"),
    nodeCompleted("in", "hi"),
    nodeStarted("ok", "hi"),
    nodeWaiting("ok"),
    runPaused("approval"),
);

const unused = () => {
    throw new Error("The panel must not call the API while rendering.");
};
const api: RunApi = {
    active: unused,
    start: unused,
    get: unused,
    cancel: unused,
    recover: unused,
    pause: unused,
    decide: unused,
    resume: unused,
};

/** The panel as it renders for a run in the given state. */
function panel(
    run: Partial<RunSummary>,
    held: typeof toApproval = toApproval,
    state: Partial<RunState> = {},
) {
    const runStore = createRunStore({
        workflowId: WORKFLOW_ID,
        api,
        getRevision: () => 1,
    });
    runStore.setState({
        phase: "watching",
        runId: RUN_ID,
        run: runSummary({ lastSeq: held.length, ...run }),
        events: held,
        ...state,
    });
    // A server render reads a store's initial state, not its current one. The
    // panel is rendered in the state that was just set.
    runStore.getInitialState = () => runStore.getState();
    const builder = createBuilderStore({ definition, revision: 1 });
    return renderToStaticMarkup(
        <BuilderStoreContext.Provider value={builder}>
            <RunStoreContext.Provider value={runStore}>
                <RunPanel />
            </RunStoreContext.Provider>
        </BuilderStoreContext.Provider>,
    );
}

/** The attributes of the first button whose text is exactly the label. */
function button(html: string, label: string) {
    return [...html.matchAll(/<button([^>]*)>(.*?)<\/button>/g)].find(
        ([, , inner]) => inner.replace(/<[^>]*>/g, "") === label,
    )?.[1];
}

/** The Run button, which shares its name with the panel's toggle. */
const startButton = (html: string) =>
    html.match(/<button[^>]*data-testid="run-start"[^>]*>/)?.[0];

const waiting = {
    status: "paused",
    pauseReason: "approval",
    waitingNodeId: "ok",
} as const;

describe("RunPanel: a running run", () => {
    const html = panel({ status: "running" }, toApproval.slice(0, 2));

    it("can be paused or stopped, and not resumed", () => {
        expect(button(html, "Pause run")).toBeDefined();
        expect(button(html, "Stop run")).toBeDefined();
        expect(button(html, "Resume run")).toBeUndefined();
        expect(html).toContain("Running");
    });

    it("blocks a second run while one is in progress", () => {
        expect(startButton(html)).toMatch(/ disabled=""/);
    });

    it("shows a requested pause as pending, and cannot ask twice", () => {
        const pausing = panel(
            { status: "running", pauseRequestedAt: "2026-01-01T00:00:03.000Z" },
            toApproval.slice(0, 2),
        );

        expect(pausing).toContain("Pausing");
        expect(button(pausing, "Pause requested")).toMatch(/ disabled=""/);
    });
});

describe("RunPanel: a run paused by the user", () => {
    const html = panel(
        { status: "paused", pauseReason: "manual" },
        events(runStarted("in", "ok", "out"), nodeStarted("in"), nodeCompleted("in"), runPaused("manual")),
    );

    it("is shown as paused and not as finished", () => {
        expect(html).toContain("Paused");
        expect(button(html, "Clear run")).toBeUndefined();
    });

    it("offers to resume or stop it, and to look again", () => {
        expect(button(html, "Resume run")).toBeDefined();
        expect(button(html, "Stop run")).toBeDefined();
        expect(button(html, "Check for updates")).toBeDefined();
        expect(button(html, "Pause run")).toBeUndefined();
    });

    it("keeps its workflow held, so another run is blocked", () => {
        expect(startButton(html)).toMatch(/ disabled=""/);
    });

    it("does not offer the approval controls or the stalled-run help", () => {
        expect(html).not.toContain("Approval needed");
        expect(html).not.toContain("Run not progressing?");
    });

    it("disables the controls while an action is under way", () => {
        const busy = panel({ status: "paused", pauseReason: "manual" }, toApproval, {
            action: "resuming",
        });

        expect(button(busy, "Resuming…")).toMatch(/ disabled=""/);
    });
});

describe("RunPanel: a run waiting for approval", () => {
    const html = panel(waiting);

    it("asks for the decision, naming the node by its label", () => {
        expect(html).toContain("Waiting for approval");
        expect(html).toContain('aria-label="Approval needed"');
        expect(html).toContain("Manager sign-off");
        expect(button(html, "Approve")).toBeDefined();
        expect(button(html, "Reject")).toBeDefined();
    });

    it("does not offer to resume a run that has nothing to continue with", () => {
        expect(button(html, "Resume run")).toBeUndefined();
        expect(button(html, "Continue run")).toBeUndefined();
        expect(button(html, "Stop run")).toBeDefined();
    });

    it("shows the waiting node as waiting in the timeline and details", () => {
        expect(html).toContain("Waiting for approval");
        expect(html).toContain("Run paused for approval");
    });

    it("disables both decisions while one is being recorded", () => {
        const busy = panel(waiting, toApproval, { action: "deciding" });

        expect(button(busy, "Working…")).toMatch(/ disabled=""/);
        expect(button(busy, "Reject")).toMatch(/ disabled=""/);
    });
});

describe("RunPanel: a run whose approval was decided", () => {
    const decided = events(
        runStarted("in", "ok", "out"),
        nodeStarted("in"),
        nodeCompleted("in", "hi"),
        nodeStarted("ok", "hi"),
        nodeWaiting("ok"),
        runPaused("approval"),
        approvalDecided("ok", "approved"),
    );
    const html = panel({ ...waiting, approvalDecision: "approved" }, decided);

    it("no longer asks, and offers to continue", () => {
        expect(html).not.toContain("Approval needed");
        expect(button(html, "Approve")).toBeUndefined();
        expect(button(html, "Continue run")).toBeDefined();
        expect(html).toContain("was approved");
        expect(html).toContain("Decided, paused");
    });

    it("says when the decision was a rejection", () => {
        const rejected = panel({ ...waiting, approvalDecision: "rejected" }, decided);

        expect(rejected).toContain("was rejected");
    });
});

describe("RunPanel: a run that has resumed", () => {
    const resumed = events(
        runStarted("in", "ok", "out"),
        nodeStarted("in"),
        nodeCompleted("in", "hi"),
        nodeStarted("ok", "hi"),
        nodeWaiting("ok"),
        runPaused("approval"),
        approvalDecided("ok", "approved"),
        runResumed("paused"),
    );

    it("is running again, with the whole history kept", () => {
        const html = panel({ status: "running" }, resumed);

        expect(html).toContain("Run resumed");
        expect(html).toContain("Run paused for approval");
        expect(button(html, "Pause run")).toBeDefined();
        expect(html).not.toContain("Approval needed");
        expect(button(html, "Continue run")).toBeUndefined();
    });
});

describe("RunPanel: a run that has ended", () => {
    const done = events(
        runStarted("in", "out"),
        nodeStarted("in"),
        nodeCompleted("in"),
        nodeStarted("out"),
        nodeCompleted("out"),
        runSucceeded(),
    );

    it("offers only to clear it", () => {
        const html = panel({ status: "succeeded", outputs: [{ nodeId: "out", output: "x" }] }, done);

        expect(button(html, "Clear run")).toBeDefined();
        for (const label of ["Pause run", "Resume run", "Continue run", "Stop run"]) {
            expect(button(html, label)).toBeUndefined();
        }
        expect(startButton(html)).not.toMatch(/ disabled=""/);
    });

    it("shows a cancelled run as ended, even though it was cancelled while paused", () => {
        const html = panel(
            {
                status: "cancelled",
                errorCode: "RUN_CANCELLED",
                errorMessage: "The run was cancelled.",
            },
            toApproval,
        );

        expect(html).toContain("The run was cancelled.");
        expect(button(html, "Clear run")).toBeDefined();
        expect(button(html, "Approve")).toBeUndefined();
    });
});

describe("RunPanel: notices for refusals that a retry cannot fix", () => {
    it.each([
        ["resume_budget_exhausted", "used all the recoveries it is allowed"],
        ["resume_limit_exceeded", "too much recorded data to continue"],
        ["pause_budget_exhausted", "used all the pauses it is allowed"],
        ["pause_limit_exceeded", "too much recorded data to make room for a pause"],
        ["decision_limit_exceeded", "too much recorded data to record the decision"],
        ["pause_not_recorded", "a stop was already requested"],
    ] as const)("shows %s without advising a retry", (code, text) => {
        const html = panel({ status: "running" }, toApproval.slice(0, 2), {
            notice: { tone: "error", code },
        });

        expect(html.toLowerCase()).toContain(text.toLowerCase());
        expect(html).not.toMatch(/Try again/);
    });
});

describe("RunPanel: the notice for a pause that was already carried out", () => {
    it("says the run is already paused, not that it is not running", () => {
        const html = panel({ status: "running" }, toApproval.slice(0, 2), {
            notice: { tone: "info", code: "already_paused" },
        });

        expect(html).toContain("The run is already paused.");
        expect(html).not.toContain("not running");
    });
});
