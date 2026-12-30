import {
    eventsAfter,
    mockRunApi,
    RUN_ID,
    runSummary,
    successfulEvents,
} from "./support/run-api-mock";
import { runPanel } from "./support/run-panel";
import { buildSavedFlow, canvasNode, expect, test } from "./support/workflows";

const INPUT = "hello debugger";
const OUTPUT = "HELLO DEBUGGER";

test.describe("execution debugger (mocked run API)", () => {
    test("follows a run to success and shows its timeline, node states and values", async ({
        page,
        workflow,
    }) => {
        const ids = await buildSavedFlow(page);
        const all = successfulEvents(ids, INPUT, OUTPUT);
        let revision = 1;

        const api = await mockRunApi(page, workflow.id, {
            start: (body) => {
                revision = body.expectedRevision;
                return { status: 202, data: { runId: RUN_ID, status: "running" } };
            },
            get: ({ afterSeq, call }) =>
                call === 1
                    ? {
                          status: 200,
                          data: {
                              run: runSummary(workflow.id, revision, "running", 4),
                              events: eventsAfter(all.slice(0, 4), afterSeq),
                          },
                      }
                    : {
                          status: 200,
                          data: {
                              run: runSummary(workflow.id, revision, "succeeded", all.length, {
                                  outputs: [{ nodeId: ids.output, output: OUTPUT }],
                              }),
                              events: eventsAfter(all, afterSeq),
                          },
                      },
        });

        const run = runPanel(page);
        await run.open();
        await run.start(INPUT);

        // Mid-run: running, with the first events and the tool node active.
        await expect(run.panel.getByRole("status")).toContainText("Running");
        await expect(canvasNode(page, "Tool").first()).toContainText("Running");

        // Finished.
        await expect(run.panel.getByRole("status")).toContainText("Succeeded");
        const timeline = run.panel.getByRole("list", { name: "Run events" });
        await expect(timeline.getByRole("listitem")).toHaveCount(all.length);
        await expect(timeline).toContainText("Run started");
        await expect(timeline).toContainText("Run succeeded");
        for (const label of ["Input", "Tool", "Output"]) {
            await expect(canvasNode(page, label).first()).toContainText("Completed");
        }

        // Inspect the tool node's input and output from the timeline.
        await timeline.getByRole("button", { name: /Node completed.*Tool/ }).click();
        const details = run.panel.getByRole("region", { name: "Node details" });
        await expect(details).toContainText("Tool");
        await expect(details.getByLabel("Input", { exact: true })).toHaveText(INPUT);
        await expect(details.getByLabel("Output", { exact: true })).toHaveText(OUTPUT);

        // Exactly one start, and nothing but the mocked endpoints was used.
        expect(api.requests.filter((request) => request.method === "POST")).toHaveLength(1);
        expect(api.unhandled).toEqual([]);
    });

    test("reconnects to an active run after a refresh and follows it to the end", async ({
        page,
        workflow,
    }) => {
        const ids = await buildSavedFlow(page);
        const all = successfulEvents(ids, INPUT, OUTPUT);
        let revision = 1;
        let finished = false;

        const view = () =>
            finished
                ? {
                      run: runSummary(workflow.id, revision, "succeeded", all.length, {
                          outputs: [{ nodeId: ids.output, output: OUTPUT }],
                      }),
                      events: all,
                  }
                : {
                      run: runSummary(workflow.id, revision, "running", 4),
                      events: all.slice(0, 4),
                  };

        await mockRunApi(page, workflow.id, {
            active: () => ({
                status: 200,
                data: {
                    run: {
                        runId: RUN_ID,
                        status: "running",
                        workflowRevision: revision,
                        startedAt: view().run.startedAt,
                    },
                },
            }),
            start: (body) => {
                revision = body.expectedRevision;
                return { status: 202, data: { runId: RUN_ID, status: "running" } };
            },
            get: ({ afterSeq }) => {
                const { run, events } = view();
                return { status: 200, data: { run, events: eventsAfter(events, afterSeq) } };
            },
        });

        const run = runPanel(page);
        await run.open();
        await run.start(INPUT);
        await expect(run.panel.getByRole("status")).toContainText("Running");

        await page.reload();

        // The panel opens by itself on the run that is still going.
        await expect(run.panel.getByRole("status")).toContainText("Running");
        await expect(
            run.panel.getByRole("list", { name: "Run events" }).getByRole("listitem"),
        ).toHaveCount(4);
        await expect(run.panel.getByRole("button", { name: "Stop run" })).toBeEnabled();

        finished = true;
        await expect(run.panel.getByRole("status")).toContainText("Succeeded");
        await expect(
            run.panel.getByRole("list", { name: "Run events" }).getByRole("listitem"),
        ).toHaveCount(all.length);
    });

    test("stops a run and shows it as cancelled", async ({ page, workflow }) => {
        const ids = await buildSavedFlow(page);
        const all = successfulEvents(ids, INPUT, OUTPUT);
        let revision = 1;
        // The run's lifecycle after a stop: running, then running with the stop
        // recorded, then cancelled once the test lets the "worker" notice it.
        let cancelRequestedAt: string | null = null;
        let workerStopped = false;
        const stopRequestedAt = "2026-01-01T00:00:05.000Z";

        await mockRunApi(page, workflow.id, {
            start: (body) => {
                revision = body.expectedRevision;
                return { status: 202, data: { runId: RUN_ID, status: "running" } };
            },
            cancel: () => {
                cancelRequestedAt = stopRequestedAt;
                return {
                    status: 202,
                    data: { runId: RUN_ID, status: "running", cancelRequested: true },
                };
            },
            get: ({ afterSeq }) => ({
                status: 200,
                data: {
                    run: workerStopped
                        ? runSummary(workflow.id, revision, "cancelled", 4, {
                              errorCode: "RUN_CANCELLED",
                              errorMessage: "The run was cancelled.",
                              cancelRequestedAt,
                          })
                        : runSummary(workflow.id, revision, "running", 4, { cancelRequestedAt }),
                    events: eventsAfter(all.slice(0, 4), afterSeq),
                },
            }),
        });

        const run = runPanel(page);
        await run.open();
        await run.start(INPUT);
        await expect(run.panel.getByRole("status")).toContainText("Running");

        await run.panel.getByRole("button", { name: "Stop run" }).click();
        await expect(run.panel.getByRole("button", { name: "Stop requested" })).toBeDisabled();
        // Still running, with the stop recorded: the first status line is the run's.
        await expect(run.panel.getByRole("status").first()).toContainText("Running");
        await expect(run.panel.getByRole("status").first()).toContainText("Stop requested");

        // The run ends only when the next poll sees it stopped.
        workerStopped = true;
        await expect(run.panel.getByRole("status").first()).toContainText("Cancelled");
        await expect(run.panel.getByRole("alert")).toContainText("The run was cancelled.");
        await expect(run.panel.getByRole("button", { name: "Clear run" })).toBeVisible();
    });
});
