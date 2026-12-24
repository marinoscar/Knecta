// Renders the .dc.html mocks without the canvas editor: holes, sc-if, sc-for and dc-import.
// Usage: xvfb-run -a node capture.mjs <source folder> <output folder> <node_modules/@fontsource>
import { createRequire } from 'node:module'; import { readFileSync, mkdirSync } from 'node:fs'; import { createServer } from 'node:http';
const { chromium } = createRequire(import.meta.url)('playwright');
const [src, out, fonts] = process.argv.slice(2); mkdirSync(out, { recursive: true });
const shots = [['Main','01-ontologies-list',1440,900],['Confirm','02-confirm',1440,900],['Progress','03-progress',1440,900],['ListDeleting','04-list-while-deleting',1440,900],['Failed','05-stopped',1440,917],['Done','06-done',1440,900],['PhoneConfirm','07-phone-confirm',390,1020],['PhoneProgress','08-phone-progress',390,844]];
const files = Object.fromEntries(shots.map(([f]) => [f, readFileSync(`${src}/${f}.dc.html`, 'utf8')]));
const face = (fam, file, w) => `@font-face{font-family:"${fam}";font-weight:${w};src:url(data:font/woff2;base64,${readFileSync(`${fonts}/${file}`).toString('base64')})}`;
const css = [400,500,600].map((w) => face('Inter', `inter/files/inter-latin-${w}-normal.woff2`, w)).join('') + face('Space Grotesk', 'space-grotesk/files/space-grotesk-latin-700-normal.woff2', 700);
const server = createServer((_, r) => r.end('<!doctype html><body></body>')).listen(0);
const url = `http://localhost:${server.address().port}`;
const b = await chromium.launch({ headless: false });
try {
await Promise.all(shots.map(async ([f, name, width, height]) => {
  const p = await b.newPage({ viewport: { width, height }, deviceScaleFactor: 2 });
  p.on('pageerror', (e) => console.log(name, 'ERROR', e.message));
  await p.goto(url);
  const left = await p.evaluate(async ({ files, f, css }) => {
    const st = document.createElement('style'); st.textContent = css + 'body{margin:0}'; document.head.append(st);
    const load = (n) => { const d = new DOMParser().parseFromString(files[n], 'text/html'); return { html: files[n].match(/<\/helmet>([\s\S]*)<\/x-dc>/)[1], js: d.querySelector('[data-dc-script]').textContent }; };
    class DCLogic { constructor(p) { this.props = p; } }
    const get = (o, k) => k.split('.').reduce((a, x) => a?.[x], o);
    const fill = (s, v) => s.replace(/\{\{\s*([\w.$]+)\s*\}\}/g, (_, k) => get(v, k) ?? '');
    const mount = (n, props) => { const { html, js } = load(n); const C = new Function('DCLogic', js + ';return Component')(DCLogic); return walk(tpl(html), new C(props).renderVals()); };
    // Custom tags inside <table> are moved out by the HTML parser: hide them as <template> elements, which are allowed there.
    const tpl = (h) => { const t = document.createElement('template'); t.innerHTML = h.replace(/<sc-(for|if)\b/g, '<template data-k="$1"').replace(/<\/sc-(for|if)>/g, '</template>'); return t.content; };
    const walk = (node, v) => { const frag = document.createDocumentFragment();
      for (const c of node.childNodes) {
        if (c.nodeType === 3) { frag.append(fill(c.data, v)); continue; }
        if (c.nodeType !== 1) continue;
        const hole = (a) => get(v, c.getAttribute(a).replace(/[{}\s]/g, ''));
        if (c.dataset?.k === 'if') { if (hole('value')) frag.append(walk(c.content, v)); continue; }
        if (c.dataset?.k === 'for') { hole('list').forEach((it) => frag.append(walk(c.content, { ...v, [c.getAttribute('as')]: it }))); continue; }
        if (c.localName === 'dc-import') { frag.append(mount(c.getAttribute('name'), { start: c.getAttribute('start') })); continue; }
        const e = c.cloneNode(false);
        for (const a of [...e.attributes]) { if (/^on/i.test(a.name)) e.removeAttribute(a.name); else if (a.name === 'disabled') { if (!hole('disabled')) e.removeAttribute('disabled'); } else e.setAttribute(a.name, fill(a.value, v)); }
        e.append(walk(c, v)); frag.append(e); }
      return frag; };
    document.body.append(mount(f, {})); await document.fonts.ready;
    return document.body.innerText.includes('{{') || document.documentElement.scrollHeight;
  }, { files, f, css });
  await p.waitForTimeout(200);
  await p.screenshot({ path: `${out}/${name}-dark.png` });
  console.log(name, 'content height', left, 'of', height);
}));
} finally { await b.close(); server.close(); }
