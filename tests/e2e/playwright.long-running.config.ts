import { defineConfig, devices } from '@playwright/test';

/**
 * Long-running work (#832, epic #812): the network drops and the page is
 * reloaded in the middle of five background processes.
 *
 * Not run directly: `node scripts/e2e/long-running.mjs` builds and starts a
 * throwaway stack (database, API, web app, model and storage stand-ins) and
 * sets BASE_URL and the E2E_* variables this config and the spec read.
 *
 * The browser is real and headful (AGENTS.md, "Never a headless browser"): on a
 * machine without a desktop the script runs under `xvfb-run -a`. No trace: it
 * would hold the session token.
 */
export default defineConfig({
  testDir: './specs',
  // The script's `--suite` runs another spec on the same stack (#1060)
  testMatch: process.env.E2E_SPEC || 'long-running.spec.ts',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 150_000,
  expect: { timeout: 30_000 },
  reporter: [['list']],
  outputDir: process.env.E2E_OUTPUT_DIR || './test-results-long-running',
  use: {
    baseURL: process.env.BASE_URL,
    headless: false,
    screenshot: 'only-on-failure',
    trace: 'off',
    viewport: { width: 1280, height: 900 },
    launchOptions: {
      // A container that runs as root cannot use Chromium's sandbox.
      args: process.env.E2E_NO_SANDBOX === '1' ? ['--no-sandbox'] : [],
      executablePath: process.env.E2E_CHROMIUM_PATH || undefined,
    },
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'], headless: false } }],
});
