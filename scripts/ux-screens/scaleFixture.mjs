// BO.12 screenshots: a generated "Upstream operations" business layer of 412
// concepts in 12 domains (the size of the mocks), answering the slice and
// search endpoints the way the API does (shapes of
// apps/web/src/services/businessOntology.ts). Deterministic: the same
// requests give the same pictures.

const DOMAINS = [
  ['Wells', 58, ['Well', 'Wellbore', 'Completion', 'Wellhead', 'Casing String', 'Perforation', 'Well Test', 'Wellbore Survey', 'Producing Well', 'Injection Well', 'Observation Well']],
  ['Production', 52, ['Production Volume', 'Allocation', 'Product', 'Meter Reading', 'Flow Line', 'Production Day', 'Downtime Event', 'Separator Test']],
  ['Drilling', 46, ['Drilling Job', 'Rig', 'Bit Run', 'Mud Program', 'Drilling Report', 'Casing Job', 'Directional Plan']],
  ['Equipment', 44, ['Equipment', 'Pump', 'Compressor', 'Rotating Equipment', 'Subsea Tree', 'Valve', 'Sensor', 'Motor']],
  ['Facilities', 38, ['Facility', 'Processing Plant', 'Storage Tank', 'Pipeline', 'Platform', 'Gathering Station']],
  ['Maintenance', 36, ['Work Order', 'Inspection', 'Maintenance Plan', 'Failure Report', 'Spare Part', 'Task List']],
  ['Reservoir', 34, ['Reservoir', 'Producing Zone', 'Field', 'Formation', 'Core Sample', 'Pressure Survey']],
  ['Finance', 28, ['Cost Centre', 'Invoice', 'Budget Line', 'Revenue Source', 'Royalty Payment', 'Purchase Price']],
  ['HSE', 24, ['Incident', 'Permit to Work', 'Safety Observation', 'Emission Reading', 'Spill Report']],
  ['Land and leases', 22, ['Lease', 'Land Parcel', 'Mineral Right', 'Lease Agreement', 'Surface Owner']],
  ['Supply chain', 18, ['Purchase Order', 'Supplier', 'Shipment', 'Warehouse', 'Material']],
  ['People', 12, ['Crew', 'Operator', 'Employee', 'Contractor', 'Shift']],
];

const SUFFIXES = ['Record', 'Plan', 'Report', 'Event', 'Reading', 'Schedule', 'Class', 'Log', 'Status', 'Estimate', 'Forecast', 'Review'];

const MEANINGS = {
  Well: 'A hole drilled to produce oil or gas, or to inject water',
  Wellbore: 'One drilled path of a well',
  Completion: 'How a well is made to flow',
  'Production Volume': 'What a well produced in a period, by product',
  Allocation: 'Share of a volume assigned to each well',
  Reservoir: 'Rock body that holds oil or gas',
  'Producing Zone': 'Rock that gives up fluid to a completion',
  Field: 'An area that holds reservoirs',
  Lease: 'The right to drill on land',
  Operator: 'The company running a well',
  'Drilling Job': 'One campaign to drill a well',
  Facility: 'A site that treats or stores production',
  Pump: 'Equipment that moves fluid',
  'Work Order': 'A request to repair or inspect equipment',
  Incident: 'An unplanned safety event',
  Equipment: 'A physical asset installed at a site',
  Product: 'Oil, gas and water',
  Crew: 'People working one shift on a site',
  'Wellbore Survey': 'Measured path of a wellbore',
  'Cost Centre': 'Where costs are collected and reported',
  'Purchase Order': 'An order for goods from a supplier',
};

const STATUS_CYCLE = ['mapped', 'mapped', 'mapped', 'partial', 'mapped', 'mapped', 'conflicting', 'mapped', 'none', 'mapped'];

function build() {
  const concepts = [];
  DOMAINS.forEach(([domain, size, names], d) => {
    const base = names[0];
    const all = [...names];
    for (let k = 0; all.length < size; k += 1) {
      const name = `${names[k % names.length]} ${SUFFIXES[Math.floor(k / names.length) % SUFFIXES.length]}`;
      if (!all.includes(name)) all.push(name);
    }
    all.slice(0, size).forEach((name, i) => {
      const n = concepts.length;
      concepts.push({
        name: name.replace(/\s+/g, ''),
        displayName: name,
        domain,
        domainIndex: d,
        hub: i === 0,
        summary: MEANINGS[name] ?? `${name} in ${domain.toLowerCase()}: recorded per ${base.toLowerCase()}`,
        status: n % 23 === 0 ? null : STATUS_CYCLE[n % STATUS_CYCLE.length],
        calculated: n % 23 === 0,
        attributeCount: 4 + (n % 19),
      });
    });
  });
  const idx = new Map(concepts.map((c, i) => [c.name, i]));
  const links = [];
  const add = (a, b, verb) => {
    if (a !== b) links.push({ a, b, verb });
  };
  // Inside a domain: a star around the hub plus a few chains; every 17th concept stays unconnected.
  const start = [];
  let off = 0;
  for (const [, size] of DOMAINS) {
    start.push(off);
    off += size;
  }
  concepts.forEach((c, i) => {
    if (i % 17 === 5) return;
    const hub = start[c.domainIndex];
    if (i !== hub) add(i, hub, i % 3 === 0 ? 'belongs to' : i % 3 === 1 ? 'is recorded for' : 'describes');
    if (i % 4 === 0 && i + 1 < concepts.length && concepts[i + 1].domainIndex === c.domainIndex && (i + 1) % 17 !== 5) add(i, i + 1, 'feeds');
  });
  // Between domains, as in the mock.
  const pairs = [
    ['Wells', 'Reservoir', 21], ['Wells', 'Land and leases', 9], ['Wells', 'Drilling', 26], ['Wells', 'Production', 32],
    ['Wells', 'Equipment', 13], ['Production', 'Facilities', 19], ['Production', 'People', 5], ['Production', 'Finance', 13],
    ['Drilling', 'Finance', 7], ['Equipment', 'Facilities', 23], ['Equipment', 'Maintenance', 29], ['Facilities', 'HSE', 8],
    ['People', 'HSE', 4], ['Maintenance', 'Supply chain', 11],
  ];
  const members = (name) => concepts.map((c, i) => [c, i]).filter(([c, i]) => c.domain === name && i % 17 !== 5).map(([, i]) => i);
  for (const [from, to, count] of pairs) {
    const a = members(from);
    const b = members(to);
    for (let k = 0; k < count; k += 1) add(a[(k * 7) % a.length], b[(k * 5) % b.length], 'is linked to');
  }
  // Named links around Well, as in the search mock.
  const named = [['Well', 'Field', 'belongs to'], ['Well', 'Lease', 'sits on'], ['Well', 'Operator', 'is run by'], ['Well', 'Wellbore', 'has'], ['Well', 'Completion', 'is completed by'], ['Well', 'ProductionVolume', 'produces'], ['Wellbore', 'WellboreSurvey', 'is measured by'], ['Completion', 'Equipment', 'uses'], ['ProductionVolume', 'Product', 'is measured for'], ['Completion', 'ProducingZone', 'drains']];
  for (const [a, b, verb] of named) add(idx.get(a), idx.get(b), verb);

  const degree = concepts.map(() => 0);
  for (const l of links) {
    degree[l.a] += 1;
    degree[l.b] += 1;
  }
  // "Kind of": seven roots, a parent for most concepts, two concepts with two parents.
  const roots = { Asset: ['Wells', 'Equipment', 'Facilities'], Activity: ['Drilling', 'Maintenance'], Measurement: ['Production'], Place: ['Reservoir', 'Land and leases'], Party: ['People', 'Supply chain'], Agreement: ['Finance'], Event: ['HSE'] };
  const kinds = Object.keys(roots);
  concepts.forEach((c) => {
    const root = kinds.find((k) => roots[k].includes(c.domain));
    c.parents = c.hub ? [root] : [concepts[start[c.domainIndex]].name];
  });
  const set = (name, parents) => {
    concepts[idx.get(name)].parents = parents;
  };
  set('ProducingWell', ['Well', 'RevenueSource']);
  set('SubseaTree', ['Equipment', 'Wellhead']);
  set('RotatingEquipment', ['Equipment']);
  set('Pump', ['RotatingEquipment']);
  set('Compressor', ['RotatingEquipment']);
  set('RevenueSource', ['Agreement']);
  for (const k of kinds) {
    concepts.push({ name: k, displayName: k, domain: null, domainIndex: -1, summary: `Top kind: ${k.toLowerCase()}`, status: null, calculated: false, attributeCount: 2, parents: [], abstract: true });
    degree.push(0);
  }
  return { concepts, links, degree, idx: new Map(concepts.map((c, i) => [c.name, i])), kinds };
}

const S = build();
const ENTITY = S.concepts.filter((c) => !c.abstract);
const linkCount = (i) => S.links.filter((l) => l.a === i || l.b === i).length;
const kindOfChain = (c) => {
  const out = [];
  let cur = c.parents[0];
  while (cur && out.length < 6) {
    out.push(cur);
    cur = S.concepts[S.idx.get(cur)]?.parents[0];
  }
  return out;
};
const row = (c) => {
  const i = S.idx.get(c.name);
  return {
    name: c.name,
    type: 'entity',
    displayName: c.displayName,
    domain: c.domain,
    kindOf: kindOfChain(c),
    summary: c.summary,
    linkCount: linkCount(i),
    attributeCount: c.attributeCount,
    degree: S.degree[i] + c.parents.length,
    status: c.calculated ? null : c.status,
    statusReason: null,
    calculated: c.calculated,
  };
};

export const SCALE_MODEL = {
  ontologyId: 'o-2', exists: true, name: 'Upstream operations', description: null, specVersion: '0.3.0.dev0', version: 12,
  counts: { concepts: 2800, entityTypes: ENTITY.length, valueTypes: 40, relationships: 640, mappings: 380 }, updatedAt: null,
};

function summary() {
  const domains = DOMAINS.map(([name]) => ({ name, concepts: 0, attention: { none: 0, partial: 0, conflicting: 0 } }));
  const status = { mapped: 0, partial: 0, conflicting: 0, none: 0 };
  for (const c of ENTITY) {
    const d = domains[c.domainIndex];
    d.concepts += 1;
    if (!c.calculated && c.status) {
      status[c.status] += 1;
      if (c.status !== 'mapped') d.attention[c.status] += 1;
    }
  }
  // As in the mock: most domains are healthy; two need attention.
  for (const d of domains) if (!['Production', 'Maintenance'].includes(d.name)) d.attention = { none: 0, partial: 0, conflicting: 0 };
  domains.find((d) => d.name === 'Production').attention = { none: 4, partial: 0, conflicting: 0 };
  domains.find((d) => d.name === 'Maintenance').attention = { none: 0, partial: 0, conflicting: 2 };
  const pairs = new Map();
  for (const l of S.links) {
    const a = S.concepts[l.a].domain;
    const b = S.concepts[l.b].domain;
    if (a === b) continue;
    const key = a < b ? `${a}|${b}` : `${b}|${a}`;
    pairs.set(key, (pairs.get(key) ?? 0) + 1);
  }
  return {
    concepts: ENTITY.length,
    valueTypes: 40,
    attributes: 1748,
    links: S.links.length,
    domains,
    domainLinks: [...pairs.entries()].map(([k, count]) => ({ from: k.split('|')[0], to: k.split('|')[1], count })),
    status,
    notConnected: ENTITY.filter((c) => linkCount(S.idx.get(c.name)) === 0).length,
    calculated: ENTITY.filter((c) => c.calculated).length,
  };
}

function overview() {
  const sorted = [...ENTITY].sort((a, b) => a.name.localeCompare(b.name));
  const pos = new Map(sorted.map((c, i) => [c.name, i]));
  const codes = { none: 0, partial: 1, conflicting: 2, mapped: 3 };
  return {
    names: sorted.map((c) => c.displayName),
    domain: sorted.map((c) => c.domainIndex),
    degree: sorted.map((c) => S.degree[S.idx.get(c.name)]),
    status: sorted.map((c) => (c.calculated || !c.status ? -1 : codes[c.status])),
    domains: DOMAINS.map(([n]) => n),
    links: S.links.flatMap((l) => [pos.get(S.concepts[l.a].name), pos.get(S.concepts[l.b].name)]),
  };
}

// #512: the first attributes of the concepts a card view names (`GET /business/attributes?concept=...`,
// at most 8 each, identifiers first). The overview names concepts by display name here.
const ATTRIBUTE_POOL = [
  ['name', 'Text'], ['status', 'Status Code'], ['start date', 'Date'], ['end date', 'Date'], ['description', 'Text'], ['owner', 'Party Name'],
  ['region', 'Region Code'], ['cost', 'Money'], ['quantity', 'Quantity'], ['category', 'Category Code'], ['depth', 'Length'], ['pressure', 'Pressure'],
  ['recorded at', 'Timestamp'], ['source system', 'Text'], ['comment', null],
];
function attributes(q) {
  const items = [];
  for (const asked of q.getAll('concept').slice(0, 100)) {
    const c = ENTITY.find((x) => x.displayName === asked || x.name === asked);
    if (!c) continue;
    const n = S.idx.get(c.name);
    const total = c.attributeCount;
    const all = [{ name: `${c.displayName.toLowerCase()} id`, valueType: 'Identifier', identifier: true }];
    if (n % 5 === 0) all.push({ name: 'site code', valueType: 'Site Code', identifier: true });
    for (let k = 0; all.length < total; k += 1) {
      const [name, valueType] = ATTRIBUTE_POOL[(n + k * 3) % ATTRIBUTE_POOL.length];
      if (!all.some((x) => x.name === name)) all.push({ name, valueType, identifier: false });
      if (k > 60) break;
    }
    items.push({ concept: asked, total, attributes: all.slice(0, 8) });
  }
  return { items, layerVersion: SCALE_MODEL.version };
}

function list(q) {
  let items = ENTITY.map(row);
  const text = (q.get('q') ?? '').toLowerCase();
  if (text) items = items.filter((r) => r.name.toLowerCase().includes(text) || (r.displayName ?? '').toLowerCase().includes(text));
  if (q.get('domain')) items = items.filter((r) => (r.domain ?? 'Unassigned') === q.get('domain'));
  if (q.get('connected') === 'false') items = items.filter((r) => r.linkCount === 0);
  if (q.get('calculated') === 'true') items = items.filter((r) => r.calculated);
  if (q.get('status')) {
    const want = q.get('status').split(',');
    items = items.filter((r) => r.status && want.includes(r.status));
  }
  if (q.get('kindOf')) items = items.filter((r) => r.kindOf.includes(q.get('kindOf')));
  if (q.get('sort') === 'degree') items.sort((a, b) => b.degree - a.degree || a.name.localeCompare(b.name));
  else items.sort((a, b) => a.displayName.localeCompare(b.displayName));
  const pageSize = Number(q.get('pageSize') ?? 50);
  const page = Number(q.get('page') ?? 1);
  return { items: items.slice((page - 1) * pageSize, page * pageSize), total: items.length, page, pageSize, totalPages: Math.max(1, Math.ceil(items.length / pageSize)) };
}

function neighbourhood(name, q) {
  const start = S.idx.get(name) ?? S.idx.get('Well');
  const limit = Number(q.get('limit') ?? 60);
  const depth = Number(q.get('depth') ?? 1);
  const dist = new Map([[start, 0]]);
  let frontier = [start];
  for (let d = 1; d <= depth; d += 1) {
    const next = [];
    for (const i of frontier) {
      for (const l of S.links) {
        const j = l.a === i ? l.b : l.b === i ? l.a : -1;
        if (j >= 0 && !dist.has(j)) {
          dist.set(j, d);
          next.push(j);
        }
      }
    }
    frontier = next;
  }
  // Nearest first; among them the concepts with a written meaning, so the picture reads like the mock.
  const described = (i) => (MEANINGS[S.concepts[i].displayName] ? 1 : 0);
  const all = [...dist.keys()].sort((a, b) => dist.get(a) - dist.get(b) || described(b) - described(a) || a - b);
  const cap = name === 'Well' && depth === 1 ? Math.min(limit, 10) : limit;
  const kept = all.slice(0, cap);
  const keep = new Set(kept);
  return {
    center: S.concepts[start].name,
    concepts: kept.map((i) => ({ ...row(S.concepts[i]), depth: dist.get(i), sources: [], flags: [], attributes: [] })),
    relationships: S.links
      .map((l, k) => ({ l, k }))
      .filter(({ l }) => keep.has(l.a) && keep.has(l.b))
      .map(({ l }) => {
        const a = S.concepts[l.a].name;
        const b = S.concepts[l.b].name;
        return {
          key: `${a}.${l.verb.replace(/\s+/g, '_')}_${b}`,
          kind: 'link', verbalizes: [`{${a}} ${l.verb} {${b}}`], multiplicity: 'ManyToOne', calculated: false,
          status: S.concepts[l.b].status === 'none' ? 'none' : 'mapped',
          roles: [{ concept: a, roleName: null, position: 0 }, { concept: b, roleName: null, position: 1 }],
        };
      }),
    groups: [],
    truncated: all.length > kept.length,
    total: all.length,
  };
}

function hierarchy(parent) {
  const rows = S.concepts
    .filter((c) => (parent ? c.parents.includes(parent) : c.abstract))
    .map((c) => {
      const children = S.concepts.filter((x) => x.parents.includes(c.name));
      const descendants = (n, seen = new Set()) => {
        for (const x of S.concepts) if (x.parents.includes(n) && !seen.has(x.name)) { seen.add(x.name); descendants(x.name, seen); }
        return seen.size;
      };
      return { name: c.name, displayName: c.displayName, children: children.length, descendants: descendants(c.name), parents: c.parents };
    });
  return rows;
}

const SEARCH = {
  mode: 'hybrid',
  tookMs: 84,
  results: [
    { type: 'concept', key: 'Well', title: 'Well', subtitle: 'Entity · Wells', snippet: 'A hole drilled to produce oil or gas', score: 1, matchedBy: 'meaning', concept: 'Well' },
    { type: 'concept', key: 'ProductionVolume', title: 'Production Volume', subtitle: 'Entity · Production', snippet: 'What a well produced in a period', score: 0.93, matchedBy: 'meaning', concept: 'ProductionVolume' },
    { type: 'concept', key: 'Completion', title: 'Completion', subtitle: 'Entity · Wells', snippet: 'How a well is made to flow', score: 0.74, matchedBy: 'meaning', concept: 'Completion' },
    { type: 'concept', key: 'ProducingZone', title: 'Producing Zone', subtitle: 'Entity · Reservoir', snippet: 'Rock that gives up fluid', score: 0.61, matchedBy: 'meaning', concept: 'ProducingZone' },
    { type: 'relationship', key: 'Well.produces_ProductionVolume', title: 'Well produces Production Volume', subtitle: 'Well · Produces', snippet: null, score: 0.9, matchedBy: 'sentence', concept: 'Well' },
    { type: 'relationship', key: 'Completion.drains_ProducingZone', title: 'Completion drains Producing Zone', subtitle: 'Completion · Drains', snippet: null, score: 0.7, matchedBy: 'sentence', concept: 'Completion' },
    { type: 'kpi', key: 'Daily oil production', title: 'Daily oil production', subtitle: 'KPI', snippet: 'Measured on Production Volume', score: 0.82, matchedBy: 'meaning', concept: 'ProductionVolume' },
    { type: 'kpi', key: 'Well uptime', title: 'Well uptime', subtitle: 'KPI', snippet: 'Measured on Well', score: 0.55, matchedBy: 'synonym', concept: 'Well' },
    { type: 'rule', key: 'ProductionVolume#1', title: 'Shut-in wells report zero volume', subtitle: 'Rule of Production Volume', snippet: null, score: 0.5, matchedBy: 'sentence', concept: 'ProductionVolume' },
  ],
};

// SMQ.21: the domains of the layer (`GET /business/domains`, name order) and what the domain writes answer.
function domainList() {
  return summary().domains.map((d) => ({ name: d.name, concepts: d.concepts })).sort((a, b) => (a.name < b.name ? -1 : 1));
}
const SCALE_DOMAINS = () => ({ layerVersion: SCALE_MODEL.version, domains: domainList(), unassigned: 0 });

// `POST /business/domains/suggest` (invented): some concepts take the domain of their dataset in the semantic
// model, the AI places the rest, one into a domain that does not exist yet. Two already have a domain, so the
// review lists them unticked. Nothing is saved.
const sg = (concept, displayName, currentDomain, domain, source, reason, newDomain = false) => ({ concept, displayName, currentDomain, domain, reason, source, newDomain });
export const SCALE_DOMAIN_SUGGESTION = {
  layerVersion: SCALE_MODEL.version,
  suggestions: [
    sg('WellTestRecord', 'Well Test Record', null, 'Wells', 'semantic_model', null),
    sg('WellboreSurveyLog', 'Wellbore Survey Log', null, 'Wells', 'semantic_model', null),
    sg('CasingInspection', 'Casing Inspection', 'Maintenance', 'Wells', 'ai', 'It describes the condition of a casing string, which is part of a well.'),
    sg('FlowLineReading', 'Flow Line Reading', null, 'Production', 'semantic_model', null),
    sg('DowntimeEstimate', 'Downtime Estimate', null, 'Production', 'ai', 'It estimates the volume lost while a well is shut in.'),
    sg('EmissionPermit', 'Emission Permit', null, 'Environment', 'ai', 'A permit that limits what a facility may release to the air.', true),
    sg('FlareVolume', 'Flare Volume', null, 'Environment', 'ai', 'Gas burned at a facility, reported to the regulator.', true),
    sg('SpillReport', 'Spill Report', 'HSE', 'Environment', 'ai', 'It records a release to soil or water.', true),
    sg('RoyaltyStatement', 'Royalty Statement', null, 'Finance', 'semantic_model', null),
  ],
  unassigned: ['LegacyCode', 'ImportBatch'],
  domains: [
    { name: 'Wells', existing: true, concepts: 3 },
    { name: 'Production', existing: true, concepts: 2 },
    { name: 'Environment', existing: false, concepts: 3 },
    { name: 'Finance', existing: true, concepts: 1 },
  ],
  report: { fromModel: 4, fromAi: 5, dropped: 0, truncated: true, remaining: 12 },
  usage: { promptTokens: 6400, completionTokens: 780 },
};

/** The answer to a write under /ontologies/o-2/business/domains (or the seed's `fill_domains`), or undefined. */
export function scaleWrite(p) {
  const rest = p.replace(/^\/ontologies\/[^/]+\/business/, '');
  if (rest === '/domains/suggest') return SCALE_DOMAIN_SUGGESTION;
  if (/^\/domains\/(assign|rename|remove)$/.test(rest)) return { layerVersion: SCALE_MODEL.version + 1, changed: 3, domains: domainList() };
  if (rest === '/seed') return { mode: 'fill_domains', dryRun: false, filled: 96, alreadyAssigned: 304, noDatasetDomain: 12, layerVersion: SCALE_MODEL.version + 1 };
  return undefined;
}

/** The answer to a GET under /ontologies/o-2/business, or undefined. */
export function scaleRespond(p, q) {
  const rest = p.replace(/^\/ontologies\/o-2\/business/, '');
  if (rest === '') return SCALE_MODEL;
  if (rest === '/summary') return summary();
  if (rest === '/domains') return SCALE_DOMAINS();
  if (rest === '/overview') return overview();
  if (rest === '/attributes') return attributes(q);
  if (rest === '/concepts') return list(q);
  if (rest === '/hierarchy') return hierarchy(q.get('parent'));
  if (rest === '/search') return SEARCH;
  let m = rest.match(/^\/concepts\/([^/]+)\/neighbourhood$/);
  if (m) return neighbourhood(decodeURIComponent(m[1]), q);
  m = rest.match(/^\/concepts\/([^/]+)$/);
  if (m) {
    const c = S.concepts[S.idx.get(decodeURIComponent(m[1]))];
    if (c) return { ...row(c), synonyms: [], document: { name: c.name, description: c.summary } };
  }
  return undefined;
}

// #699: the same layer as if it were above the API's safety limit (invented totals): only value types
// and links are missing, so the 412 concepts of the overview stay whole.
const OVER_LIMIT = { layerTruncated: true, layerTotals: { concepts: 131412, entityConcepts: ENTITY.length, relationships: 268300 } };

/** A shot's `respond`: the slices of o-2 with the layer fields; undefined leaves the answer to the other fixtures. */
export function overLimitRespond(method, path) {
  const url = new URL(path.replace(/^\/api/, ''), 'http://localhost');
  if (method !== 'GET' || !url.pathname.startsWith('/ontologies/o-2/business/')) return undefined;
  const body = scaleRespond(url.pathname, url.searchParams);
  if (!body || Array.isArray(body)) return body;
  if (url.pathname.endsWith('/overview')) return { ...body, ...OVER_LIMIT, linksTruncated: true, linkTotal: body.links.length + 118 };
  // The list counts the part that is loaded.
  if (url.pathname.endsWith('/concepts')) return { ...body, ...OVER_LIMIT, total: 100000 };
  if (url.pathname.endsWith('/summary')) return { ...body, ...OVER_LIMIT, valueTypes: 131000 };
  return body;
}
