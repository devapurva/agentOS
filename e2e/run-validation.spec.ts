import { mockRunApi, problem, RUN_ID } from "./support/run-api-mock";
import { runPanel } from "./support/run-panel";
import { addNode, buildSavedFlow, expect, save, test } from "./support/workflows";

test.describe("a run only starts from a saved, runnable workflow", () => {
    test("unsaved edits cannot be run", async ({ page, workflow }) => {
        const api = await mockRunApi(page, workflow.id, {});
        await buildSavedFlow(page);

        await addNode(page, "Tool");
        const run = runPanel(page);
        await run.open();

        await expect(run.runButton).toBeDisabled();
        await expect(run.panel).toContainText("Save your changes first");

        // Even a forced click starts nothing.
        await run.runButton.click({ force: true });
        expect(api.requests.filter((request) => request.method === "POST")).toHaveLength(0);

        await save(page);
        await expect(run.runButton).toBeEnabled();
    });

    test("a workflow the server finds unrunnable shows why and starts no run", async ({
        page,
        workflow,
    }) => {
        // The readiness rules themselves are unit tested; this checks the page.
        const api = await mockRunApi(page, workflow.id, {
            start: () =>
                problem(422, "WORKFLOW_NOT_READY", [
                    "The workflow needs an Output node.",
                ]),
        });
        await addNode(page, "Input");
        await save(page);

        const run = runPanel(page);
        await run.open();
        await run.start("hello");

        const alert = run.panel.getByRole("alert");
        await expect(alert).toContainText("This workflow can't run yet.");
        await expect(alert).toContainText("The workflow needs an Output node.");
        await expect(run.panel.getByText("No run yet")).toBeVisible();
        expect(api.requests.filter((request) => request.path.includes(RUN_ID))).toHaveLength(0);
    });

    test("an input over the limit is refused before any request", async ({ page, workflow }) => {
        const api = await mockRunApi(page, workflow.id, {});
        await addNode(page, "Input");
        await save(page);

        const run = runPanel(page);
        await run.open();
        await run.input.fill("x".repeat(16_001));
        await run.runButton.click();

        await expect(run.panel.getByRole("alert")).toContainText("16,000 characters or fewer");
        expect(api.requests.filter((request) => request.method === "POST")).toHaveLength(0);
    });

    test("with execution switched off, the real API says so", async ({ page, workflow }) => {
        test.skip(
            Boolean(process.env.E2E_BASE_URL),
            "Only against the server this suite starts, where execution is forced off.",
        );
        await addNode(page, "Input");
        await save(page);

        const run = runPanel(page);
        await run.open();
        await run.start("hello");

        await expect(run.panel.getByRole("alert")).toContainText(
            "Running workflows isn't available yet.",
        );
        void workflow;
    });
});
