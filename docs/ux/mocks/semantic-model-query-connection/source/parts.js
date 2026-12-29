// Parts these screens add to shared.js and query.js of ../../semantic-model-query-datasets/source.
// Static design mock with invented people and data. Not application code.
const field = (label, value, mono) => `<div class="tf sel"><label>${label}</label><span ${mono ? 'class="mono"' : ''}>${value}</span>${ic('caret')}</div>`;
const option = (on, title, text, inner = '') => `<div class="opt-c ${on ? 'on' : ''}"><div class="head"><div class="t"><b>${title}</b><span>${text}</span></div><span class="r">${ic(on ? 'rOn' : 'rOff')}</span></div>${inner ? `<div class="fields">${inner}</div>` : ''}</div>`;
const sourceOptions = () => `
  ${option(false, 'Shop warehouse', 'PostgreSQL · database shop')}
  ${option(true, 'Another connection', 'One this model does not use yet. The model then reads several connections.', field('Connection', 'Shipping · PostgreSQL') + field('Database', 'shipping', true))}
  <div class="inote">${ic('info')}<span>The connection joins the model when you save the dataset.</span></div>`;
const sourceTitle = 'Which connection does the query read?';
const backLink = `<span class="back-link">${ic('back', 's')}Back</span>`;

const roChip = `<span class="chip sm ro">${ic('lock')}Read-only</span>`;
const twoSteps = `<div class="row" style="gap:10px;font-size:13.5px"><span class="row" style="gap:8px;font-weight:600"><span class="stepn on">1</span>Query</span><span style="width:36px;height:1px;background:var(--field)"></span><span class="row muted" style="gap:8px"><span class="stepn">2</span>Dataset</span></div>`;
const queryHead = (status) => `<div class="edhead" style="padding-top:8px"><div>${backLink}<div class="ttl">New dataset from a query</div><div class="sub">Step 1 of 2 · write or ask for the query, test it, then describe the dataset</div></div>
  <div class="row" style="gap:6px;margin-top:8px">${status}<span class="iconbtn">${ic('close')}</span></div></div>`;
const readsFrom = (name) => `<div class="row" style="gap:8px"><span class="small muted">Reads from</span>${conn(name, 'PostgreSQL')}</div>`;
const joinNote = (name) => `<div class="inote">${ic('info')}<span><b>${name} is not part of this model yet.</b> The query reads only this connection. It joins the model when you save the dataset.</span></div>`;
const editorHead = `<div class="row sp" style="margin-bottom:8px"><span class="row" style="gap:8px"><b style="font-size:15px">Query *</b>${roChip}</span>
  <span class="row" style="gap:8px"><span class="btn sm o">${ic('table', 's')}Insert a table</span><span class="btn sm o">Format</span><span class="btn sm cu">${ic('spark', 's')}Ask AI</span></span></div>`;
const SHIP = [
  `${KW('SELECT')} s.shipment_id,`, `       s.order_number,`, `       k.carrier_name,`, `       s.status,`, `       s.dispatcher,`, `       s.shipped_at`,
  `${KW('FROM')} public.shipments s`, `${KW('JOIN')} public.carriers k`, `  ${KW('ON')} k.carrier_id = s.carrier_id`,
];
const reads = `<div class="help" style="margin-left:0;margin-top:8px"><span class="row wrap" style="gap:6px">Reads ${tbl('shipping.public.shipments')}${tbl('shipping.public.carriers')}</span><span>PostgreSQL SQL · one SELECT</span></div>`;
