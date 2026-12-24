// A 2,000-table ontology for the Physical view (#698): the overview, one
// dataset at a time and the search, as the API answers them. Built in code
// from a fixed seed, so every run draws the same graph.
const AREAS = [
  ['well', 'Well'], ['equipment', 'Equipment'], ['work_order', 'Work order'], ['crew', 'Crew'], ['facility', 'Facility'], ['pipeline', 'Pipeline'], ['permit', 'Permit'],
  ['contract', 'Contract'], ['supplier', 'Supplier'], ['invoice', 'Invoice'], ['production', 'Production'], ['inspection', 'Inspection'], ['incident', 'Incident'],
  ['royalty', 'Royalty'], ['lease', 'Lease'], ['tank', 'Tank'], ['meter', 'Meter'], ['compressor', 'Compressor'], ['pump', 'Pump'], ['sensor', 'Sensor'],
];
const KINDS = [
  ['', ''], ['history', 'history'], ['status', 'status'], ['line', 'lines'], ['cost', 'costs'], ['document', 'documents'], ['type', 'types'], ['event', 'events'], ['reading', 'readings'], ['budget', 'budgets'],
];
const SITES = [['', ''], ['north', 'North'], ['south', 'South'], ['east', 'East'], ['west', 'West'], ['coastal', 'Coastal'], ['inland', 'Inland'], ['delta', 'Delta'], ['basin', 'Basin'], ['ridge', 'Ridge']];

const datasets = [];
const index = new Map();
for (const [s, site] of SITES) {
  for (const [a, area] of AREAS) {
    for (const [k, kind] of KINDS) {
      const name = [s, a, k].filter(Boolean).join('_');
      index.set(name, datasets.length);
      datasets.push({ name, label: [area, kind].filter(Boolean).join(' ') + (site ? `, ${site}` : ''), fieldCount: 6 + ((datasets.length * 7) % 31) });
    }
  }
}
const relationships = [];
const join = (from, to) => relationships.push({ name: `${from}_to_${to}`, from: index.get(from), to: index.get(to) });
for (const [s] of SITES) {
  const at = (...parts) => [s, ...parts].filter(Boolean).join('_');
  AREAS.forEach(([a], i) => {
    for (const [k] of KINDS.slice(1)) join(at(a, k), at(a));
    if (i > 0) join(at(a), at(AREAS[(i - 1) >> 1][0]));
    if (s) join(at(a), a);
  });
}
// The hub the view opens on: work orders point at what they are done on.
for (const a of ['equipment', 'crew', 'facility', 'permit', 'contract', 'supplier']) join('work_order', a);
const metrics = [
  ['open_work_orders', 'Open work orders', ['work_order']], ['overdue_work_orders', 'Overdue work orders', ['work_order']], ['cost_per_work_order', 'Cost per work order', ['work_order', 'work_order_cost']],
  ['mean_time_to_repair', 'Mean time to repair', ['work_order', 'equipment']], ['daily_production', 'Daily production', ['production']], ['incident_rate', 'Incident rate', ['incident', 'crew']],
].map(([name, label, uses]) => ({ name, label, datasets: uses.map((u) => index.get(u)) }));

const OVERVIEW = {
  ontologyId: 'o-9', datasets, relationships, metrics,
  totals: { datasets: datasets.length, fields: datasets.reduce((n, d) => n + d.fieldCount, 0), relationships: relationships.length, metrics: metrics.length },
  truncated: false,
};
const FIELDS = ['status', 'opened_at', 'closed_at', 'priority', 'cost', 'currency', 'site_code', 'created_by', 'description', 'category', 'region', 'updated_at'];

const node = (i) => ({ id: `e-${i}`, label: 'Dataset', name: datasets[i].name, properties: { name: datasets[i].name, label: datasets[i].label, source: `OPERATIONS.PUBLIC.${datasets[i].name.toUpperCase()}` } });

function detail(name) {
  const i = index.get(name);
  if (i === undefined) return undefined;
  const key = `${name}_id`;
  const mine = relationships.map((r, n) => ({ ...r, n })).filter((r) => r.from === i || r.to === i);
  const used = metrics.filter((m) => m.datasets.includes(i));
  const fields = [key, ...FIELDS].slice(0, datasets[i].fieldCount);
  return {
    dataset: {
      ...node(i),
      properties: {
        ...node(i).properties, primaryKey: JSON.stringify([key]), description: `One row per ${datasets[i].label.toLowerCase()}, as entered by the field crews.`,
        yaml: `name: ${name}\nsource: OPERATIONS.PUBLIC.${name.toUpperCase()}\nprimary_key:\n  - ${key}\nfields:\n${fields.map((f) => `  - name: ${f}\n    expression: ${f}`).join('\n')}\n`,
      },
    },
    fields: fields.map((f) => ({ id: `e-${i}-${f}`, label: 'Field', name: f, properties: { name: f, datasetName: name, expression: f, label: f === key ? '' : f.replaceAll('_', ' '), isTime: /_at$/.test(f) } })),
    relationships: mine.map((r) => {
      const column = `${datasets[r.to].name}_id`;
      return { id: `e-r-${r.n}`, source: `e-${r.from}`, target: `e-${r.to}`, type: 'RELATES_TO', properties: { name: r.name, fromColumns: JSON.stringify([column]), toColumns: JSON.stringify([column]) } };
    }),
    related: mine.map((r) => node(r.from === i ? r.to : r.from)),
    metrics: used.map((m) => ({ id: `e-m-${m.name}`, label: 'Metric', name: m.name, properties: { label: m.label, expressions: JSON.stringify({ ANSI_SQL: `COUNT(${name}.${key})` }) } })),
    metricEdges: used.map((m) => ({ id: `e-u-${m.name}`, source: `e-m-${m.name}`, target: `e-${i}`, type: 'USES', properties: {} })),
    truncated: false,
  };
}

function search(q, limit) {
  const text = q.toLowerCase();
  const hit = (...words) => words.some((w) => w.toLowerCase().includes(text));
  const items = [
    ...datasets.filter((d) => hit(d.name, d.label)).slice(0, 5).map((d) => ({ type: 'dataset', name: d.name, label: d.label, dataset: d.name })),
    ...metrics.filter((m) => hit(m.name, m.label)).map((m) => ({ type: 'metric', name: m.name, label: m.label, dataset: null, datasets: m.datasets.map((i) => datasets[i].name) })),
    ...FIELDS.filter((f) => hit(f)).map((f) => ({ type: 'field', name: f, label: f.replaceAll('_', ' '), dataset: 'work_order' })),
  ];
  return { items: items.slice(0, limit), truncated: datasets.filter((d) => hit(d.name, d.label)).length > 5 };
}

/** The answer to a GET under /api/ontologies/o-9, or undefined. */
export function largeGraphRespond(method, path) {
  if (method !== 'GET' || !/^\/api\/ontologies\/o-9(\/|\?|$)/.test(path)) return undefined;
  const [p, query] = path.replace('/api/ontologies/o-9', '').split('?');
  const q = new URLSearchParams(query ?? '');
  if (p === '') {
    return {
      id: 'o-9', name: 'Field operations graph', description: 'Every table of the operations warehouse', semanticModelId: 'm-2', semanticModel: { name: 'Field operations', status: 'ready' },
      status: 'ready', dataAgentEnabled: true, nodeCount: datasets.length + OVERVIEW.totals.fields + metrics.length, relationshipCount: relationships.length + OVERVIEW.totals.fields, errorMessage: null,
      createdByUserId: 'u-1', createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z',
    };
  }
  if (p === '/graph/overview') return OVERVIEW;
  if (p === '/graph/search') return search(q.get('q') ?? '', Number(q.get('limit') ?? 20));
  const m = p.match(/^\/graph\/datasets\/([^/]+)$/);
  return m ? detail(decodeURIComponent(m[1])) : undefined;
}
