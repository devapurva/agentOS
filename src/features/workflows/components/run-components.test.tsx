import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { RunNodeDetails } from "@/features/workflows/components/run-node-details";
import { RunTimeline } from "@/features/workflows/components/run-timeline";
import {
    events,
    nodeCompleted,
    nodeFailed,
    nodeSkipped,
    nodeStarted,
    runFailed,
    runStarted,
    runSucceeded,
} from "@/features/workflows/run/fixtures";
import { deriveNodeViews, toTimeline } from "@/features/workflows/run/run-state";

const labels: Record<string, string> = { in: "Start", ai: "Summarise", out: "Finish" };
const labelFor = (id: string) => labels[id] ?? id;
const noop = () => {};

const failed = events(
    runStarted("in", "ai", "out"),
    nodeStarted("in"),
    nodeCompleted("in", "hi"),
    nodeStarted("ai", "hi"),
    nodeFailed("ai", "AGENT_INACTIVE", "The agent is inactive."),
    nodeSkipped("out", "run_failed"),
    runFailed("ai", "AGENT_INACTIVE", "The agent is inactive."),
);

const render = (entries = toTimeline(failed), selectedNodeId: string | null = null) =>
    renderToStaticMarkup(
        <RunTimeline
            entries={entries}
            labelFor={labelFor}
            selectedNodeId={selectedNodeId}
            onSelectNode={noop}
        />,
    );

describe("RunTimeline", () => {
    it("shows an empty state before any event", () => {
        expect(render([])).toContain("No events yet");
    });

    it("lists every event in order, with its sequence number and time", () => {
        const html = render();

        const order = ["Run started", "Node started", "Node completed", "Node failed", "Node skipped", "Run failed"].map(
            (text) => html.indexOf(text),
        );
        expect(order.every((position) => position >= 0)).toBe(true);
        expect([...order].sort((a, b) => a - b)).toEqual(order);
        expect(html.match(/<li/g)).toHaveLength(7);
        expect(html.match(/<time dateTime="/g)).toHaveLength(7);
        for (const seq of [1, 2, 3, 4, 5, 6, 7]) {
            expect(html).toContain(`>${seq}</span>`);
        }
    });

    it("names the node by its label on the canvas, falling back to its ID", () => {
        const html = render(toTimeline(events(runStarted("x"), nodeStarted("ghost"))));

        expect(html).toContain("ghost");
        expect(render()).toContain("Summarise");
    });

    it("shows failure details exactly as recorded", () => {
        const html = render();

        expect(html).toContain("AGENT_INACTIVE");
        expect(html).toContain("The agent is inactive.");
    });

    it("makes node events buttons and leaves run-level events as plain rows", () => {
        const html = render(toTimeline(events(runStarted("in"), nodeStarted("in"), runSucceeded())));

        // One node event, so one button. The run's own events have none.
        expect(html.match(/<button/g)).toHaveLength(1);
        expect(html).toContain('aria-label="Event 2: Node started, Start. Inspect this node."');
    });

    it("marks the event of the selected node", () => {
        const html = render(toTimeline(failed), "ai");

        expect(html.match(/aria-pressed="true"/g)?.length).toBeGreaterThan(0);
        expect(html).toContain('aria-pressed="false"');
    });

    it("is an accessible list", () => {
        expect(render()).toContain('<ol aria-label="Run events"');
    });
});

describe("RunNodeDetails", () => {
    const views = deriveNodeViews(failed, "failed");
    const show = (nodeId: string, extra: Partial<Parameters<typeof RunNodeDetails>[0]> = {}) =>
        renderToStaticMarkup(
            <RunNodeDetails
                label={labelFor(nodeId)}
                nodeType="agent"
                view={views[nodeId]}
                runEnded
                toolId={null}
                canvasDiffers={false}
                {...extra}
            />,
        );

    it("shows the input and output a node recorded", () => {
        const html = show("in");

        expect(html).toContain("Completed");
        expect(html).toContain(">hi<");
        expect(html).toContain('aria-label="Input"');
        expect(html).toContain('aria-label="Output"');
    });

    it("shows a failure with its code and message", () => {
        const html = show("ai");

        expect(html).toContain("Failed");
        expect(html).toContain("AGENT_INACTIVE");
        expect(html).toContain("The agent is inactive.");
        expect(html).toContain('role="alert"');
        // It started, so its input is known; it never produced an output.
        expect(html).toContain('aria-label="Input"');
        expect(html).not.toContain('aria-label="Output"');
    });

    it("explains a skipped node and invents no input or output for it", () => {
        const html = show("out");

        expect(html).toContain("Skipped");
        expect(html).toContain("The run had already failed.");
        expect(html).not.toContain('aria-label="Input"');
    });

    it("says a node was not reached when the run ended before it", () => {
        const html = renderToStaticMarkup(
            <RunNodeDetails
                label="Later"
                nodeType="output"
                view={{ status: "pending" }}
                runEnded
                toolId={null}
                canvasDiffers={false}
            />,
        );

        expect(html).toContain("Not reached");
        expect(html).toContain("The run ended before this node was reached.");
    });

    it("says a node that is still pending has not started", () => {
        const html = renderToStaticMarkup(
            <RunNodeDetails
                label="Later"
                nodeType="output"
                view={{ status: "pending" }}
                runEnded={false}
                toolId={null}
                canvasDiffers={false}
            />,
        );

        expect(html).toContain("has not started yet");
    });

    it("says a node that was running when the run was recovered was interrupted", () => {
        const html = renderToStaticMarkup(
            <RunNodeDetails
                label="Summarise"
                nodeType="agent"
                view={deriveNodeViews(failed.slice(0, 4), "failed").ai}
                runEnded
                toolId={null}
                canvasDiffers={false}
            />,
        );

        expect(html).toContain("Interrupted");
        expect(html).toContain("the run ended before it recorded a result");
    });

    it("shows a simulated tool only when it is given, and tokens only when recorded", () => {
        const usage = { inputTokens: 5, outputTokens: null, totalTokens: 9 };
        const html = renderToStaticMarkup(
            <RunNodeDetails
                label="Up"
                nodeType="tool"
                view={{ status: "succeeded", output: "HI", usage }}
                runEnded
                toolId="uppercase"
                canvasDiffers={false}
            />,
        );

        expect(html).toContain("Simulated tool:");
        expect(html).toContain("uppercase");
        expect(html).toContain("5 in · 9 total");
        expect(show("in")).not.toContain("Simulated tool");
        expect(show("in")).not.toContain("Tokens");
    });

    it("warns when the canvas no longer matches the run", () => {
        expect(show("in", { canvasDiffers: true })).toContain("The canvas has changed");
        expect(show("in")).not.toContain("The canvas has changed");
    });

    it("handles a node that is not part of the run", () => {
        expect(show("zzz", { view: undefined })).toContain("isn&#x27;t part of the run");
    });

    it("cuts very long values for display and offers the rest", () => {
        const long = "x".repeat(5_000);
        const html = renderToStaticMarkup(
            <RunNodeDetails
                label="Big"
                nodeType="agent"
                view={{ status: "succeeded", input: "i", output: long }}
                runEnded
                toolId={null}
                canvasDiffers={false}
            />,
        );

        expect(html).toContain("Show all 5,000 characters");
        expect(html).not.toContain("x".repeat(2_001));
        expect(html).toContain("break-words");
        expect(html).toContain("overflow-auto");
    });

    it("shows an empty output as empty, not as nothing", () => {
        const html = renderToStaticMarkup(
            <RunNodeDetails
                label="E"
                nodeType="agent"
                view={{ status: "succeeded", input: "", output: "" }}
                runEnded
                toolId={null}
                canvasDiffers={false}
            />,
        );

        expect(html).toContain("(empty)");
    });
});
