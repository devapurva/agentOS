import { mockRunApi, problem, RUN_ID } from "./support/run-api-mock";
import { runPanel } from "./support/run-panel";
import { addNode, expect, save, test } from "./support/workflows";

/** A saved one-node workflow: enough for the panel to accept a start. */
async function savedWorkflow(page: import("@playwright/test").Page) {
    await addNode(page, "Input");
    await save(page);
    const run = runPanel(page);
    await run.open();
    return run;
}

test.describe("run errors (mocked run API)", () => {
    test("a server failure is explained and nothing is left running", async ({ page, workflow }) => {
        await mockRunApi(page, workflow.id, { start: () => problem(500, "INTERNAL_ERROR") });
        const run = await savedWorkflow(page);
        await run.start("hello");

        await expect(run.panel.getByRole("alert")).toContainText(
            "Something went wrong on the server.",
        );
        await expect(run.panel.getByText("No run yet")).toBeVisible();
        await expect(run.runButton).toBeEnabled();
    });

    test("an expired session during a run is reported", async ({ page, workflow }) => {
        await mockRunApi(page, workflow.id, { start: () => problem(401, "UNAUTHENTICATED") });
        const run = await savedWorkflow(page);
        await run.start("hello");

        await expect(run.panel.getByRole("alert")).toContainText(
            "Your session has expired. Sign in again to continue.",
        );
    });

    test("a session that ends while watching a run says the run can't be read", async ({
        page,
        workflow,
    }) => {
        await mockRunApi(page, workflow.id, {
            start: () => ({ status: 202, data: { runId: RUN_ID, status: "running" } }),
            get: () => problem(401, "UNAUTHENTICATED"),
        });
        const run = await savedWorkflow(page);
        await run.start("hello");

        await expect(run.panel.getByRole("alert")).toContainText("can't be read any more");
        await expect(run.panel.getByRole("button", { name: "Stop watching" })).toBeVisible();
    });

    test("a real expired session sends the builder back to sign in", async ({ page, context, workflow }) => {
        await page.goto(`/workflows/${workflow.id}`);
        await expect(page.getByRole("heading", { level: 1, name: workflow.name })).toBeVisible();

        await context.clearCookies();
        await page.goto(`/workflows/${workflow.id}`);
        await expect(page).toHaveURL(/\/login$/);
    });

    test("a rate limit tells the user to wait", async ({ page, workflow }) => {
        await mockRunApi(page, workflow.id, { start: () => problem(429, "RATE_LIMITED") });
        const run = await savedWorkflow(page);
        await run.start("hello");

        await expect(run.panel.getByRole("alert")).toContainText(
            "You have started too many workflows recently.",
        );
        await expect(run.runButton).toBeEnabled();
    });

    test("a failing status request is shown as a delay, not as a failed run", async ({
        page,
        workflow,
    }) => {
        await mockRunApi(page, workflow.id, {
            start: () => ({ status: 202, data: { runId: RUN_ID, status: "running" } }),
            get: () => problem(500, "INTERNAL_ERROR"),
        });
        const run = await savedWorkflow(page);
        await run.start("hello");

        await expect(run.panel.getByRole("alert")).toContainText("Updates are delayed");
        await expect(run.panel.getByRole("button", { name: "Retry now" })).toBeVisible();
    });
});
