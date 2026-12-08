import { defineConfig } from "@playwright/test";

// The screenshot tests (tests/visual). Run in CI inside the Playwright image pinned to the @playwright/test version; baselines are
// written there by the update-visual-baselines workflow, never on a laptop.
export default defineConfig({
  testDir: "tests/visual",
  testMatch: "*.visual.spec.js",
  snapshotPathTemplate: "{testDir}/__screenshots__/{testFileName}/{arg}{ext}",
  timeout: 120_000,
  workers: 1,
  expect: { timeout: process.env.CI ? 15_000 : 5_000, toHaveScreenshot: { maxDiffPixelRatio: 0.01, animations: "disabled" } },
  use: {
    baseURL: "http://127.0.0.1:5189",
    browserName: "chromium",
    channel: process.env.PLAYWRIGHT_CHANNEL || undefined,
    launchOptions: { executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH || undefined },
    deviceScaleFactor: 1,
    trace: "retain-on-failure",
  },
  webServer: {
    command: "npm run build && npm run preview -- --host 127.0.0.1 --port 5189 --strictPort",
    url: "http://127.0.0.1:5189",
    reuseExistingServer: false,
    timeout: process.env.CI ? 180_000 : 60_000,
    env: { VITE_API_BASE_URL: "http://127.0.0.1:5189/test-api" },
  },
});
