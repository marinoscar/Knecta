// Parts of the metric editor, shared by mocks 07 and 08.
const formula = `<span class="fn">COUNT</span>(<span class="fn">DISTINCT</span> returns.order_id) * <span class="nu">1.0</span>
  / <span class="fn">NULLIF</span>(<span class="fn">COUNT</span>(<span class="fn">DISTINCT</span> orders.order_id), <span class="nu">0</span>)`;
const checks = [
  ['Formula parses', 'Read as ANSI SQL.'],
  ['Columns exist', 'returns.order_id and orders.order_id are fields of the model.'],
  ['Join path declared', 'returns to orders, by the relationship returns_to_orders.'],
  ['Not a duplicate', 'No other metric has this name or this formula.'],
  ['Dry run on the warehouse', 'Ran read-only in 0.4 s. The result is not shown.'],
];
const checkList = (short) => checks.map(([t, d]) => `<div class="chk">${ic('ok')}<div><b>${t}</b>${short ? '' : `<div class="d">${d}</div>`}</div><span class="o">Passed</span></div>`).join('');
const aiNote = `<div class="ainote">${ic('spark')}<span><b>Drafted by AI.</b> Read it before you save. Nothing is stored until you press Save.</span></div>`;
