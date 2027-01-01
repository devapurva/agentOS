import { expect, type Page } from "@playwright/test";
import { requireCredentials } from "./env";

/** Signs in through the real login form. */
export async function signIn(page: Page) {
    const { email, password } = requireCredentials();
    await page.goto("/login");
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password", { exact: true }).fill(password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL(/\/dashboard/);
}
