// Renders every screen of wizard.html to ../<id>.png at 2x (FRAMES in wizard.html lists them).
// Headful Chromium, never headless (AGENTS.md): run as `xvfb-run -a node capture.mjs` on a machine without a desktop.
// Playwright resolves from NODE_PATH when it is not installed next to this file.
// Pass screen ids (the PNG names without .png) to render only those.
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const { chromium } = createRequire(import.meta.url)('playwright');
const here = path.dirname(fileURLToPath(import.meta.url));
const only = process.argv.slice(2);
const file = `file://${path.join(here, 'wizard.html')}`;
const browser = await chromium.launch({ headless: false });
const page = await browser.newPage({ viewport: { width: 1000, height: 1300 }, deviceScaleFactor: 2 });
await page.goto(`${file}?bare`);
const ids = (await page.evaluate(() => FRAMES.map((f) => f.id))).filter((id) => only.length === 0 || only.includes(id));
for (const id of ids) {
  await page.goto(`${file}?bare&screen=${id}`);
  await page.evaluate(() => document.fonts.ready);
  await page.locator('.frame > div').first().screenshot({ path: path.join(here, '..', `${id}.png`) });
  console.log(id);
}
await browser.close();
