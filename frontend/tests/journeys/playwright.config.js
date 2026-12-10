// Reader journeys against a real local stack: PostgreSQL 16, the FastAPI app under uvicorn and a preview build of the frontend.
// Nothing is mocked, and nothing leaves the machine. Run from frontend/:
//
//   DATABASE_URL=postgresql+psycopg2://postgres:postgres@127.0.0.1:5432/bookvane_journeys tests/journeys/stack.sh   # once: create, migrate, seed
//   DATABASE_URL=... npx playwright test -c tests/journeys/playwright.config.js
//
// JOURNEYS_PYTHON may name the Python that has backend/requirements.txt installed (default: python).
// The files are named *.journey.js so the mocked-API suite (playwright.config.js) never picks them up.
import { randomBytes } from "node:crypto";
import { defineConfig, devices } from "@playwright/test";

const API = "http://127.0.0.1:8010";
const WEB = "http://127.0.0.1:5199";
const python = process.env.JOURNEYS_PYTHON || "python";

if (!/@(127\.0\.0\.1|localhost)[:/]/.test(process.env.DATABASE_URL || "")) {
  throw new Error("Journeys need DATABASE_URL pointing at a local throwaway database (127.0.0.1)");
}

const sizes = { phone: { width: 390, height: 844 }, desktop: { width: 1440, height: 900 } };
const projects = [];
for (const [size, viewport] of Object.entries(sizes)) {
  for (const colorScheme of ["light", "dark"]) {
    projects.push({
      name: `${size}-${colorScheme}`,
      use: { ...devices["Desktop Chrome"], viewport, colorScheme, ...(size === "phone" ? { isMobile: true, hasTouch: true } : {}) },
    });
  }
}

export default defineConfig({
  testDir: ".",
  testMatch: "**/*.journey.js",
  outputDir: "../../test-results/journeys",
  timeout: 180_000,
  expect: { timeout: 10_000 },
  workers: 1,
  fullyParallel: false,
  reporter: [["list"], ["json", { outputFile: "../../test-results/journeys/results.json" }]],
  use: {
    baseURL: WEB,
    browserName: "chromium",
    launchOptions: { executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH || undefined },
    trace: "retain-on-failure",
    acceptDownloads: true,
  },
  projects,
  webServer: [{
    command: `${python} -m uvicorn main:app --host 127.0.0.1 --port 8010`,
    cwd: "../../../backend",
    url: `${API}/livez`,
    reuseExistingServer: !!process.env.JOURNEYS_REUSE,
    timeout: 60_000,
    // Throwaway values, as in the CI backend job. The rate limiter is off: every journey signs up from the same loopback address.
    env: {
      DATABASE_URL: process.env.DATABASE_URL, SECRET_KEY: randomBytes(36).toString("base64url"), IS_DEV: "true",
      CATALOGUE_WORKER_ENABLED: "false", READING_V3_ENABLED: "true", READING_V3_USER_IDS: "", RATELIMIT_ENABLED: "false",
      CORS_ORIGINS: WEB, FRONTEND_BASE_URL: WEB,
    },
  }, {
    command: "npm run build -- --outDir test-results/journeys-web && npm run preview -- --outDir test-results/journeys-web --host 127.0.0.1 --port 5199 --strictPort",
    cwd: "../..",
    url: WEB,
    reuseExistingServer: !!process.env.JOURNEYS_REUSE,
    timeout: 180_000,
    env: { VITE_API_BASE_URL: API, VITE_BOOKSHOP_AFFILIATE_ID: "130585" },
  }],
});
