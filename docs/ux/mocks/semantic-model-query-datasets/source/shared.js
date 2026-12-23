// Shared parts of the semantic model authoring mocks (epic #618): icons, the page shell and the editor frame.
// Static design mocks with invented people and data. Not application code.
const P = {
  spark: 'M19 9l1.25-2.75L23 5l-2.75-1.25L19 1l-1.25 2.75L15 5l2.75 1.25L19 9zm-7.5.5L9 4 6.5 9.5 1 12l5.5 2.5L9 20l2.5-5.5L17 12l-5.5-2.5zM19 15l-1.25 2.75L15 19l2.75 1.25L19 23l1.25-2.75L23 19l-2.75-1.25L19 15z',
  close: 'M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z',
  edit: 'M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04a1 1 0 000-1.41l-2.34-2.34a1 1 0 00-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z',
  cbOn: 'M19 3H5c-1.11 0-2 .9-2 2v14c0 1.1.89 2 2 2h14c1.11 0 2-.9 2-2V5c0-1.1-.89-2-2-2zm-9 14l-5-5 1.41-1.41L10 14.17l7.59-7.59L19 8l-9 9z',
  cbOff: 'M19 5v14H5V5h14m0-2H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2z',
  cbDis: 'M19 3H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2zm-2 10H7v-2h10v2z',
  rOn: 'M12 7c-2.76 0-5 2.24-5 5s2.24 5 5 5 5-2.24 5-5-2.24-5-5-5zm0-5C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm0 18c-4.42 0-8-3.58-8-8s3.58-8 8-8 8 3.58 8 8-3.58 8-8 8z',
  rOff: 'M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm0 18c-4.42 0-8-3.58-8-8s3.58-8 8-8 8 3.58 8 8-3.58 8-8 8z',
  ok: 'M16.59 7.58L10 14.17l-3.59-3.58L5 12l5 5 8-8zM12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm0 18c-4.42 0-8-3.58-8-8s3.58-8 8-8 8 3.58 8 8-3.58 8-8 8z',
  done: 'M18 7l-1.41-1.41-6.34 6.34 1.41 1.41L18 7zm4.24-1.41L11.66 16.17 7.48 12l-1.41 1.41L11.66 19l12-12-1.42-1.41zM.41 13.41L6 19l1.41-1.41L1.83 12 .41 13.41z',
  hour: 'M6 2v6h.01L6 8.01 10 12l-4 4 .01.01H6V22h12v-5.99h-.01L18 16l-4-4 4-3.99-.01-.01H18V2H6zm10 14.5V20H8v-3.5l4-4 4 4zm-4-5l-4-4V4h8v3.5l-4 4z',
  err: 'M11 15h2v2h-2zm0-8h2v6h-2zm.99-5C6.47 2 2 6.48 2 12s4.47 10 9.99 10C17.52 22 22 17.52 22 12S17.52 2 11.99 2zM12 20c-4.42 0-8-3.58-8-8s3.58-8 8-8 8 3.58 8 8-3.58 8-8 8z',
  info: 'M11 7h2v2h-2zm0 4h2v6h-2zm1-9C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm0 18c-4.41 0-8-3.59-8-8s3.59-8 8-8 8 3.59 8 8-3.59 8-8 8z',
  refresh: 'M17.65 6.35A7.958 7.958 0 0012 4c-4.42 0-7.99 3.58-7.99 8s3.57 8 7.99 8c3.73 0 6.84-2.55 7.73-6h-2.08A5.99 5.99 0 0112 18c-3.31 0-6-2.69-6-6s2.69-6 6-6c1.66 0 3.14.69 4.22 1.78L13 11h7V4l-2.35 2.35z',
  search: 'M15.5 14h-.79l-.28-.27A6.471 6.471 0 0016 9.5 6.5 6.5 0 109.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14z',
  validate: 'M19 3H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2zm0 16H5V5h14v14zM17.99 9l-1.41-1.42-6.59 6.59-2.58-2.57-1.42 1.41 4 3.99z',
  upload: 'M5 20h14v-2H5v2zm0-10h4v6h6v-6h4l-7-7-7 7z',
  download: 'M19 9h-4V3H9v6H5l7 7 7-7zM5 18v2h14v-2H5z',
  del: 'M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z',
  sync: 'M12 4V1L8 5l4 4V6c3.31 0 6 2.69 6 6 0 1.01-.25 1.97-.7 2.8l1.46 1.46A7.930 7.930 0 0020 12c0-4.42-3.58-8-8-8zm0 14c-3.31 0-6-2.69-6-6 0-1.01.25-1.97.7-2.8L5.24 7.74A7.930 7.930 0 004 12c0 4.42 3.58 8 8 8v3l4-4-4-4v3z',
  caret: 'M7 10l5 5 5-5z',
  home: 'M3 13h8V3H3v10zm0 8h8v-6H3v6zm10 0h8V11h-8v10zm0-18v6h8V3h-8z',
  chat: 'M20 2H4c-1.1 0-1.99.9-1.99 2L2 22l4-4h14c1.1 0 2-.9 2-2V4c0-1.1-.9-2-2-2zm0 14H5.17L4 17.17V4h16v12z',
  storage: 'M2 20h20v-4H2v4zm2-3h2v2H4v-2zM2 4v4h20V4H2zm4 3H4V5h2v2zm-4 7h20v-4H2v4zm2-3h2v2H4v-2z',
  tree: 'M22 11V3h-7v3H9V3H2v8h7V8h2v10h4v3h7v-8h-7v3h-2V8h2v3z',
  hub: 'M12 2a3 3 0 00-1 5.830V10.1a4 4 0 00-2.9 2.3l-2.15-.72A3 3 0 103 14a3 3 0 002.3-1.08l2.2.74a4 4 0 001.2 3.04l-1.3 1.63A3 3 0 105 21a3 3 0 00.4-1.48l1.5-1.86a4 4 0 004.2 0l1.5 1.86A3 3 0 1015 18l-1.3-1.63a4 4 0 001.2-3.04l2.2-.74A3 3 0 1021 14a3 3 0 00-2.05-2.32l-2.15.72A4 4 0 0013 10.1V7.83A3 3 0 0012 2z',
  gear: 'M19.14 12.94c.04-.3.06-.61.06-.94 0-.32-.02-.64-.07-.94l2.03-1.58a.49.49 0 00.12-.61l-1.92-3.32a.488.488 0 00-.59-.22l-2.39.96c-.5-.38-1.03-.7-1.62-.94l-.36-2.54a.484.484 0 00-.48-.41h-3.84c-.24 0-.43.17-.47.41l-.36 2.54c-.59.24-1.13.57-1.62.94l-2.39-.96c-.22-.08-.47 0-.59.22L2.74 8.87c-.12.21-.08.47.12.61l2.03 1.58c-.05.3-.09.63-.09.94s.02.64.07.94l-2.03 1.58a.49.49 0 00-.12.61l1.92 3.32c.12.22.37.29.59.22l2.39-.96c.5.38 1.03.7 1.62.94l.36 2.54c.05.24.24.41.48.41h3.84c.24 0 .44-.17.47-.41l.36-2.54c.59-.24 1.13-.56 1.62-.94l2.39.96c.22.08.47 0 .59-.22l1.92-3.32c.12-.22.07-.47-.12-.61l-2.01-1.58zM12 15.6c-1.98 0-3.6-1.62-3.6-3.6s1.62-3.6 3.6-3.6 3.6 1.62 3.6 3.6-1.62 3.6-3.6 3.6z',
  sun: 'M12 7c-2.76 0-5 2.24-5 5s2.24 5 5 5 5-2.24 5-5-2.24-5-5-5zM2 13h2c.55 0 1-.45 1-1s-.45-1-1-1H2c-.55 0-1 .45-1 1s.45 1 1 1zm18 0h2c.55 0 1-.45 1-1s-.45-1-1-1h-2c-.55 0-1 .45-1 1s.45 1 1 1zM11 2v2c0 .55.45 1 1 1s1-.45 1-1V2c0-.55-.45-1-1-1s-1 .45-1 1zm0 18v2c0 .55.45 1 1 1s1-.45 1-1v-2c0-.55-.45-1-1-1s-1 .45-1 1zM5.990 4.58a.996.996 0 00-1.41 0 .996.996 0 000 1.41l1.06 1.06c.39.39 1.03.39 1.41 0s.39-1.03 0-1.41L5.99 4.58zm12.37 12.37a.996.996 0 00-1.41 0 .996.996 0 000 1.41l1.06 1.06c.39.39 1.03.39 1.41 0a.996.996 0 000-1.41l-1.06-1.06zm1.06-10.96a.996.996 0 000-1.41.996.996 0 00-1.41 0l-1.06 1.06c-.39.39-.39 1.03 0 1.41s1.03.39 1.41 0l1.06-1.06zM7.05 18.36a.996.996 0 000-1.41.996.996 0 00-1.41 0l-1.06 1.06c-.39.39-.39 1.03 0 1.41s1.03.39 1.41 0l1.06-1.06z',
  menu: 'M3 18h18v-2H3v2zm0-5h18v-2H3v2zm0-7v2h18V6H3z',
  ground: 'M12 2L4.5 20.29l.71.71L12 18l6.79 3 .71-.71z',
  history: 'M13 3a9 9 0 00-9 9H1l3.89 3.89.07.14L9 12H6c0-3.87 3.13-7 7-7s7 3.13 7 7-3.13 7-7 7c-1.93 0-3.68-.79-4.94-2.060l-1.42 1.42A8.954 8.954 0 0013 21a9 9 0 000-18zm-1 5v5l4.28 2.54.72-1.21-3.5-2.08V8H12z',
  undo: 'M12.5 8c-2.65 0-5.05.99-6.9 2.6L2 7v9h9l-3.62-3.62c1.39-1.16 3.16-1.88 5.12-1.88 3.54 0 6.55 2.31 7.6 5.5l2.37-.78C21.08 11.03 17.15 8 12.5 8z',
  notes: 'M14 2H6c-1.1 0-1.99.9-1.99 2L4 20c0 1.1.89 2 1.99 2H18c1.1 0 2-.9 2-2V8l-6-6zm2 16H8v-2h8v2zm0-4H8v-2h8v2zm-3-5V3.5L18.5 9H13z',
  back: 'M20 11H7.83l5.59-5.59L12 4l-8 8 8 8 1.41-1.41L7.83 13H20v-2z',
  add: 'M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z',
  table: 'M10 10.02h5V21h-5zM17 21h3c1.1 0 2-.9 2-2v-9h-5v11zm3-18H5c-1.1 0-2 .9-2 2v3h19V5c0-1.1-.9-2-2-2zM3 19c0 1.1.9 2 2 2h3V10H3v9z',
  left: 'M15.41 7.41L14 6l-6 6 6 6 1.41-1.41L10.83 12z',
  right: 'M10 6L8.59 7.41 13.17 12l-4.58 4.59L10 18l6-6z',
  check: 'M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z',
  arrow: 'M12 4l-1.41 1.41L16.17 11H4v2h12.17l-5.58 5.59L12 20l8-8z',
  help: 'M11 18h2v-2h-2v2zm1-16C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm0 18c-4.41 0-8-3.59-8-8s3.59-8 8-8 8 3.59 8 8-3.59 8-8 8zm0-14c-2.21 0-4 1.79-4 4h2c0-1.1.9-2 2-2s2 .9 2 2c0 2-3 1.75-3 5h2c0-2.25 3-2.5 3-5 0-2.21-1.79-4-4-4z',
  delo: 'M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM8 9h8v10H8V9zm7.5-5l-1-1h-5l-1 1H5v2h14V4h-3.500z',
  cols: 'M4 5v13h17V5H4zm10 2v9h-3V7h3zM6 7h3v9H6V7zm13 9h-3V7h3v9z',
};
const ic = (n, c = '') => `<svg class="i ${c}" viewBox="0 0 24 24"><path d="${P[n]}"/></svg>`;
const logo = `<div class="logo"><svg viewBox="0 0 120 120" width="30" height="30"><path d="M34 24V96M34 60L86 28M34 60L86 92" fill="none" stroke="#6cb4e8" stroke-width="10" stroke-linecap="round"/><circle cx="34" cy="24" r="11" fill="#6cb4e8"/><circle cx="34" cy="96" r="11" fill="#6cb4e8"/><circle cx="86" cy="28" r="11" fill="#6cb4e8"/><circle cx="86" cy="92" r="11" fill="#6cb4e8"/><circle cx="34" cy="60" r="14" fill="#fb923c"/></svg><b>knecta</b></div>`;
const frame = (n, title, body, cls = '', style = '') => `<section class="frame ${cls}" style="${style}"><div class="caption"><b>${n}</b>${title}</div>${body}</section>`;
const render = (html) => { document.getElementById('root').innerHTML = html; };

/* ---------- page shell: the semantic model page ---------- */
const rail = `<nav class="rail">
  ${[['home','Home'],['chat','Data Agent'],['storage','Connections'],['tree','Semantic Models',1],['hub','Ontologies'],['upload','Data Import'],['gear','Settings']]
    .map(([i,l,on]) => `<div class="it ${on?'on':''}">${ic(i)}${l}</div>`).join('')}
</nav>`;
const header = `
  <a class="back">← Semantic models</a>
  <div class="ph">
    <h1>Shop sales</h1>
    <div class="acts">
      <span class="btn o">${ic('validate')}Validate against Ossie</span>
      <span class="btn o">${ic('upload')}Import</span>
      <span class="btn o">${ic('sync')}Schema changes</span>
      <span class="btn o">${ic('download')}Export ${ic('caret')}</span>
      <span class="btn d">${ic('del')}Delete</span>
    </div>
  </div>
  <div class="subtitle">Orders, customers and products of the online shop</div>
  <div class="row wrap" style="gap:8px">
    <span class="chip ok">${ic('ok')}Ready</span><span class="chip oi">Ossie 0.1.1</span>
    <span class="chip ok">${ic('ok')}Valid against the Ossie schema</span><span class="chip">Version 14</span>
    <span style="width:4px"></span><span class="cbtn">${ic('notes')}Context</span>
  </div>
  <div class="card progress">
    <div class="grow"><div class="row sp"><b style="font-weight:600">Review progress</b><span class="muted small">41 of 44 elements reviewed</span></div>
      <div class="bartrack"><i style="width:93%"></i></div></div>
    <span class="chip wa">${ic('hour')}3 need review</span>
  </div>`;
const tabs = (on) => `<div class="tabs">${[['Overview'],['Datasets',4],['Relationships',3],['Metrics',6],['Run report'],['YAML']]
  .map(([l,c]) => `<div class="${l===on?'on':''}">${l}${c?` <span class="chip">${c}</span>`:''}</div>`).join('')}</div>`;
const page = (tab, content, extra = '') => `
  <div class="bar">${logo}<div class="row" style="gap:16px"><span class="iconbtn" style="color:var(--text)">${ic('sun','l')}</span><span class="avatar">LF</span></div></div>
  <div class="shell">${rail}<main class="main">${header}${tabs(tab)}${content}</main></div>${extra}`;

const stChip = (s, l) => `<span class="chip ${s}">${ic(s==='ok'?'ok':s==='er'?'err':s==='ne'?'help':'hour')}${l}</span>`;
const dsList = (hl = false) => `<div class="card dslist" style="width:230px">
  <div class="listhead"><span class="btn o lg full" style="${hl ? 'box-shadow:0 0 0 3px rgba(108,180,232,.45)' : ''}">${ic('add')}Add dataset</span></div>
  <div class="search"><label>Search datasets and fields</label>${ic('search')}Name, synonym…</div>
  <div class="it on">orders <span class="chip ok">${ic('ok')}</span></div>
  <div class="it">order_items <span class="chip ok">${ic('ok')}</span></div>
  <div class="it">customers <span class="chip wa">${ic('hour')}3</span></div>
  <div class="it">products <span class="chip ok">${ic('ok')}</span></div>
  <div class="muted small" style="text-align:center;padding:10px 0 2px">1–4 of 4</div>
</div>`;
const orderRows = [
  ['order_id','integer','Identifier of the order.','Key'],
  ['customer_id','integer','Customer who placed the order.'],
  ['ordered_at','timestamp','When the customer placed the order.','Time'],
  ['status','varchar','Stage of the order: placed, shipped, delivered or cancelled.'],
  ['total_amount','numeric','Order total after discounts, with tax.'],
  ['shipping_country','varchar','Country the order ships to.'],
];
const dsDetail = `<div class="detail"><div class="card dsinfo">
    <div class="row sp top"><div><h2 class="mono" style="font-size:22px;font-family:'JetBrains Mono'">orders</h2><div class="muted">Orders</div></div>
      <div class="row">${stChip('ok','Accepted')}<span class="btn o">${ic('edit')}Edit</span></div></div>
    <p style="margin:12px 0 14px;font-size:15px">One row per customer order, with its status and total.</p>
    <div class="row top" style="gap:28px"><div><div class="k">Source</div><code>shop.public.orders</code></div><div><div class="k">Primary key</div><code>order_id</code></div><div><div class="k">Synonyms</div><span class="chip ol">purchases</span> <span class="chip ol">sales orders</span></div></div>
  </div>
  <div class="card" style="overflow:hidden"><table>
    <tr><th>Field</th><th>Datatype</th><th>Description</th><th>Status</th></tr>
    ${orderRows.map(([f,t,d,tag]) => `<tr><td><b class="mono" style="font-size:13px">${f}</b>${tag?` <span class="chip oi sm">${tag}</span>`:''}</td><td>${t}</td><td>${d}</td><td>${stChip('ok','Accepted')}</td></tr>`).join('')}
  </table></div></div>`;
const datasetsPage = (extra, hl) => page('Datasets', `<div class="dsgrid">${dsList(hl)}${dsDetail}</div>`, extra);

/* ---------- the editor frame: the same for datasets, relationships and metrics ---------- */
const tf = (label, value, cls = '', style = '') => `<div class="tf ${cls}" style="${style}"><label>${label}</label>${value}</div>`;
const sel = (label, value, cls = '') => `<div class="tf sel ${cls}"><label>${label}</label><span>${value}</span>${ic('caret')}</div>`;
const helpText = (t, r = '') => `<div class="help"><span>${t}</span>${r ? `<span>${r}</span>` : ''}</div>`;
const chipX = (t, mono) => `<span class="chip ol del" ${mono ? 'style="font-family:\'JetBrains Mono\';font-size:12.5px"' : ''}>${t} ${ic('close')}</span>`;
const aiBtn = (label, on = false) => `<span class="btn sm ${on ? 'cu' : 'o'}" style="height:36px">${ic('spark','s')}${label}</span>`;
const edHead = (title, sub, review, check) => `<div class="edhead"><div><div class="ttl">${title}</div><div class="sub">${sub}</div></div>
  <div class="row" style="gap:6px">${review}${check}<span class="iconbtn">${ic('close')}</span></div></div>`;
const edTabs = (on, ai = '') => `<div class="edtabs"><div class="ptabs"><div class="${on==='Form'?'on':''}">Form</div><div class="${on==='YAML'?'on':''}">YAML</div></div>${ai}</div>`;
// accept: true enables "Save and accept"; save: false disables "Save"; saveLabel replaces the label of "Save".
const edFoot = (hint, o = {}) => `<div class="edfoot"><div class="hint">${hint}</div>
  <span class="btn lg ghost">Cancel</span>
  <span class="btn o lg">${ic('validate')}Check</span>
  <span class="btn lg ${o.save === false ? 'dis' : 'o'}">${o.saveLabel || 'Save'}</span>
  <span class="btn lg ${o.accept ? 'p' : 'pdis'}">${ic('done')}Save and accept</span></div>`;
const NEEDS = stChip('wa', 'Needs review');
const NOT_CHECKED = stChip('ne', 'Not checked');
const PASSED = stChip('ok', 'Check passed');
const FAILED = stChip('er', 'Check failed');

/* ---------- Relationships and Metrics tabs behind the editors ---------- */
const listTab = (addLabel, head, rows) => `<div class="row sp" style="margin-bottom:14px"><div class="search" style="width:320px;margin:0"><label style="background:var(--bg)">Search</label>${ic('search')}Name…</div><span class="btn o lg">${ic('add')}${addLabel}</span></div>
  <div class="card" style="overflow:hidden"><table><tr>${head.map((h) => `<th>${h}</th>`).join('')}<th>Status</th></tr>
  ${rows.map((r) => `<tr>${r.map((c, i) => `<td>${i === 0 ? `<b class="mono" style="font-size:13px">${c}</b>` : c}</td>`).join('')}<td>${stChip('ok','Accepted')}</td></tr>`).join('')}</table></div>`;
const relationshipsTab = listTab('Add relationship', ['Relationship', 'Join', 'Cardinality'], [
  ['orders_to_customers', 'orders.customer_id = customers.customer_id', 'Many to one'],
  ['order_items_to_orders', 'order_items.order_id = orders.order_id', 'Many to one'],
  ['order_items_to_products', 'order_items.product_id = products.product_id', 'Many to one'],
]);
const metricsTab = listTab('Add metric', ['Metric', 'Description'], [
  ['total_revenue', 'Sum of order totals.'],
  ['order_count', 'Number of orders.'],
  ['average_order_value', 'Revenue divided by the number of orders.'],
  ['units_sold', 'Quantity of products sold.'],
  ['active_customers', 'Customers with at least one order.'],
  ['items_per_order', 'Average number of lines in an order.'],
]);
