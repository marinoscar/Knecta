// Draws the screens of this folder as PNG files, with a small stand-in for the
// canvas runtime (sc-if, sc-for and {{ }}). Real, headful browser:
//   xvfb-run -a node docs/ux/mocks/from-connection-to-answer/source/capture.mjs [out dir]
import { createRequire } from 'node:module';
import { readFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
const { chromium } = createRequire(import.meta.url)('playwright');
const here = dirname(fileURLToPath(import.meta.url));
const src = process.env.SCREENS ?? here;
const out = resolve(process.argv[2] ?? join(here, '..'));
mkdirSync(out, { recursive: true });
const SCREENS = [
  ['01-new-ontology-from-file', 'NewOntology'], ['02-check-the-file', 'CheckFile'], ['03-what-is-next', 'NoModelYet'],
  ['04-choose-semantic-model', 'ChooseModel'], ['05-choose-a-table', 'Main'], ['05-phone-choose-a-table', 'Phone'],
  ['05b-table-from-a-query', 'Main', 'active_suppliers'], ['05c-table-from-a-query-chosen', 'Main', 'active_suppliers', 'Use this table'],
  ['06-no-table-fits', 'NothingFits'], ['07-add-the-table', 'AddTable'], ['08-rebuild-and-match', 'BackToMatch'],
  ['08b-rebuilt-table-found', 'BackToMatch', 'Rebuild ontology'],
  ['09-how-it-fits-together', 'HowItFits'], ['10-flow-on-semantic-model', 'FlowOnModel'], ['11-concept-and-its-data', 'ConceptPath'], ['12-ask-a-question', 'Ask'],
  ['13-export', 'Export'], ['14-workbook-start-here', 'Workbook'], ['15-import-file-of-another-model', 'ImportOther'], ['16-import-package', 'ImportPackage'], ['17-import-semantic-model', 'ModelImport'],
  ['18-package-export-running', 'ExportRunning'], ['19-package-ready', 'ExportReady'], ['20-check-a-file-running', 'CheckRunning'], ['21-package-check-running', 'PackageCheck'],
  ['22-package-import-running', 'PackageImporting'], ['22-phone-package-import-running', 'PackagePhone'], ['23-package-import-stopped', 'PackageStopped'], ['24-package-import-done', 'PackageDone'], ['25-work-in-progress', 'WorkInProgress'],
];
function runtime() {
  const tpl = document.querySelector('x-dc');
  const code = document.querySelector('[data-dc-script]').textContent;
  tpl.querySelectorAll('helmet style').forEach((s) => document.head.append(s.cloneNode(true)));
  tpl.querySelector('helmet')?.remove();
  class DCLogic { constructor(p) { this.props = p; } setState(v) { this.state = { ...this.state, ...v }; draw(); } }
  const logic = new (new Function('DCLogic', code + ';return Component')(DCLogic))({});
  const get = (path, scope) => path.trim().split('.').reduce((o, k) => (o == null ? undefined : o[k]), scope);
  const HOLE = /\{\{(.*?)\}\}/g;
  const copy = (node, scope, to) => {
    if (node.nodeType === 3) return void to.append(node.data.replace(HOLE, (_, p) => get(p, scope) ?? ''));
    if (node.nodeType !== 1) return;
    const all = (t, s) => node.childNodes.forEach((c) => copy(c, s, t));
    const one = (a) => get(node.getAttribute(a).replace(/[{}]/g, ''), scope);
    if (node.localName === 'sc-if') return void (one('value') && all(to, scope));
    if (node.localName === 'sc-for') return void (one('list') ?? []).forEach((x) => all(to, { ...scope, [node.getAttribute('as')]: x }));
    const el = node.cloneNode(false);
    for (const { name, value } of [...node.attributes]) {
      const whole = value.match(/^\{\{([^}]*)\}\}$/);
      if (name.startsWith('on')) { el.removeAttribute(name); const f = whole && get(whole[1], scope); if (f) el.addEventListener(name.slice(2) === 'change' ? 'input' : name.slice(2), f); }
      else if (value.includes('{{')) el.setAttribute(name, value.replace(HOLE, (_, p) => get(p, scope) ?? ''));
    }
    all(el, scope); to.append(el);
  };
  const root = document.createElement('div'); document.body.append(root); tpl.style.display = 'none';
  function draw() { root.replaceChildren(); const v = logic.renderVals(); tpl.childNodes.forEach((c) => copy(c, v, root)); }
  draw();
}
const font = readFileSync(createRequire(import.meta.url).resolve('@fontsource/space-grotesk/files/space-grotesk-latin-700-normal.woff2')).toString('base64');
const browser = await chromium.launch({ headless: false });
for (const [name, file, ...clicks] of SCREENS) {
  const phone = file.endsWith('Phone');
  const page = await browser.newPage({ viewport: { width: phone ? 390 : 1440, height: file === 'PackagePhone' ? 960 : phone ? 844 : 1000 }, deviceScaleFactor: 2 });
  page.on('pageerror', (e) => { console.error(name, e.message); process.exitCode = 1; });
  await page.route('**/*', (r) => r.abort());
  await page.setContent(readFileSync(join(src, `${file}.dc.html`), 'utf8').replace(/<script src=[^>]*><\/script>|<link[^>]*>/g, ''));
  await page.addStyleTag({ content: `@font-face{font-family:'Space Grotesk';font-weight:700;src:url(data:font/woff2;base64,${font})}` });
  await page.evaluate(runtime);
  await page.evaluate(() => document.fonts.ready);
  for (const click of clicks) await page.getByRole('button', { name: click }).click();
  const wide = await page.evaluate(() => [document.documentElement.scrollWidth - innerWidth, document.documentElement.scrollHeight - innerHeight]);
  if (wide[0] > 0 || wide[1] > 0) console.log(name, 'overflow', wide);
  await page.screenshot({ path: join(out, `${name}-dark.png`) });
  await page.close();
}
await browser.close();
