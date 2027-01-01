import {
    addNode,
    canvasNode,
    connect,
    createWorkflow,
    deleteWorkflow,
    expect,
    save,
    test,
} from "./support/workflows";

test.describe("workflow builder", () => {
    test("a new workflow opens an empty canvas and is listed", async ({ page, workflow }) => {
        await expect(page.getByText("Your canvas is empty")).toBeVisible();
        await expect(page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();

        await page.goto("/workflows");
        await expect(
            page.getByRole("link", { name: `Open ${workflow.name}`, exact: true }),
        ).toBeVisible();
    });

    test("adds, connects and configures nodes, saves, and keeps them after a reload", async ({
        page,
        workflow,
    }) => {
        await addNode(page, "Input");
        await addNode(page, "Tool");
        await addNode(page, "Output");
        await expect(page.getByRole("status").filter({ hasText: "Unsaved changes" })).toBeVisible();

        const input = canvasNode(page, "Input").first();
        const tool = canvasNode(page, "Tool").first();
        const output = canvasNode(page, "Output").first();
        await connect(page, input, tool);
        await connect(page, tool, output);
        await expect(page.locator(".react-flow__edge")).toHaveCount(2);

        await tool.click();
        const inspector = page.getByRole("complementary", { name: "Tool" });
        await inspector.getByRole("combobox", { name: "Tool" }).selectOption({ label: "Word count" });
        await expect(inspector.getByText(/This tool is simulated/)).toBeVisible();

        await save(page);

        await page.reload();
        await expect(page.getByRole("heading", { level: 1, name: workflow.name })).toBeVisible();
        await expect(page.locator(".react-flow__node")).toHaveCount(3);
        await expect(page.locator(".react-flow__edge")).toHaveCount(2);

        await canvasNode(page, "Tool").first().click();
        await expect(
            page
                .getByRole("complementary", { name: "Tool" })
                .getByRole("combobox", { name: "Tool" })
                .locator("option:checked"),
        ).toHaveText("Word count");
    });

    test("refuses a connection that would break the graph's rules", async ({ page, workflow }) => {
        void workflow;
        await addNode(page, "Tool");
        // Dragging a node's output onto its own input would be a self-connection.
        const tool = canvasNode(page, "Tool").first();
        await connect(page, tool, tool);
        await expect(page.getByText("A node can't connect to itself.")).toBeVisible();
        await expect(page.locator(".react-flow__edge")).toHaveCount(0);
    });

    test("deletes a workflow after confirmation", async ({ page }) => {
        const name = `[e2e] delete ${Date.now().toString(36)}`;
        await createWorkflow(page, name);
        await page.goto("/workflows");

        await page.getByRole("button", { name: `Delete ${name}`, exact: true }).click();
        const dialog = page.getByRole("alertdialog");
        await expect(dialog).toContainText(name);
        await dialog.getByRole("button", { name: "Delete workflow" }).click();

        await expect(page.getByRole("link", { name: `Open ${name}`, exact: true })).toHaveCount(0);
        await deleteWorkflow(page, name); // no-op unless the delete above failed
    });
});
