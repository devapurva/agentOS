import { test as base, expect, type Locator, type Page } from "@playwright/test";

/** Every workflow these tests create starts with this, so it is never mistaken for real data. */
export const E2E_PREFIX = "[e2e]";

export type FlowIds = { input: string; tool: string; output: string };

export type TestWorkflow = {
    id: string;
    name: string;
};

const uniqueName = (title: string) =>
    `${E2E_PREFIX} ${title} ${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

export async function createWorkflow(page: Page, name: string): Promise<TestWorkflow> {
    await page.goto("/workflows");
    await page.getByRole("button", { name: "Create Workflow" }).click();
    const dialog = page.getByRole("dialog", { name: "Create workflow" });
    await dialog.getByLabel("Name").fill(name);
    await dialog.getByRole("button", { name: "Create workflow" }).click();
    await expect(page).toHaveURL(/\/workflows\/[0-9a-f-]{36}$/);
    const id = new URL(page.url()).pathname.split("/").pop() as string;
    await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
    return { id, name };
}

/** Deletes one workflow, by exact name, through the app's own delete dialog. */
export async function deleteWorkflow(page: Page, name: string) {
    if (!name.startsWith(`${E2E_PREFIX} `)) {
        throw new Error("Refusing to delete a workflow that is not a test workflow.");
    }
    // A builder with unsaved edits asks before leaving; accept it here.
    page.on("dialog", (dialog) => void dialog.accept().catch(() => {}));
    await page.goto("/workflows");
    const remove = page.getByRole("button", { name: `Delete ${name}`, exact: true });
    if ((await remove.count()) === 0) return;
    await remove.click();
    await page
        .getByRole("alertdialog")
        .getByRole("button", { name: "Delete workflow" })
        .click();
    await expect(remove).toHaveCount(0);
}

export const test = base.extend<{ workflow: TestWorkflow }>({
    workflow: async ({ page }, provide, testInfo) => {
        const workflow = await createWorkflow(page, uniqueName(testInfo.title.slice(0, 24)));
        try {
            await provide(workflow);
        } finally {
            await deleteWorkflow(page, workflow.name);
        }
    },
});

export { expect };

// ---- builder helpers ------------------------------------------------------

export const canvasNode = (page: Page, label: string): Locator =>
    page.locator(".react-flow__node").filter({ hasText: label });

export async function addNode(page: Page, type: "Input" | "Tool" | "Output") {
    const before = await page.locator(".react-flow__node").count();
    await page
        .getByRole("region", { name: "Add nodes" })
        .getByRole("button", { name: new RegExp(`^${type}`) })
        .click();
    await expect(page.locator(".react-flow__node")).toHaveCount(before + 1);
}

export async function nodeId(node: Locator) {
    const id = await node.getAttribute("data-id");
    if (!id) throw new Error("A canvas node had no id.");
    return id;
}

/**
 * Drags from one node's output handle to another's input handle. Fails at once,
 * saying which handle is missing, instead of waiting out the test timeout.
 */
export async function connect(page: Page, from: Locator, to: Locator) {
    const sourceHandle = from.locator(".react-flow__handle.source").first();
    const targetHandle = to.locator(".react-flow__handle.target").first();
    if ((await sourceHandle.count()) === 0) {
        throw new Error(`The node has no output (source) handle to drag from: ${from}`);
    }
    if ((await targetHandle.count()) === 0) {
        throw new Error(`The node has no input (target) handle to drop on: ${to}`);
    }
    const source = await sourceHandle.boundingBox();
    const target = await targetHandle.boundingBox();
    if (!source || !target) throw new Error("A connection handle is not visible.");
    await page.mouse.move(source.x + source.width / 2, source.y + source.height / 2);
    await page.mouse.down();
    await page.mouse.move(
        target.x + target.width / 2,
        target.y + target.height / 2,
        { steps: 12 },
    );
    await page.mouse.up();
}

export async function save(page: Page) {
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
}

/** Builds Input → Tool (Uppercase) → Output and saves it. Returns the node ids. */
export async function buildSavedFlow(page: Page): Promise<FlowIds> {
    await addNode(page, "Input");
    await addNode(page, "Tool");
    await addNode(page, "Output");

    const input = canvasNode(page, "Input").first();
    const tool = canvasNode(page, "Tool").first();
    const output = canvasNode(page, "Output").first();

    await connect(page, input, tool);
    await expect(page.locator(".react-flow__edge")).toHaveCount(1);
    await connect(page, tool, output);
    await expect(page.locator(".react-flow__edge")).toHaveCount(2);

    await tool.click();
    await page
        .getByRole("complementary", { name: "Tool" })
        .getByRole("combobox", { name: "Tool" })
        .selectOption({ label: "Uppercase" });

    await save(page);
    return {
        input: await nodeId(input),
        tool: await nodeId(tool),
        output: await nodeId(output),
    };
}
