import { defineConfig, devices } from '@playwright/test';

/**
 * Password sign-in lifecycle (AUTH.11, epic #381).
 *
 * Not run directly: `node scripts/e2e-password.mjs` builds and starts a
 * throwaway stack (database, API, web app) and sets BASE_URL and the
 * E2E_* variables this config and the spec read.
 *
 * The browser is real and headful (AGENTS.md, "Never a headless browser"): on a
 * machine without a desktop the script runs under `xvfb-run -a`.
 */
export default defineConfig({
  testDir: './specs',
  testMatch: 'password-sign-in.spec.ts',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 240_000,
  reporter: [['list']],
  outputDir: process.env.E2E_OUTPUT_DIR || './test-results-password',
  use: {
    baseURL: process.env.BASE_URL,
    headless: false,
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
    viewport: { width: 1280, height: 900 },
    launchOptions: {
      // A container that runs as root cannot use Chromium's sandbox.
      args: process.env.E2E_NO_SANDBOX === '1' ? ['--no-sandbox'] : [],
    },
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'], headless: false } }],
});
