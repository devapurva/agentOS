import { expect, type Locator, type Page } from "@playwright/test";

export type RunPanel = {
    panel: Locator;
    runButton: Locator;
    input: Locator;
    open: () => Promise<void>;
    start: (input: string) => Promise<void>;
};

export function runPanel(page: Page): RunPanel {
    const panel = page.getByRole("region", { name: "Run and debugger" });
    return {
        panel,
        runButton: panel.getByTestId("run-start"),
        input: panel.getByLabel("Run input"),
        open: async () => {
            if (await panel.getByLabel("Run input").isVisible()) return;
            await panel.getByRole("button", { name: "Run", expanded: false }).click();
            await expect(panel.getByLabel("Run input")).toBeVisible();
        },
        start: async (text: string) => {
            await panel.getByLabel("Run input").fill(text);
            await panel.getByTestId("run-start").click();
        },
    };
}
