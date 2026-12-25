#!/usr/bin/env node
// Screenshots of the Knecta CLI for docs/UX-DESIGN-SYSTEM.md.
//
// Runs the CLI's own demo (tools/app/scripts/demo-output.mjs) and `app --help`
// with 24-bit colour, turns the ANSI output into HTML on a terminal-dark
// background, and photographs it in a real (headful) Chromium window. On a
// machine without a desktop, run it under a virtual display:
//
//   npm -w tools/app run build
//   xvfb-run -a node scripts/ux-screens/cli.mjs
//   xvfb-run -a node scripts/ux-screens/cli.mjs cli-menu cli-menu-narrow   # only these
//
// Output: docs/ux/screenshots/cli-*.png
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const cliDir = join(root, 'tools/app');
// As in web.mjs: UX_SCREENS_OUT writes elsewhere.
const outDir = process.env.UX_SCREENS_OUT ?? join(root, 'docs/ux/screenshots');
mkdirSync(outDir, { recursive: true });

// A dark terminal palette for the named colours the CLI uses for status.
const NAMED = { 30: '#1e2433', 31: '#f87171', 32: '#4ade80', 33: '#fbbf24', 34: '#60a5fa', 35: '#c084fc', 36: '#22d3ee', 37: '#e8edf5', 90: '#7d8799', 91: '#fca5a5', 92: '#86efac', 93: '#fde68a', 94: '#93c5fd', 95: '#d8b4fe', 96: '#67e8f9', 97: '#ffffff' };
const xterm256 = (n) => {
  if (n < 16) return NAMED[n < 8 ? 30 + n : 82 + n] ?? '#e8edf5';
  if (n >= 232) { const v = 8 + (n - 232) * 10; return `rgb(${v},${v},${v})`; }
  const i = n - 16; const s = [0, 95, 135, 175, 215, 255];
  return `rgb(${s[Math.floor(i / 36)]},${s[Math.floor(i / 6) % 6]},${s[i % 6]})`;
};
const esc = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
// Browsers draw Braille from a fallback font of another width; pin each cell to one column, as a terminal does.
const cells = (t) => esc(t).replace(/[\u2800-\u28ff]/g, (ch) => `<span style="display:inline-block;width:1ch;overflow:hidden;vertical-align:top">${ch}</span>`);

/** ANSI SGR → HTML spans (foreground, bold, dim). Enough for chalk's output. */
function ansiToHtml(text) {
  let fg = null; let bold = false; let dim = false; let html = '';
  const parts = text.split(/\u001b\[([0-9;]*)m/);
  for (let i = 0; i < parts.length; i++) {
    if (i % 2 === 1) {
      const codes = parts[i] === '' ? [0] : parts[i].split(';').map(Number);
      for (let j = 0; j < codes.length; j++) {
        const c = codes[j];
        if (c === 0) { fg = null; bold = false; dim = false; }
        else if (c === 1) bold = true;
        else if (c === 2) dim = true;
        else if (c === 22) { bold = false; dim = false; }
        else if (c === 39) fg = null;
        else if (c === 38 && codes[j + 1] === 2) { fg = `rgb(${codes[j + 2]},${codes[j + 3]},${codes[j + 4]})`; j += 4; }
        else if (c === 38 && codes[j + 1] === 5) { fg = xterm256(codes[j + 2]); j += 2; }
        else if (NAMED[c]) fg = NAMED[c];
      }
    } else if (parts[i]) {
      const style = [fg ? `color:${fg}` : '', bold ? 'font-weight:700' : '', dim ? 'opacity:.62' : ''].filter(Boolean).join(';');
      html += style ? `<span style="${style}">${cells(parts[i])}</span>` : cells(parts[i]);
    }
  }
  return html;
}

function run(args, columns) {
  return execFileSync('node', args, {
    cwd: cliDir,
    env: { ...process.env, FORCE_COLOR: '3', COLORTERM: 'truecolor', COLUMNS: String(columns), NO_COLOR: '' },
    encoding: 'utf8',
  });
}

/** Cut the demo's output into its blocks (they are separated by blank lines). */
function slice(text, from, to) {
  const lines = text.split('\n');
  const strip = (l) => l.replace(/\u001b\[[0-9;]*m/g, '');
  const start = lines.findIndex((l) => strip(l).includes(from));
  const end = to ? lines.findIndex((l, i) => i > start && strip(l).includes(to)) : lines.length;
  return lines.slice(Math.max(0, start), end === -1 ? lines.length : end).join('\n').replace(/\n+$/, '');
}

const demo = run(['scripts/demo-output.mjs'], 80);
const narrow = run(['scripts/demo-output.mjs'], 40);
const help = run(['bin/app.js', '--help'], 80);
// The Data Agent diagnostics screens (list and export), from the demo's sample data.
const diagnostics = run(['scripts/demo-output.mjs', '--screen', 'diagnostics'], 160);
// The Ontology Doctor screens (run --wait, status and history), from the demo's faked API answers.
const doctor = run(['scripts/demo-output.mjs', '--screen', 'doctor'], 160);

// The connection box as `app prisma migrate status` prints it, from the demo's sample values.
const prisma = run(['scripts/demo-output.mjs', '--screen', 'prisma'], 100);

const shots = [
  { name: 'cli-help', title: 'app --help', text: help.split('\n').slice(0, 26).join('\n') },
  { name: 'cli-menu', title: 'app', text: slice(demo, '╭', 'Current user').replace(/\n+$/, '') },
  { name: 'cli-output', title: 'app users list · app status', text: slice(demo, 'Current user', 'Database Connection').split('\n').slice(0, -1).join('\n') },
  // Every `app prisma <command>` prints the box on its way to Prisma; no command prints it alone.
  { name: 'cli-connection-box', title: 'app prisma migrate status', text: prisma.replace(/^\n+|\n+$/g, '') },
  { name: 'cli-diagnostics-list', title: 'app data-agent diagnostics list --ontology <id>', text: slice(diagnostics, 'Diagnostics', 'Export').replace(/\n+$/, '') },
  { name: 'cli-diagnostics-export', title: 'app data-agent diagnostics export --ontology <id>', text: slice(diagnostics, 'Wrote') },
  { name: 'cli-doctor-run', title: 'app doctor run --ontology <id> --wait', text: slice(doctor, 'Check-up ·', 'Ontology Doctor') },
  { name: 'cli-doctor-status', title: 'app doctor status --ontology <id>', text: slice(doctor, 'Ontology Doctor', 'Check-ups') },
  { name: 'cli-doctor-history', title: 'app doctor history --ontology <id>', text: slice(doctor, 'Check-ups') },
  { name: 'cli-menu-narrow', title: 'app (40 columns)', text: slice(narrow, 'Knecta v', 'Current user'), width: 420 },
];

const browser = await chromium.launch({ headless: false });
const page = await browser.newPage({ viewport: { width: 900, height: 600 }, deviceScaleFactor: 2 });
// Shot names as arguments take only those, as in web.mjs.
const only = process.argv.slice(2);
for (const shot of shots.filter((s) => only.length === 0 || only.includes(s.name))) {
  await page.setContent(`<!doctype html><html><body style="margin:0;background:#0b1220;padding:24px;display:inline-block">
    <div id="t" style="background:#0d1117;border:1px solid #253047;border-radius:10px;overflow:hidden;box-shadow:0 8px 24px rgba(0,0,0,.4);${shot.width ? `width:${shot.width}px` : 'width:max-content;min-width:640px'}">
      <div style="display:flex;align-items:center;gap:8px;padding:10px 14px;background:#141d2e;border-bottom:1px solid #253047;font:12px Inter,system-ui,sans-serif;color:#a0aabb">
        <span style="width:11px;height:11px;border-radius:50%;background:#f87171"></span><span style="width:11px;height:11px;border-radius:50%;background:#fbbf24"></span><span style="width:11px;height:11px;border-radius:50%;background:#4ade80"></span>
        <span style="margin-left:8px">${esc(shot.title)}</span>
      </div>
      <pre style="margin:0;padding:16px 18px;color:#e8edf5;font:13px/1.45 'DejaVu Sans Mono',Menlo,Consolas,monospace;white-space:pre">${ansiToHtml(shot.text)}</pre>
    </div></body></html>`);
  await page.locator('#t').screenshot({ path: join(outDir, `${shot.name}.png`) });
  console.log(`wrote ${join(outDir, `${shot.name}.png`)}`);
}
await browser.close();
