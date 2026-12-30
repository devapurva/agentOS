import { expect, test } from "@playwright/test";

const protectedPaths = ["/dashboard", "/workflows", "/agents", "/executions"];

test.describe("protected routes", () => {
    for (const path of protectedPaths) {
        test(`${path} sends a signed-out visitor to the login page`, async ({ page }) => {
            await page.goto(path);
            await expect(page).toHaveURL(/\/login$/);
            await expect(
                page.getByRole("heading", { name: "Welcome back" }),
            ).toBeVisible();
        });
    }

    test("a workflow builder URL is not readable when signed out", async ({ page }) => {
        await page.goto("/workflows/e1111111-1111-4111-8111-111111111111");
        await expect(page).toHaveURL(/\/login$/);
    });

    test("the run API refuses a signed-out request", async ({ request }) => {
        const response = await request.get(
            "/api/workflows/e1111111-1111-4111-8111-111111111111/runs",
        );
        expect(response.status()).toBe(401);
        expect((await response.json()).error.code).toBe("UNAUTHENTICATED");
    });
});
