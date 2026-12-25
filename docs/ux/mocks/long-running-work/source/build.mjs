// Mocks: one progress pattern for every long-running process. Dark theme, invented content.
// Usage: xvfb-run -a node build.mjs <output folder> <node_modules/@fontsource>
import { createRequire } from 'node:module';
import { readFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
const { chromium } = createRequire(import.meta.url)('playwright');
const [out, fonts] = process.argv.slice(2);
mkdirSync(out, { recursive: true });

const C = { bg: '#0b1220', surface: '#141d2e', line: '#253047', ink: '#e8edf5', muted: '#a0aabb', blue: '#6cb4e8', track: '#2f4a63', green: '#4ade80', red: '#f87171', amber: '#fbbf24', idle: '#6b7890', sky: '#7dd3fc', sel: '#1f3049' };
const font = (fam, file, w) => `@font-face{font-family:"${fam}";font-weight:${w};src:url(data:font/woff2;base64,${readFileSync(join(fonts, file)).toString('base64')})}`;
const css = [400, 500, 600].map((w) => font('Inter', `inter/files/inter-latin-${w}-normal.woff2`, w)).join('') + font('Space Grotesk', 'space-grotesk/files/space-grotesk-latin-700-normal.woff2', 700)
  + `body{margin:0;background:${C.bg};color:${C.ink};font-family:Inter,sans-serif;font-size:16px;line-height:1.5}*{box-sizing:border-box}h1,h2,h3,p{margin:0}`;
const SG = `font-family:'Space Grotesk',Inter,sans-serif`;
const P = { ok: 'M5 12.5l4.5 4.5L19 7.5', turn: 'M20 11a8 8 0 0 0-14.5-3.5L4 9M4 4v5h5M4 13a8 8 0 0 0 14.5 3.5L20 15M20 20v-5h-5', bang: 'M12 6v7M12 17.5v.1', skip: 'M6 12h12',
  home: 'M3 11l9-7 9 7M6 9.5V20h12V9.5', chat: 'M4 4h16v13H8l-4 4z', conn: 'M4 5h16v4H4zM4 10.5h16v4H4zM4 16h16v4H4z', model: 'M3 4h6v5H3zM15 4h6v5h-6zM15 15h6v5h-6zM9 6.5h6M12 6.5v11h3', onto: 'M12 9.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5zM12 9.5V5M14 13.5l4 3M10 13.5l-4 3M12 2.5v2M19 17.5v2M5 17.5v2', imp: 'M12 16V5M7.5 9L12 4.5 16.5 9M4 15v5h16v-5',
  wifi: 'M3 9a14 14 0 0 1 18 0M6.5 12.5a9 9 0 0 1 11 0M10 16a4 4 0 0 1 4 0M12 19.5v.1M4 4l16 16', bell: 'M4 12h4l2-6 4 12 2-6h4' };
const svg = (d, ink = C.ink, s = 20, w = 1.8) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="${ink}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"><path d="${d}"/></svg>`;
const logo = `<svg width="24" height="24" viewBox="20 8 80 104"><path d="M34 24V96M34 60L86 28M34 60L86 92" fill="none" stroke="${C.blue}" stroke-width="11" stroke-linecap="round"/><circle cx="34" cy="24" r="11" fill="${C.blue}"/><circle cx="34" cy="96" r="11" fill="${C.blue}"/><circle cx="86" cy="28" r="11" fill="${C.blue}"/><circle cx="86" cy="92" r="11" fill="${C.blue}"/><circle cx="34" cy="60" r="14" fill="#fb923c"/></svg>`;
const bar = (w, h = 6, ink = C.blue, extra = '') => `<div style="height:${h}px;border-radius:${h / 2}px;background:${C.track};overflow:hidden;${extra}"><div style="height:${h}px;border-radius:${h / 2}px;background:${ink};width:${w}%"></div></div>`;
const chip = (text, tone, icon) => `<span style="display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 12px;border-radius:14px;font-size:13px;font-weight:500;color:${C.bg};background:${tone};white-space:nowrap">${icon ? svg(icon, C.bg, 14, 2.4) : ''}${text}</span>`;
const btn = (text, kind = 'primary') => `<span style="display:inline-flex;align-items:center;height:44px;padding:0 20px;border-radius:8px;font:500 15px Inter,sans-serif;${kind === 'primary' ? `background:${C.blue};color:${C.bg}` : kind === 'danger' ? `border:1px solid ${C.red};color:${C.red}` : `border:1px solid #4a5a75;color:${C.ink}`}">${text}</span>`;

const NAV = [['Home', P.home], ['Chats', P.chat], ['Connections', P.conn], ['Semantic models', P.model], ['Ontologies', P.onto], ['Data import', P.imp]];
function shell(active, main, { phone = false, overlay = '', tray = '' } = {}) {
  const header = `<header style="position:relative;display:flex;align-items:center;justify-content:space-between;height:64px;padding:0 ${phone ? 16 : 28}px;background:${C.surface};border-bottom:1px solid ${C.line}">
    <div style="display:flex;align-items:center;gap:12px">${logo}<span style="${SG};font-weight:700;font-size:21px;letter-spacing:-0.02em">knecta</span></div>
    <div style="display:flex;align-items:center;gap:14px">${tray}<span style="display:grid;place-items:center;width:34px;height:34px;border-radius:50%;background:${C.line};font-size:14px;font-weight:500">ML</span></div></header>`;
  const nav = phone ? '' : `<nav style="flex:none;width:220px;padding:12px 4px;background:${C.surface};border-right:1px solid ${C.line};display:flex;flex-direction:column;gap:2px">${NAV.map(([l, d]) => `<span style="display:flex;align-items:center;gap:12px;height:38px;padding:0 24px;border-radius:8px;font-size:14px;background:${l === active ? C.sel : 'transparent'}">${svg(d, l === active ? C.blue : C.muted)}${l}</span>`).join('')}</nav>`;
  return `<div style="position:relative;display:flex;flex-direction:column;min-height:${phone ? 844 : 900}px">${header}<div style="display:flex;flex:1">${nav}<main style="flex:1;min-width:0;padding:${phone ? '20px 16px' : '36px 24px'}">${main}</main></div>${overlay}</div>`;
}
const pageHead = ({ back, title, sub, chipHtml, meta, phone }) => `<span style="display:block;height:32px;color:${C.blue};font-size:14px">← ${back}</span>
  <h1 style="${SG};font-size:${phone ? 26 : 34}px;line-height:1.2;letter-spacing:-0.01em">${title}</h1>
  <p style="margin:8px 0 16px;color:${C.muted}">${sub}</p>
  <div style="display:flex;flex-wrap:wrap;align-items:center;gap:12px;font-size:14px;color:${C.muted}">${chipHtml}${meta}</div>`;

/** The one progress card. steps: [title, detail, state(done|now|wait|failed|skipped), right text, bar %]. */
function card({ title, line, pct, tone = C.blue, steps, notice = '', footer = '', actions = '', phone = false, border = C.line }) {
  const rows = steps.map(([t, d, st, right, w], i) => {
    const ink = st === 'done' ? C.green : st === 'now' ? tone : st === 'failed' ? C.red : C.idle;
    const on = st === 'done' || st === 'now' || st === 'failed';
    const icon = st === 'done' ? P.ok : st === 'now' ? (tone === C.amber ? P.bang : P.turn) : st === 'failed' ? P.bang : st === 'skipped' ? P.skip : '';
    return `<li style="display:flex;gap:16px"><div style="display:flex;flex-direction:column;align-items:center;flex:none"><span style="display:grid;place-items:center;width:28px;height:28px;border-radius:50%;border:2px solid ${ink};background:${on ? ink : 'transparent'}">${icon ? svg(icon, st === 'skipped' ? C.idle : C.bg, 16, 2.6) : ''}</span><span style="flex:1;width:2px;min-height:10px;background:${i === steps.length - 1 ? 'transparent' : st === 'done' ? C.green : C.line}"></span></div>
      <div style="flex:1;min-width:0;padding:2px 0 16px"><div style="display:flex;flex-wrap:wrap;justify-content:space-between;column-gap:16px"><span style="font-weight:${on ? 600 : 400};color:${on ? C.ink : C.muted}">${t}</span><span style="font-size:14px;color:${st === 'now' || st === 'failed' ? ink : C.muted};font-variant-numeric:tabular-nums">${right}</span></div>
      <div style="font-size:14px;color:${C.muted}">${d}</div>${w != null ? bar(w, 6, ink, 'margin-top:10px') : ''}</div></li>`;
  }).join('');
  return `<section style="margin-top:24px;padding:${phone ? 18 : 28}px;border:1px solid ${border};border-radius:8px;background:${C.surface}">${notice}
    <div style="display:flex;align-items:flex-end;justify-content:space-between;gap:16px"><div><h2 style="font-size:${phone ? 19 : 22}px;line-height:1.3;font-weight:600">${title}</h2><p style="margin-top:4px;font-size:15px;color:${C.muted}">${line}</p></div>
    ${pct != null ? `<span style="${SG};font-weight:700;font-size:${phone ? 32 : 40}px;line-height:1;color:${tone};font-variant-numeric:tabular-nums">${pct}%</span>` : ''}</div>
    ${bar(pct ?? 0, 10, tone, 'margin:20px 0')}
    <ol style="list-style:none;margin:0;padding:0">${rows}</ol>
    ${footer ? `<p style="margin-top:4px;padding-top:20px;border-top:1px solid ${C.line};font-size:14px;color:${C.muted}">${footer}</p>` : ''}
    ${actions ? `<div style="display:flex;flex-wrap:wrap;gap:12px;margin-top:20px">${actions}</div>` : ''}</section>`;
}
const strip = (tone, icon, strong, text) => `<div style="display:flex;gap:12px;align-items:flex-start;margin-bottom:22px;padding:12px 14px;border:1px solid ${tone};border-radius:8px;background:rgba(251,191,36,0.08);font-size:14px">${svg(icon, tone, 20, 2)}<div><strong style="font-weight:600">${strong}</strong> <span style="color:${C.muted}">${text}</span></div></div>`;
const LEAVE = (what, tail = '') => `You can leave this page or close the browser: ${what} continues, even if Knecta restarts.${tail ? ' ' + tail : ''}`;

// ---- content ---------------------------------------------------------------
const gen = (o = {}) => [
  ['Profile the tables', 'Row counts, keys and sample values of each table', 'done', 'Done · 120 tables'],
  ['Describe tables and fields', 'Names, descriptions and synonyms written with the AI model', o.d ?? 'now', o.dr ?? '46 of 120, 2 failed', o.dw ?? 38],
  ['Find and prove relationships', 'Each join is proven on the warehouse before it enters the model', o.r ?? 'wait', o.rr ?? 'Waiting', o.rw],
  ['Suggest domains', 'A business domain for each table', 'wait', 'Waiting'],
  ['Propose and check metrics', 'Each metric is dry-run on the warehouse', 'wait', 'Waiting'],
  ['Verify and save the model', 'A last review, then the model is saved for you to check', 'wait', 'Waiting'],
];
const genHead = (chipHtml, phone) => pageHead({ back: 'Semantic models', title: 'Upstream operations', sub: 'Run on Warehouse (production) · 120 tables', chipHtml, meta: 'Started by María López at 10:42 · running for 6 min', phone });

const screens = [];
const add = (name, w, h, html) => screens.push([name, w, h, html]);

add('01-generate-semantic-model', 1440, 900, shell('Semantic models', genHead(chip('Generating', C.sky, P.turn)) + card({
  title: 'Generating this semantic model', line: 'Step 2 of 6', pct: 31, steps: gen(),
  footer: LEAVE('the run', 'The model opens for review when all six steps are done.'), actions: btn('Stop the run', 'ghost') })));

add('02-connection-lost', 1440, 900, shell('Semantic models', genHead(chip('Generating', C.sky, P.turn)) + card({
  title: 'Generating this semantic model', line: 'Step 2 of 6 · last update at 10:48:12', pct: 31, steps: gen(),
  notice: strip(C.amber, P.wifi, 'Connection lost.', 'The run is still working on Knecta. This page tries again every few seconds and catches up by itself.'),
  footer: LEAVE('the run', 'The model opens for review when all six steps are done.'), actions: btn('Stop the run', 'ghost') })));

add('03-stopped-with-retry', 1440, 900, shell('Semantic models', pageHead({ back: 'Semantic models', title: 'Upstream operations', sub: 'Run on Warehouse (production) · 120 tables', chipHtml: chip('Run stopped', C.red, P.bang), meta: 'Started by María López at 10:42 · stopped at 10:57' }) + card({
  title: 'The run stopped at step 3', line: 'The warehouse did not answer in time. Nothing is lost: the first two steps are kept.', pct: 52, tone: C.red, border: C.red,
  steps: gen({ d: 'done', dr: 'Done · 118 tables, 2 failed', dw: null, r: 'failed', rr: 'Stopped at 14 of 61', rw: 23 }),
  footer: 'Try again picks up from step 3. The 2 tables that failed can be retried on their own after the run.', actions: btn('Try again from step 3') + btn('Back to Semantic models', 'ghost') })));

add('04-ontology-doctor', 1440, 900, shell('Ontologies', pageHead({ back: 'Ontologies', title: 'Upstream operations', sub: 'Wells, facilities, production and maintenance', chipHtml: chip('Check-up running', C.sky, P.turn), meta: 'Full examination · started by Javier Castillo at 02:00 · running for 4 min' }) + card({
  title: 'Examining this ontology', line: 'Step 3 of 6', pct: 44, steps: [
    ['Read the warehouse', 'Tables and columns as they are today', 'done', 'Done · 120 tables'],
    ['Check the semantic model', 'Every dataset, field and query against the warehouse', 'done', 'Done · 1,842 fields'],
    ['Prove relationships', 'Each join is run on the warehouse, read-only', 'now', '86 of 200', 43],
    ['Dry-run metrics', 'Each formula is run with no rows kept', 'wait', 'Waiting'],
    ['Check verified queries', 'Each approved query is run again', 'wait', 'Waiting'],
    ['Check the business ontology', 'Concepts and their links to data', 'wait', 'Waiting'],
  ], footer: LEAVE('the check-up', 'The diagnosis appears here when all six steps are done.'), actions: btn('Stop the check-up', 'ghost') })));

add('05-data-import', 1440, 900, shell('Data import', pageHead({ back: 'Data import', title: 'Production volumes 2026', sub: 'production-volumes-2026.xlsx · 7 sheets · 84 MB', chipHtml: chip('Importing', C.sky, P.turn), meta: 'Started by Lucía Fernández at 09:15 · running for 2 min' }) + card({
  title: 'Importing this file', line: 'Step 2 of 4', pct: 36, steps: [
    ['Read the file', 'Sheets, headers and column types', 'done', 'Done · 7 sheets'],
    ['Convert to tables', 'One table per sheet', 'now', '3 of 7 tables · 1,204,880 rows', 43],
    ['Store the tables', 'Saved where the Data Agent can query them', 'wait', 'Waiting'],
    ['Create the connection', 'So a semantic model can be built on the tables', 'wait', 'Waiting'],
  ], footer: LEAVE('the import'), actions: btn('Cancel the import', 'ghost') })));

add('06-delete-semantic-model', 1440, 900, shell('Semantic models', pageHead({ back: 'Semantic models', title: 'Upstream operations', sub: '120 datasets · 1,842 fields', chipHtml: chip('Deleting', C.sky, P.turn), meta: 'Started by María López at 16:20' }) + card({
  title: 'Deleting this semantic model', line: 'Step 2 of 4', pct: 58, steps: [
    ['Take it out of use', 'It can no longer be edited, regenerated or used for a new ontology', 'done', 'Done'],
    ['Delete the review history', 'Decisions and checks of every dataset, field, relationship and metric', 'now', '1,310 of 2,264', 58],
    ['Delete runs and AI traces', 'Generation runs, suggestions and drafts', 'wait', 'Waiting'],
    ['Delete the model', 'With its generation context and its sources', 'wait', 'Waiting'],
  ], footer: LEAVE('the deletion', 'It cannot be stopped or undone. The model leaves the list when all four steps are done.') })));

const dialog = `<div style="position:absolute;inset:0;display:flex;align-items:flex-start;justify-content:center;padding:72px 16px;background:rgba(3,7,15,0.72)"><div style="width:100%;max-width:720px">${card({
  title: 'Suggesting synonyms', line: 'Step 2 of 3 · 200 fields with no synonym', pct: 47, steps: [
    ['Read the fields', 'Names, descriptions and the generation context', 'done', 'Done · 200 fields'],
    ['Ask the AI model', 'In groups of 40 fields, two at a time', 'now', '80 of 200 fields · 1 group skipped', 40],
    ['Check the suggestions', 'Duplicates removed, clashes with other fields marked', 'wait', 'Waiting'],
  ], footer: 'You can close this window: the suggestions are kept and wait here for you. Nothing is saved to the model until you accept them.', actions: btn('Close', 'ghost') + btn('Stop', 'ghost') }).replace('margin-top:24px', 'margin-top:0;box-shadow:0 24px 64px rgba(0,0,0,0.5)')}</div></div>`;
add('07-short-job-in-a-dialog', 1440, 900, shell('Semantic models', pageHead({ back: 'Semantic models', title: 'Upstream operations', sub: '120 datasets · 1,842 fields', chipHtml: chip('Ready', C.green, P.ok), meta: 'Updated by María López at 11:02' }), { overlay: dialog }));

// list with the compact form of the same pattern
const th = (t, w, r) => `<th style="width:${w}%;padding:14px 16px;font-weight:500;border-bottom:1px solid ${C.line};text-align:${r ? 'right' : 'left'}">${t}</th>`;
const row = (name, desc, src, status, extra, who, action, hi) => `<tr style="background:${hi ? C.surface : 'transparent'}"><td style="padding:16px;border-bottom:1px solid ${C.line};font-weight:500">${name}<div style="margin-top:2px;font-weight:400;font-size:13px;color:${C.muted}">${desc}</div></td>
  <td style="padding:16px;border-bottom:1px solid ${C.line}">${src}</td><td style="padding:16px;border-bottom:1px solid ${C.line}">${status}${extra}</td>
  <td style="padding:16px;border-bottom:1px solid ${C.line};color:${C.muted}">${who}</td><td style="padding:16px;border-bottom:1px solid ${C.line};text-align:right;color:${C.blue};font-weight:500;white-space:nowrap">${action}</td></tr>`;
const mini = (st, pct, line, tone = C.blue) => [`<div style="display:flex;align-items:center;justify-content:space-between">${st}<span style="font-weight:600;color:${tone};font-variant-numeric:tabular-nums">${pct}%</span></div>`, bar(pct, 6, tone, 'margin-top:8px') + `<div style="margin-top:8px;color:${C.muted}">${line}</div>`];
const [g1, g2] = mini(chip('Generating', C.sky, P.turn), 31, 'Step 2 of 6 · Describe tables and fields');
const [d1, d2] = mini(chip('Deleting', C.sky, P.turn), 58, 'Step 2 of 4 · Delete the review history');
const [s1, s2] = mini(chip('Run stopped', C.red, P.bang), 52, 'Stopped at step 3 of 6', C.red);
add('08-list-with-running-work', 1440, 900, shell('Semantic models', `<div style="display:flex;align-items:center;justify-content:space-between"><h1 style="${SG};font-size:34px;line-height:1.2">Semantic models</h1>${btn('+ New semantic model')}</div>
  <p style="margin:8px 0 24px;color:${C.muted}">The same short form on every list: status, percent, bar and the current step</p>
  <table style="width:100%;border-collapse:separate;border-spacing:0;font-size:14px;text-align:left"><thead><tr>${th('Name', 26)}${th('Source', 17)}${th('Status', 29)}${th('Started by', 15)}${th('', 13, 1)}</tr></thead><tbody>
  ${row('Upstream operations', 'Wells, facilities, production and maintenance', 'Warehouse (production)', g1, g2, 'María López · 10:42', 'See progress', 1)}
  ${row('Legacy finance', 'Replaced by General ledger', 'Finance warehouse', d1, d2, 'Javier Castillo · 16:20', 'See progress', 1)}
  ${row('Asset maintenance', 'Equipment, work orders and crews', 'Maintenance database', s1, s2, 'Lucía Fernández · 09:03', 'Try again', 1)}
  ${row('Sales and customers', 'Customers, orders and products', 'Warehouse (production)', chip('Ready', C.green, P.ok), '', 'Carlos Ramírez · 12 Dec', 'Open')}
  ${row('General ledger', 'Accounts and journal entries', 'Finance warehouse', chip('Ready', C.green, P.ok), '', 'Ana Morales · 3 Dec', 'Open')}
  </tbody></table>`));

// optional: one place in the header for everything that is running
const job = (t, where, pct, line, tone = C.blue) => `<div style="padding:14px 0;border-bottom:1px solid ${C.line}"><div style="display:flex;justify-content:space-between;gap:12px"><span style="font-weight:600;font-size:14px">${t}</span><span style="font-weight:600;font-size:14px;color:${tone};font-variant-numeric:tabular-nums">${pct}%</span></div><div style="font-size:13px;color:${C.muted}">${where}</div>${bar(pct, 6, tone, 'margin-top:8px')}<div style="margin-top:6px;font-size:13px;color:${C.muted}">${line}</div></div>`;
const trayBtn = `<span style="display:inline-flex;align-items:center;gap:8px;height:34px;padding:0 12px;border-radius:17px;border:1px solid ${C.blue};color:${C.blue};font-size:13px;font-weight:500">${svg(P.turn, C.blue, 16, 2.2)}3 running</span>`;
const trayPanel = `<div style="position:absolute;top:58px;right:28px;width:400px;padding:6px 20px 16px;border:1px solid ${C.line};border-radius:8px;background:${C.surface};box-shadow:0 24px 64px rgba(0,0,0,0.5)">
  <div style="padding:14px 0 4px;font-weight:600">Work in progress</div>
  ${job('Generating a semantic model', 'Upstream operations', 31, 'Step 2 of 6 · Describe tables and fields')}
  ${job('Examining an ontology', 'Upstream operations', 44, 'Step 3 of 6 · Prove relationships')}
  ${job('Importing a file', 'Production volumes 2026', 36, 'Step 2 of 4 · Convert to tables')}
  <div style="padding:14px 0 4px;font-weight:600">Finished today</div>
  <div style="display:flex;gap:10px;align-items:center;padding:8px 0;font-size:14px">${svg(P.ok, C.green, 18, 2.4)}<span>Ontology built · Sales</span><span style="margin-left:auto;color:${C.muted};font-size:13px">09:51</span></div>
  <div style="display:flex;gap:10px;align-items:center;padding:8px 0;font-size:14px">${svg(P.bang, C.red, 18, 2.4)}<span>Run stopped · Asset maintenance</span><span style="margin-left:auto;color:${C.blue};font-size:13px;font-weight:500">Try again</span></div></div>`;
add('09-optional-work-in-progress-menu', 1440, 900, shell('Home', `<h1 style="${SG};font-size:34px;line-height:1.2">Good morning, María</h1><p style="margin:8px 0 24px;color:${C.muted}">An optional addition: one menu in the header that lists your running work on every page</p>
  <div style="height:120px;border:1px dashed ${C.line};border-radius:8px"></div><div style="height:240px;margin-top:16px;border:1px dashed ${C.line};border-radius:8px"></div>`, { tray: trayBtn, overlay: trayPanel }));

// Data Agent keeps its own feed; it only gains the same connection notice
const find = (t, d, st) => `<div style="display:flex;gap:12px;padding:10px 0;border-top:1px solid ${C.line};font-size:14px">${svg(st === 'done' ? P.ok : P.turn, st === 'done' ? C.green : C.blue, 18, 2.4)}<div><div style="font-weight:500">${t}</div><div style="color:${C.muted}">${d}</div></div></div>`;
add('10-data-agent-connection-lost', 1440, 900, shell('Chats', `<div style="max-width:860px;margin:0 auto">
  <div style="display:flex;justify-content:flex-end"><div style="max-width:560px;padding:12px 16px;border-radius:12px;background:${C.sel}">Why did production fall in the northern fields in the third quarter, and which facilities explain most of it?</div></div>
  <section style="margin-top:20px;padding:22px 24px;border:1px solid ${C.line};border-radius:8px;background:${C.surface}">
  ${strip(C.amber, P.wifi, 'Connection lost.', 'Your answer is still being written on Knecta. This page catches up by itself; nothing needs to be asked again.')}
  <div style="display:flex;justify-content:space-between;align-items:center"><div><h2 style="font-size:18px;font-weight:600">Deep research</h2><p style="font-size:14px;color:${C.muted}">3 of 5 questions answered · 9 of 20 queries · running for 2 min · last update at 14:06:40</p></div><div style="display:flex;gap:10px">${btn('Answer now', 'ghost')}${btn('Stop', 'ghost')}</div></div>
  ${bar(60, 8, C.blue, 'margin:16px 0 8px')}
  ${find('Production by field and month', 'Northern fields fell 11% from June to September', 'done')}
  ${find('Downtime by facility', 'Two facilities account for most lost days', 'done')}
  ${find('Maintenance work orders in the same months', 'Unplanned work rose at both facilities', 'done')}
  ${find('Share of the fall explained by each facility', 'Working on it', 'now')}
  </section><p style="margin-top:14px;font-size:13px;color:${C.muted}">The Data Agent keeps its own activity view. It gains only the connection notice and the catch-up after a reload.</p></div>`));

add('11-phone-generate', 390, 844, shell('Semantic models', genHead(chip('Generating', C.sky, P.turn), true) + card({ phone: true,
  title: 'Generating this semantic model', line: 'Step 2 of 6', pct: 31, steps: gen().map((s) => [s[0], s[1], s[2], s[3].replace('Done · ', ''), s[4]]),
  footer: LEAVE('the run'), actions: btn('Stop the run', 'ghost') }), { phone: true }));

// ---- render ---------------------------------------------------------------
const b = await chromium.launch({ headless: false });
try {
  for (const [name, width, height, html] of screens) {
    const doc = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${name}</title><style>${css}</style></head><body>${html}</body></html>`;
    const p = await b.newPage({ viewport: { width, height }, deviceScaleFactor: 2 });
    await p.setContent(doc); await p.evaluate(() => document.fonts.ready);
    const h = await p.evaluate(() => document.documentElement.scrollHeight);
    await p.screenshot({ path: join(out, `${name}-dark.png`), fullPage: true });
    console.log(name, 'height', h, 'of', height);
    await p.close();
  }
} finally { await b.close(); }
