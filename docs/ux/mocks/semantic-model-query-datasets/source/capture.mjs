// Renders the .frame of each NN-*.html next to this file to ../<name>.png at 2x.
// Headful Chromium, never headless (AGENTS.md): run as `xvfb-run -a node capture.mjs` on a machine without a desktop.
// Playwright resolves from NODE_PATH when it is not installed next to this file.
// Pass file names (without .html) to render only those.
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { readdirSync } from 'node:fs';
import path from 'node:path';

const { chromium } = createRequire(import.meta.url)('playwright');
const here = path.dirname(fileURLToPath(import.meta.url));
const only = process.argv.slice(2);
const names = readdirSync(here)
  .filter((f) => /^\d\d-.*\.html$/.test(f))
  .map((f) => f.replace(/\.html$/, ''))
  .filter((n) => only.length === 0 || only.includes(n))
  .sort();
const browser = await chromium.launch({ headless: false });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 2 });
for (const name of names) {
  await page.goto(`file://${path.join(here, `${name}.html`)}`);
  await page.evaluate(() => document.fonts.ready);
  await page.locator('.frame').first().screenshot({ path: path.join(here, '..', `${name}.png`) });
  console.log(name);
}
await browser.close();
