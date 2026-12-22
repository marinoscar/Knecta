// Renders each .frame of mocks.html to ../<id>.png at 2x.
// Headful Chromium, never headless (AGENTS.md): run as `xvfb-run -a node capture.mjs` on a machine without a desktop.
// Playwright resolves from NODE_PATH when it is not installed next to this file.
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const { chromium } = createRequire(import.meta.url)('playwright');
const here = path.dirname(fileURLToPath(import.meta.url));
const browser = await chromium.launch({ headless: false });
const page = await browser.newPage({ viewport: { width: 1480, height: 1000 }, deviceScaleFactor: 2 });
await page.goto(`file://${path.join(here, 'mocks.html')}`);
await page.evaluate(() => document.fonts.ready);
for (const frame of await page.locator('.frame').all()) {
  const id = await frame.getAttribute('id');
  await frame.screenshot({ path: path.join(here, '..', `${id}.png`) });
  console.log(id);
}
await browser.close();
