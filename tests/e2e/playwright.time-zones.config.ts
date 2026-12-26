import { defineConfig, devices } from '@playwright/test';

/**
 * Time zones end to end (TZ.12 #1162, epic #1145).
 *
 * Not run directly: `node scripts/e2e/time-zones.mjs` builds and starts a
 * throwaway stack (database, API, web app), stores the invented answers and
 * sets BASE_URL and the E2E_* variables this config and the spec read.
 *
 * The browser is in America/Bogota. It is real and headful (AGENTS.md, "Never a
 * headless browser"): on a machine without a desktop the script runs under
 * `xvfb-run -a`.
 */
export default defineConfig({
  testDir: './specs',
  testMatch: 'time-zones.spec.ts',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 180_000,
  expect: { timeout: 20_000 },
  reporter: [['list']],
  outputDir: process.env.E2E_OUTPUT_DIR || './test-results-time-zones',
  use: {
    baseURL: process.env.BASE_URL,
    headless: false,
    timezoneId: 'America/Bogota',
    locale: 'en-US',
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
    viewport: { width: 1280, height: 900 },
    launchOptions: {
      // A container that runs as root cannot use Chromium's sandbox.
      args: process.env.E2E_NO_SANDBOX === '1' ? ['--no-sandbox'] : [],
      executablePath: process.env.E2E_CHROMIUM_PATH || undefined,
    },
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'], headless: false } }],
});
