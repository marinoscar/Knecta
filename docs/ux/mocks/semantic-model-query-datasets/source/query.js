// Parts shared by the "dataset from a query" mocks. Static design mock, not application code.
P.code = 'M9.4 16.6L4.8 12l4.6-4.6L8 6l-6 6 6 6 1.4-1.4zm5.2 0l4.6-4.6-4.6-4.6L16 6l6 6-6 6-1.4-1.4z';
P.lock = 'M18 8h-1V6c0-2.76-2.24-5-5-5S7 3.24 7 6v2H6c-1.1 0-2 .9-2 2v10c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V10c0-1.1-.9-2-2-2zM9 6c0-1.66 1.34-3 3-3s3 1.34 3 3v2H9V6z';
P.play = 'M8 5v14l11-7z';
P.send = 'M2.01 21L23 12 2.01 3 2 10l15 2-15 2z';
P.block = 'M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zM4 12c0-4.42 3.58-8 8-8 1.85 0 3.55.63 4.9 1.69L5.69 16.9A7.902 7.902 0 014 12zm8 8c-1.85 0-3.55-.63-4.9-1.69L18.31 7.1A7.902 7.902 0 0120 12c0 4.42-3.58 8-8 8z';
const KW = (s) => `<span class="k">${s}</span>`;
const ST = (s) => `<span class="s">${s}</span>`;
const Q1 = [
  `${KW('SELECT')} c.customer_id,`, `       c.full_name,`, `       c.email,`, `       d.segment, d.credit_limit,`, `       d.account_manager,`, `       c.created_at`,
  `${KW('FROM')} shop.public.customers c`, `${KW('JOIN')} shop.public.customer_details d`, `  ${KW('ON')} d.customer_id = c.customer_id`, `${KW('WHERE')} c.status = ${ST("'active'")}`,
];
const Q2 = [
  `${KW('SELECT')} c.customer_id,`, `       c.full_name,`, `       c.email,`, `       a.account_owner,`, `       a.lifecycle_stage,`, `       a.last_contact_at`,
  `${KW('FROM')} shop_warehouse.public.customers c`, `${KW('LEFT JOIN')} crm.sales.accounts a`, `  ${KW('ON')} a.external_customer_id = c.customer_id`,
];
const QBAD = [
  `BAD<span class="sq">${KW('DELETE')}</span> ${KW('FROM')} shop.public.customers`, `${KW('WHERE')} status = ${ST("'inactive'")};`, ``,
  `${KW('SELECT')} c.customer_id, c.full_name, c.email`, `${KW('FROM')} shop.public.customers c`,
];
const sqlBox = (lines, fs = 13) => `<div class="yaml" style="font-size:${fs}px">${lines.map((l, i) => { const b = l.startsWith('BAD');
  return `<div class="yl ${b ? 'bad' : ''}"><span class="n">${i + 1}</span><span style="white-space:pre">${b ? l.slice(3) : l}</span></div>`; }).join('')}</div>`;
const COL = { ok: '#4ade80', er: '#f87171', ne: '#94a3b8' };
const chk = (state, t, d, label) => `<div class="chk"><span style="display:flex;--success:${COL[state]}">${ic(state === 'ok' ? 'ok' : state === 'er' ? 'block' : 'help')}</span><div><b>${t}</b><div class="d">${d}</div></div><span class="o" style="color:${COL[state]}">${label || (state === 'ok' ? 'Passed' : state === 'er' ? 'Blocked' : 'Not reached')}</span></div>`;
const tbl = (t) => `<span class="chip ol sm" style="font-family:'JetBrains Mono';font-size:12px">${ic('table')}${t}</span>`;
const QCHIP = `<span class="chip oi sm">${ic('code')}Query</span>`;
const RO = `<span class="chip sm" style="background:rgba(74,222,128,.12);border:1px solid rgba(74,222,128,.5);color:#86efac">${ic('lock')}Read-only</span>`;
const conn = (n, e, on = true) => `<span class="chip ${on ? 'oi' : 'ol'}" style="height:30px">${ic('storage')}${n} <span style="opacity:.7">· ${e}</span></span>`;
const cols = [
  ['customer_id', 'integer', 'customers'], ['full_name', 'varchar(120)', 'customers'], ['email', 'varchar(254)', 'customers'],
  ['segment', 'varchar(30)', 'customer_details'], ['credit_limit', 'numeric(12,2)', 'customer_details'],
  ['account_manager', 'varchar(120)', 'customer_details'], ['created_at', 'timestamp', 'customers'],
];
const people = [
  [1042, 'María Fernández', 'maria.fernandez@ejemplo.com', 'Wholesale', '25,000.00', 'Jorge Castillo', '2025-03-14 09:12'],
  [1043, 'José Ramírez', 'jose.ramirez@ejemplo.com', 'Retail', '4,000.00', 'Lucía Herrera', '2025-03-15 16:40'],
  [1047, 'Camila Ortega', 'camila.ortega@ejemplo.com', 'Retail', '2,500.00', 'Lucía Herrera', '2025-03-19 11:05'],
  [1051, 'Andrés Morales', 'andres.morales@ejemplo.com', 'Wholesale', '40,000.00', 'Jorge Castillo', '2025-03-22 08:31'],
  [1056, 'Valentina Rojas', 'valentina.rojas@ejemplo.com', 'Online', '1,200.00', 'Diego Vargas', '2025-03-27 19:58'],
];
const steps = (on) => `<div class="row" style="gap:10px;font-size:13.5px">${['Query', 'Dataset'].map((s, i) =>
  `<span class="row" style="gap:8px;color:${i === on ? 'var(--text)' : 'var(--muted)'};font-weight:${i === on ? 600 : 400}"><span style="width:24px;height:24px;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;font-size:12.5px;font-weight:600;${i === on ? 'background:var(--primary);color:#0b1220' : 'border:1px solid #46536b'}">${i + 1}</span>${s}</span>${i === 0 ? '<span style="width:36px;height:1px;background:#46536b"></span>' : ''}`).join('')}</div>`;
// state: 'test' = Test is the next action; 'ok' = tested, Continue on; 'off' = both off
const qFoot = (hint, state) => `<div class="edfoot"><div class="hint">${hint}</div><span class="btn lg ghost">Cancel</span>
  <span class="btn lg ${state === 'test' ? 'p' : state === 'off' ? 'dis' : 'o'}">${ic('play')}Test query</span>
  <span class="btn lg ${state === 'ok' ? 'p' : 'pdis'}">Continue to the dataset${ic('right')}</span></div>`;
const qHead = (sub, right) => `<div class="edhead"><div><div class="ttl">New dataset from a query</div><div class="sub">${sub}</div></div>
  <div class="row" style="gap:6px">${right}<span class="iconbtn">${ic('close')}</span></div></div>`;
const qBar = (aiOn) => `<div class="row sp" style="margin-bottom:8px"><span class="row" style="gap:8px"><b style="font-size:15px">Query *</b>${RO}</span>
  <span class="row" style="gap:8px"><span class="btn sm o">${ic('table','s')}Insert a table</span><span class="btn sm o">Format</span><span class="btn sm ${aiOn ? 'cu' : 'o'}">${ic('spark','s')}Ask AI</span></span></div>`;
const bubble = (who, html) => who === 'me'
  ? `<div style="align-self:flex-end;max-width:88%;background:#1b2a42;border-radius:12px 12px 2px 12px;padding:10px 12px;font-size:13.5px;line-height:1.5">${html}</div>`
  : `<div style="align-self:flex-start;max-width:94%;border:1px solid rgba(251,146,60,.4);background:rgba(251,146,60,.06);border-radius:12px 12px 12px 2px;padding:10px 12px;font-size:13.5px;line-height:1.5">${html}</div>`;
const aiPanel = (h = 560) => `<div style="width:360px;flex:none;border-left:1px solid #3a475f;display:flex;flex-direction:column;height:${h}px">
  <div class="row sp" style="padding:14px 16px 10px"><span class="row" style="gap:8px;font-weight:600;font-size:15px;color:var(--accent)">${ic('spark')}Ask AI</span><span class="iconbtn">${ic('close')}</span></div>
  <div style="flex:1;display:flex;flex-direction:column;gap:10px;padding:4px 16px 12px;overflow:hidden">
    ${bubble('me', 'One row per customer with the segment and credit limit from the details table. Only active customers.')}
    ${bubble('ai', `I joined <code>customers</code> to <code>customer_details</code> on <code>customer_id</code> and kept <code>status = 'active'</code>.<div class="row wrap" style="gap:6px;margin-top:8px">${tbl('customers')}${tbl('customer_details')}</div><div class="row" style="gap:8px;margin-top:10px"><span class="chip sm ok">${ic('ok')}In the editor</span><a class="small">Undo</a></div>`)}
    ${bubble('me', 'Add the account manager too.')}
    ${bubble('ai', `Added <code>d.account_manager</code> on line 5. The rest is unchanged.<div class="row" style="gap:8px;margin-top:10px"><span class="chip sm ok">${ic('ok')}In the editor</span><a class="small">Undo</a></div>`)}
  </div>
  <div style="padding:0 16px 14px"><div style="position:relative;border:1px solid var(--line);border-radius:8px;height:52px;display:flex;align-items:center;padding:0 6px 0 12px"><label style="position:absolute;top:-9px;left:10px;background:var(--dlg);padding:0 5px;font-size:12px;color:var(--muted)">Ask for a query or a change</label><span class="ph" style="flex:1;font-size:14px;white-space:nowrap;overflow:hidden">Only customers with an order</span><span class="iconbtn" style="color:var(--primary);flex:none">${ic('send')}</span></div>
    <div class="xs muted" style="margin-top:8px;line-height:1.45">AI sees table and column names of the connection, never the data. It can only write a SELECT, and nothing is stored until you save.</div></div>
</div>`;
