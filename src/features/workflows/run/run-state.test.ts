import { describe, expect, it } from "vitest";
import {
    approvalDecided,
    events,
    nodeCompleted,
    nodeFailed,
    nodeSkipped,
    nodeStarted,
    nodeWaiting,
    runFailed,
    runPaused,
    runResumed,
    runStarted,
    runSucceeded,
} from "@/features/workflows/run/fixtures";
import {
    contiguousSeq,
    deriveNodeViews,
    mergeEvents,
    toTimeline,
} from "@/features/workflows/run/run-state";

const history = events(
    runStarted("in", "ai", "out"),
    nodeStarted("in"),
    nodeCompleted("in", "hi"),
    nodeStarted("ai", "hi"),
    nodeCompleted("ai", "reply"),
    nodeStarted("out", "reply"),
    nodeCompleted("out", "reply"),
    runSucceeded(),
);

describe("mergeEvents", () => {
    it("appends new events in order", () => {
        const merged = mergeEvents(history.slice(0, 3), history.slice(3, 5));

        expect(merged.map(({ seq }) => seq)).toEqual([1, 2, 3, 4, 5]);
    });

    it("sorts events that arrive out of order", () => {
        const merged = mergeEvents(history.slice(0, 2), [history[4], history[2], history[3]]);

        expect(merged.map(({ seq }) => seq)).toEqual([1, 2, 3, 4, 5]);
    });

    it("ignores events it already holds, within and across calls", () => {
        const once = mergeEvents([], history.slice(0, 4));
        const twice = mergeEvents(once, history.slice(2, 6));
        const repeated = mergeEvents(twice, [history[0], history[0], history[5]]);

        expect(repeated.map(({ seq }) => seq)).toEqual([1, 2, 3, 4, 5, 6]);
    });

    it("keeps the first copy of an event", () => {
        const changed = { ...history[1], timestamp: "2030-01-01T00:00:00.000Z" };

        expect(mergeEvents([history[1]], [changed])[0]).toBe(history[1]);
    });

    it("returns the same array when nothing is new, so nothing re-renders", () => {
        const held = mergeEvents([], history);

        expect(mergeEvents(held, history.slice(2))).toBe(held);
        expect(mergeEvents(held, [])).toBe(held);
    });

    it("does not change what it was given", () => {
        const held = history.slice(0, 2);
        mergeEvents(held, history.slice(2));

        expect(held).toHaveLength(2);
    });
});

describe("contiguousSeq", () => {
    it("counts events with none missing", () => {
        expect(contiguousSeq([])).toBe(0);
        expect(contiguousSeq(history.slice(0, 4))).toBe(4);
    });

    it("stops at a gap, so that the missing event is asked for again", () => {
        expect(contiguousSeq([history[0], history[1], history[3], history[4]])).toBe(2);
        expect(contiguousSeq([history[1], history[2]])).toBe(0);
    });
});

describe("deriveNodeViews", () => {
    it("lists every node as pending once the run has started", () => {
        const views = deriveNodeViews(events(runStarted("a", "b")), "running");

        expect(views).toEqual({ a: { status: "pending" }, b: { status: "pending" } });
    });

    it("follows a node from running to completed, keeping what was recorded", () => {
        const running = deriveNodeViews(history.slice(0, 4), "running");
        expect(running.ai).toMatchObject({ status: "running", input: "hi" });

        const done = deriveNodeViews(history.slice(0, 5), "running");
        expect(done.ai).toMatchObject({
            status: "succeeded",
            input: "hi",
            output: "reply",
        });
        expect(done.out).toEqual({ status: "pending" });
    });

    it("records a condition's branch and a node's usage", () => {
        const usage = { inputTokens: 1, outputTokens: 2, totalTokens: 3 };
        const views = deriveNodeViews(
            events(
                runStarted("c", "ai"),
                nodeStarted("c"),
                nodeCompleted("c", "x", { branch: "true" }),
                nodeStarted("ai"),
                {
                    type: "node.completed",
                    nodeId: "ai",
                    payload: { output: "y", usage },
                },
            ),
            "running",
        );

        expect(views.c.branch).toBe("true");
        expect(views.ai.usage).toEqual(usage);
    });

    it("marks failed and skipped nodes, with their reasons", () => {
        const views = deriveNodeViews(
            events(
                runStarted("a", "b", "c"),
                nodeStarted("a"),
                nodeFailed("a", "AGENT_INACTIVE", "Inactive."),
                nodeSkipped("b", "run_failed"),
                nodeSkipped("c", "branch_not_taken"),
                runFailed("a", "AGENT_INACTIVE", "Inactive."),
            ),
            "failed",
        );

        expect(views.a).toMatchObject({
            status: "failed",
            error: { code: "AGENT_INACTIVE", message: "Inactive." },
        });
        expect(views.b).toMatchObject({ status: "skipped", skipReason: "run_failed" });
        expect(views.c.skipReason).toBe("branch_not_taken");
    });

    it("never calls a node running once the stored status says the run ended", () => {
        // A recovered run records no event for the node it was in.
        const held = history.slice(0, 4);

        expect(deriveNodeViews(held, "running").ai.status).toBe("running");
        expect(deriveNodeViews(held, "failed").ai.status).toBe("interrupted");
        expect(deriveNodeViews(held, "cancelled").ai.status).toBe("interrupted");
        // Nodes that never started are not given a result either.
        expect(deriveNodeViews(held, "failed").out.status).toBe("pending");
    });

    it("trusts the stored status over the events, in both directions", () => {
        // Every event but the last: replaying this would say running.
        const views = deriveNodeViews(history.slice(0, 7), "succeeded");

        expect(Object.values(views).map(({ status }) => status)).toEqual([
            "succeeded",
            "succeeded",
            "succeeded",
        ]);
    });

    it("invents nothing for a run with no events", () => {
        expect(deriveNodeViews([], null)).toEqual({});
    });
});

describe("toTimeline", () => {
    const entries = toTimeline(
        events(
            runStarted("a", "b"),
            nodeStarted("a"),
            nodeFailed("a", "BOOM", "It broke."),
            nodeSkipped("b"),
            runFailed("a", "BOOM", "It broke."),
        ),
    );

    it("lists every event in order with its type, time and sequence", () => {
        expect(entries.map(({ seq, type }) => [seq, type])).toEqual([
            [1, "run.started"],
            [2, "node.started"],
            [3, "node.failed"],
            [4, "node.skipped"],
            [5, "run.failed"],
        ]);
        expect(entries.every(({ timestamp }) => timestamp.endsWith("Z"))).toBe(true);
    });

    it("leaves run-level events without a node, except the failure's node", () => {
        expect(entries[0].nodeId).toBeUndefined();
        expect(entries[4].nodeId).toBe("a");
        const succeeded = toTimeline(events(runStarted("a"), runSucceeded()));
        expect(succeeded[1].nodeId).toBeUndefined();
    });

    it("carries failure details, and only where an event recorded them", () => {
        expect(entries[2].failure).toEqual({ code: "BOOM", message: "It broke." });
        expect(entries[4].failure).toEqual({ code: "BOOM", message: "It broke." });
        expect(entries[1].failure).toBeUndefined();
        expect(entries[3].failure).toBeUndefined();
    });

    it("describes branches and skips in words", () => {
        const withBranch = toTimeline(
            events(runStarted("c"), nodeStarted("c"), nodeCompleted("c", "x", { branch: "false" })),
        );
        expect(withBranch[2].summary).toMatch(/false branch/);
        expect(entries[3].summary).toMatch(/already failed/);
    });
});

describe("a paused run", () => {
    const toApproval = events(
        runStarted("in", "ok", "out"),
        nodeStarted("in"),
        nodeCompleted("in", "hi"),
        nodeStarted("ok", "hi"),
        nodeWaiting("ok"),
        runPaused("approval"),
    );

    it("shows an approval node as waiting, and never as interrupted", () => {
        const views = deriveNodeViews(toApproval, "paused");

        expect(views.ok).toMatchObject({ status: "waiting", input: "hi" });
        expect(views.in.status).toBe("succeeded");
        expect(views.out.status).toBe("pending");
    });

    it.each(["cancelled", "failed"] as const)(
        "does not leave a waiting approval waiting once the run is %s",
        (status) => {
            const views = deriveNodeViews(toApproval, status);

            expect(views.ok).toMatchObject({ status: "interrupted", input: "hi" });
            expect(views.in.status).toBe("succeeded");
            expect(views.out.status).toBe("pending");
        },
    );

    it("also ends a waiting approval that holds a decision when the run ends", () => {
        const decided = events(
            runStarted("in", "ok", "out"),
            nodeStarted("in"),
            nodeCompleted("in", "hi"),
            nodeStarted("ok", "hi"),
            nodeWaiting("ok"),
            runPaused("approval"),
            approvalDecided("ok", "approved"),
        );
        const views = deriveNodeViews(decided, "cancelled");
        expect(views.ok).toMatchObject({
            status: "interrupted",
            decision: "approved",
        });
    });

    it("keeps a waiting approval waiting while the run is running or paused", () => {
        expect(deriveNodeViews(toApproval, "running").ok.status).toBe("waiting");
        expect(deriveNodeViews(toApproval, "paused").ok.status).toBe("waiting");
        expect(deriveNodeViews(toApproval, null).ok.status).toBe("waiting");
    });

    it("keeps a recorded decision on the node until the run applies it", () => {
        const decided = events(
            runStarted("in", "ok", "out"),
            nodeStarted("in"),
            nodeCompleted("in", "hi"),
            nodeStarted("ok", "hi"),
            nodeWaiting("ok"),
            runPaused("approval"),
            approvalDecided("ok", "approved"),
        );

        const views = deriveNodeViews(decided, "paused");
        expect(views.ok).toMatchObject({ status: "waiting", decision: "approved" });
    });

    it("finishes the node once the resumed run completes it", () => {
        const all = events(
            runStarted("in", "ok", "out"),
            nodeStarted("in"),
            nodeCompleted("in", "hi"),
            nodeStarted("ok", "hi"),
            nodeWaiting("ok"),
            runPaused("approval"),
            approvalDecided("ok", "approved"),
            runResumed("paused"),
            nodeCompleted("ok", "hi"),
        );

        const views = deriveNodeViews(all, "running");
        expect(views.ok).toMatchObject({ status: "succeeded", decision: "approved" });
    });

    it("does not call a node interrupted just because the run is paused", () => {
        const midNode = events(runStarted("in", "ai"), nodeStarted("in"));

        expect(deriveNodeViews(midNode, "paused").in.status).toBe("running");
        expect(deriveNodeViews(midNode, "failed").in.status).toBe("interrupted");
    });

    it("describes the new events in the timeline", () => {
        const all = events(
            runStarted("in", "ok", "out"),
            nodeStarted("in"),
            nodeCompleted("in", "hi"),
            nodeStarted("ok", "hi"),
            nodeWaiting("ok"),
            runPaused("approval"),
            approvalDecided("ok", "rejected"),
            runResumed("interrupted"),
        );

        expect(toTimeline(all).slice(4).map((entry) => entry.summary)).toEqual([
            "Waiting for approval",
            "Run paused for approval",
            "Rejected",
            "Run resumed",
        ]);
    });
});
