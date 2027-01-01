import { loadEnvConfig } from "@next/env";
import { defineConfig, devices } from "@playwright/test";

// Playwright does not read .env files. Load them the way Next.js does, before
// anything below (or any test file) reads process.env. Variables that are
// already set, such as CI secrets, are never overwritten. Playwright sets
// NODE_ENV=test, and Next.js skips .env.local in that mode, so load as it does
// for development (or production on CI) and restore NODE_ENV afterwards.
const env = process.env as Record<string, string | undefined>;
const nodeEnv = env.NODE_ENV;
delete env.NODE_ENV;
loadEnvConfig(process.cwd(), !env.CI);
if (nodeEnv !== undefined) env.NODE_ENV = nodeEnv;

const PORT = Number(process.env.E2E_PORT ?? 3100);
/** Set E2E_BASE_URL to test an app that is already running (no server is started). */
const externalBaseURL = process.env.E2E_BASE_URL?.trim();
const baseURL = externalBaseURL || `http://localhost:${PORT}`;
const isCI = Boolean(process.env.CI);

export const AUTH_FILE = "e2e/.auth/user.json";

export default defineConfig({
    testDir: "./e2e",
    outputDir: "./e2e/.output/results",
    fullyParallel: true,
    forbidOnly: isCI,
    retries: isCI ? 2 : 0,
    workers: isCI ? 2 : undefined,
    timeout: 45_000,
    expect: { timeout: 10_000 },
    reporter: isCI
        ? [["github"], ["html", { open: "never", outputFolder: "e2e/.output/report" }]]
        : [["list"], ["html", { open: "never", outputFolder: "e2e/.output/report" }]],
    use: {
        baseURL,
        trace: "retain-on-failure",
        screenshot: "only-on-failure",
        video: "off",
        viewport: { width: 1440, height: 900 },
    },
    projects: [
        // Signs in through the real login form once and keeps the session.
        { name: "setup", testMatch: /auth\.setup\.ts/ },
        // Needs no account: nobody is signed in.
        {
            name: "anonymous",
            testMatch: /protected-routes\.spec\.ts/,
            use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } },
        },
        {
            name: "chromium",
            testIgnore: [/auth\.setup\.ts/, /protected-routes\.spec\.ts/, /session\.spec\.ts/],
            dependencies: ["setup"],
            use: {
                ...devices["Desktop Chrome"],
                viewport: { width: 1440, height: 900 },
                storageState: AUTH_FILE,
            },
        },
        // Logging out ends every session of the account, including the one the
        // project above shares, so these run only after it has finished.
        {
            name: "session",
            testMatch: /session\.spec\.ts/,
            dependencies: ["chromium"],
            use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } },
        },
    ],
    webServer: externalBaseURL
        ? undefined
        : {
              command: isCI
                  ? `npm run build && npx next start -p ${PORT}`
                  : `npx next dev -p ${PORT}`,
              url: `http://localhost:${PORT}/login`,
              // Always a fresh server, so the settings below are guaranteed to apply.
              reuseExistingServer: false,
              timeout: 240_000,
              stdout: "ignore",
              stderr: "pipe",
              env: {
                  // Execution stays off and no model is ever called: runs in
                  // the tests are answered by mocked API responses.
                  WORKFLOW_EXECUTION_ENABLED: "false",
                  AI_PROVIDER: "mock",
                  GEMINI_API_KEY: "",
              },
          },
});
