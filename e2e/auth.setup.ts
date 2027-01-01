import { test as setup } from "@playwright/test";
import { AUTH_FILE } from "../playwright.config";
import { signIn } from "./support/login";

setup("sign in as the test user", async ({ page }) => {
    await signIn(page);
    await page.context().storageState({ path: AUTH_FILE });
});
