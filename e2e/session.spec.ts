import { expect, test } from "@playwright/test";
import { signIn } from "./support/login";

test.describe("sign in and out", () => {
    test("a wrong password is refused without signing in", async ({ page }) => {
        await page.goto("/login");
        await page.getByLabel("Email").fill("nobody@example.invalid");
        await page.getByLabel("Password", { exact: true }).fill("not-a-real-password");
        await page.getByRole("button", { name: "Sign in" }).click();
        await expect(
            page.getByRole("alert").filter({ hasText: "We couldn't sign you in" }),
        ).toContainText(
            "We couldn't sign you in",
        );
        await expect(page).toHaveURL(/\/login/);
    });

    test("signs in, reaches the workspace, and logs out", async ({ page }) => {
        await signIn(page);
        await page.goto("/workflows");
        await expect(
            page.getByRole("heading", { name: "Workflows", level: 1 }),
        ).toBeVisible();

        // The header and the sidebar each offer the account menu.
        await page
            .getByRole("button", { name: "Open account settings" })
            .first()
            .click();
        await page.getByRole("menuitem", { name: "Log out" }).click();
        await expect(page).toHaveURL(/\/login/);

        // The session is gone: a protected page no longer opens.
        await page.goto("/workflows");
        await expect(page).toHaveURL(/\/login$/);
    });
});
