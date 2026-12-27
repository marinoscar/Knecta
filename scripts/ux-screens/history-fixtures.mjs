// Fixtures of the change history (epic #1146: #1173 to #1175) for web.mjs.
//
// The versions of mock 01 (docs/ux/mocks/change-history/) on the model m-1.
// Shapes follow apps/web/src/services/changeHistory.ts, as the API returns. The people and names are invented.
const PEOPLE = [
  { id: 'u-andres', displayName: 'Andrés Morales' },
  { id: 'u-javier', displayName: 'Javier Castillo' },
  { id: 'u-lucia', displayName: 'Lucía Fernández' },
  { id: 'u-maria', displayName: 'María López' },
];
const [ANDRES, JAVIER, LUCIA, MARIA] = PEOPLE;
const DAY = 60 * 24;

const of = (c) => ({ added: 0, changed: 0, removed: 0, affected: 0, ...c });
const label = (kind, key, ...fields) => ({ kind, key, fields });

export function historyFixtures({ ago, me, model }) {
  const version = (number, minutes, actor, action, v) => {
    const counts = Object.fromEntries(Object.entries(v.counts ?? {}).map(([kind, c]) => [kind, of(c)]));
    return {
      version: number, action, createdAt: ago(minutes), actor, labels: [], reason: null, fileName: null, restoredFromVersion: null,
      current: false, pin: null, marks: [], untrackedBefore: false, detailOmitted: false,
      ...v, counts, elementCount: Object.values(counts).reduce((n, c) => n + c.added + c.changed + c.removed, 0),
    };
  };

  const versions = [
    version(48, 180, JAVIER, 'element_edited', { current: true, labels: [label('metric', 'net_revenue', 'expression', 'description')], counts: { metric: { changed: 1, affected: 1 } } }),
    version(47, DAY + 40, LUCIA, 'imported', { fileName: 'sales-model.yaml', labels: [label('dataset', 'returns'), label('metric', 'return_rate'), label('field', 'returns.reason')], counts: { dataset: { added: 1 }, metric: { added: 2 }, field: { added: 9, changed: 28, removed: 2 } } }),
    version(46, DAY + 440, MARIA, 'bulk_reviewed', { marks: ['before_import'], labels: [label('field', 'orders.channel', 'review_status'), label('field', 'orders.status', 'review_status'), label('field', 'orders.total_amount', 'review_status')], counts: { field: { changed: 6 } } }),
    version(45, DAY * 4, MARIA, 'regenerated', { labels: [label('dataset', 'customers', 'description')], counts: { dataset: { changed: 1 }, field: { changed: 8 } } }),
    version(44, DAY * 6, ANDRES, 'element_edited', {
      pin: { name: 'Before year-end remodel', by: ANDRES, at: ago(DAY * 5) }, labels: [label('metric', 'net_revenue', 'expression'), label('field', 'orders.total_amount', 'name')],
      counts: { metric: { changed: 3 }, field: { changed: 1 } },
    }),
    version(43, DAY * 7, ANDRES, 'element_added', { marks: ['ontology_build'], labels: [label('relationship', 'orders_to_stores')], counts: { relationship: { added: 1 } } }),
    version(42, DAY * 8, MARIA, 'restored', { restoredFromVersion: 38, reason: 'Finance still reports this one', labels: [label('metric', 'average_order_value', 'expression')], counts: { metric: { changed: 1 } } }),
    version(41, DAY * 11, null, 'maintenance', { labels: [label('field', 'orders.ordered_at', 'dimension')], counts: { field: { changed: 1 } }, untrackedBefore: true }),
  ];

  const page = (q) => {
    const search = (q.get('q') ?? '').toLowerCase();
    const items = versions.filter((v) => (!q.get('userId') || v.actor?.id === q.get('userId')) && v.labels.some((l) => l.key.toLowerCase().includes(search)) && !(q.get('type') === 'check'));
    const all = items.length === versions.length;
    if (q.get('pageSize') === '100') return { items, total: items.length, page: 1, pageSize: 100, totalPages: 1, currentVersion: 48, historyStartsAt: ago(DAY * 54), retentionDays: 365 };
    return { items, total: all ? 48 : items.length, page: 1, pageSize: 8, totalPages: all ? 6 : 1, currentVersion: 48, historyStartsAt: ago(DAY * 54), retentionDays: 365 };
  };

  const row = (over = {}) => ({ origin: 'ai', reviewStatus: 'accepted', checkStatus: 'passed', reasonCode: null, inModel: true, editedByUser: true, proposal: null, evidence: {}, decidedByUserId: null, decidedAt: null, ...over });
  const metric = (name, formula, description, synonyms, over) => ({ fragment: { name, expression: { dialects: [{ dialect: 'ANSI_SQL', expression: formula }] }, description, ai_context: { synonyms } }, row: row(over) });
  const SYNONYMS = ['net sales', 'revenue after discounts'];
  const NET = {
    now: metric('net_revenue', 'SUM(orders.total_amount - orders.discount)\n  FILTER (WHERE orders.status <> \'cancelled\')', 'Revenue after discounts, without cancelled orders.', SYNONYMS),
    before: metric('net_revenue', 'SUM(orders.total_amount - orders.discount)', 'Revenue after discounts.', SYNONYMS),
    pinned: metric('net_revenue', 'SUM(orders.total_amount)', 'Revenue after discounts.', ['net sales'], { checkStatus: 'warning', reasonCode: 'plain_aggregate' }),
  };
  const rate = (checkStatus) => metric('return_rate', 'COUNT(DISTINCT returns.order_id) * 1.0 / COUNT(DISTINCT orders.order_id)', 'Share of orders with a return.', ['returns share'], { checkStatus });
  const query = (joins) => ({
    fragment: {
      name: 'daily_sales', primary_key: ['store_id', 'sales_date'], description: 'Sales of each store and day.',
      source: [
        'SELECT o.store_id,', '       CAST(o.ordered_at AS DATE) AS sales_date,', '       COUNT(*) AS orders,', '       SUM(o.total_amount) AS total_amount,', '       SUM(o.discount) AS discount,',
        '       SUM(o.shipping) AS shipping,', '       SUM(o.tax) AS tax,', '       COUNT(DISTINCT o.customer_id) AS customers,', '       MIN(o.ordered_at) AS first_order,', '       MAX(o.ordered_at) AS last_order,',
        '       AVG(o.total_amount) AS average_order,', '       SUM(o.items) AS items', 'FROM sales.orders o', ...joins, 'GROUP BY o.store_id, CAST(o.ordered_at AS DATE)',
      ].join('\n'),
    },
    row: row(),
  });
  const element = (id, kind, key, fields, before, after, usedBy, over = {}) => ({
    lineageId: `l-${id}`, parentLineageId: null, elementId: `e-${id}`, kind, key, previousKey: null, change: before === null ? 'added' : after === null ? 'removed' : 'changed',
    fields, affectedOnly: false, before, after, usedBy: { verifiedQueries: 0, concepts: 0, metrics: 0, ...usedBy }, ...over,
  });
  const list = (items) => ({ items, total: items.length, page: 1, pageSize: 50, totalPages: 1 });
  const NET_USES = { verifiedQueries: 2, concepts: 1, metrics: 1 };
  const elementsOf = {
    48: [
      element('net', 'metric', 'net_revenue', ['expression', 'description'], NET.before, NET.now, NET_USES),
      element('rate', 'metric', 'return_rate', ['check_status'], rate('passed'), rate('not_checked'), { verifiedQueries: 1 }, { affectedOnly: true }),
    ],
    44: [
      element('net', 'metric', 'net_revenue', ['expression'], metric('net_revenue', 'SUM(orders.subtotal)', 'Revenue after discounts.', ['net sales']), NET.pinned, NET_USES),
    ],
  };
  const compared = [
    element('daily', 'dataset', 'daily_sales', ['source'], query([]), query(["WHERE o.status <> 'cancelled'"]), { verifiedQueries: null, concepts: 1, metrics: 2 }),
    element('net', 'metric', 'net_revenue', ['expression', 'description', 'synonyms', 'check_status'], NET.pinned, NET.now, NET_USES),
    element('rate', 'metric', 'return_rate', [], null, rate('not_checked'), {}),
    element('ship', 'metric', 'shipping_total', [], metric('shipping_total', 'SUM(orders.shipping)', 'What customers paid for shipping.', []), null, {}),
  ];
  const entry = (number, fields, after, over = {}) => {
    const { action, createdAt, actor } = versions.find((v) => v.version === number) ?? { action: 'generated', createdAt: ago(DAY * 54), actor: MARIA };
    return { version: number, action, createdAt, actor, key: 'net_revenue', previousKey: null, change: 'changed', fields, after, ...over };
  };
  const timeline = {
    lineageId: 'l-net', kind: 'metric', key: 'net_revenue', currentVersion: 48, exists: true, omittedVersions: [],
    ...list([
      entry(48, ['expression', 'description'], NET.now),
      entry(47, ['expression', 'synonyms', 'check_status'], NET.before),
      entry(44, ['expression'], NET.pinned),
      entry(1, [], metric('net_revenue', 'SUM(orders.subtotal)', 'Revenue after discounts.', ['net sales']), { change: 'added' }),
    ]),
  };
  const one = (number) => {
    const v = versions.find((x) => x.version === number);
    return v && elementsOf[number] ? { ...v, previousVersion: number - 1, restorableWhole: true, ...list(elementsOf[number]) } : undefined;
  };

  // #1175: previews and what follows a restore
  const SALES = { id: 'o-1', name: 'Sales', builtFromVersion: 43 };
  const QUERIES = ['What was net revenue last month?', 'Which stores sold the most this year?'].map((question, i) => ({ ontologyId: 'o-1', id: `q-${i + 1}`, question }));
  const impact = {
    check: { type: 'metric_dry_run', status: 'passed', reasonCode: null },
    dependents: [{ kind: 'metric', key: 'net_revenue_per_order', effect: 'check_reset' }],
    verifiedQueries: QUERIES, concepts: [{ ontologyId: 'o-1', name: 'Net revenue', effect: 'mapping_affected' }], ontologiesOutOfDate: [SALES],
    warnings: [{ code: 'plain_aggregate', message: 'This is a plain total of one column.' }],
  };
  const changes = [{ kind: 'metric', lineageId: 'l-net', parentLineageId: null, key: 'net_revenue', previousKey: null, change: 'changed', fields: ['expression', 'description', 'synonyms'], before: NET.now, after: NET.pinned }];
  const preview = { canRestore: true, refusals: [], fromVersion: 44, nextVersion: 49, changes, changesTotal: 1, impact };
  const refused = { ...preview, canRestore: false, refusals: [{ code: 'RESTORE_REFERENCE_MISSING', message: 'Missing', details: { missing: ['orders.discount'] } }] };
  const kinds = { dataset: [1, 0, 0], field: [9, 28, 2], metric: [2, 1, 0] };
  const wholeImpact = { ...impact, check: null, dependents: [], warnings: [{ code: 'CHECK_NOT_RUN', message: 'Nothing is checked', details: { fromVersion: 46 } }] };
  const whole = {
    canRestore: true, refusals: [], fromVersion: 46, nextVersion: 49, undone: versions.slice(0, 2), undoneTotal: 2, impact: wholeImpact,
    counts: Object.fromEntries(Object.entries(kinds).map(([k, [removed, changedBack, addedBack]]) => [k, { removed, changedBack, addedBack }])),
  };
  const restoredTimeline = { ...timeline, ...list([{ ...entry(48, changes[0].fields, NET.pinned), version: 49, action: 'restored', createdAt: ago(0) }, ...timeline.items]), currentVersion: 49 };

  /** The model at version 48, its history, and a person with a time zone in the profile. */
  const respond = (method, path) => {
    const [route, query] = path.split('?');
    if (method !== 'GET') return undefined;
    if (/\/auth\/me$/.test(route)) return { ...me, timeZone: 'America/Mexico_City' };
    if (/\/semantic-models\/m-1$/.test(route)) return { ...model(), modelVersion: 48 };
    if (/\/semantic-models\/m-1\/history\/authors$/.test(route)) return { items: PEOPLE };
    if (/\/semantic-models\/m-1\/history\/compare$/.test(route)) return { from: 44, to: 48, counts: { dataset: of({ changed: 1 }), metric: of({ added: 1, changed: 1, removed: 1 }) }, ...list(compared) };
    if (/\/semantic-models\/m-1\/history\/elements\/l-net$/.test(route)) return timeline;
    if (/\/semantic-models\/m-1\/history\/\d+$/.test(route)) return one(Number(route.split('/').pop()));
    if (/\/semantic-models\/m-1\/history$/.test(route)) return page(new URLSearchParams(query));
    return undefined;
  };

  /**
   * The same with restores: the first request of a preview is the dry run, the
   * next one the restore, after which the history has version 49. A new page starts again.
   */
  const restoring = ({ refuse = false } = {}) => {
    let previewed = false;
    let restored = false;
    return (method, path) => {
      const [route] = path.split('?');
      if (/\/auth\/me$/.test(route)) previewed = restored = false;
      if (method === 'POST' && /\/semantic-models\/m-1\/history\/\d+\/(elements\/l-net\/)?restore$/.test(route)) {
        const element = route.includes('/elements/');
        if (!previewed) {
          previewed = true;
          return element ? (refuse ? refused : preview) : whole;
        }
        restored = true;
        return element ? { version: 49, element: { lineageId: 'l-net', kind: 'metric', key: 'net_revenue' }, impact } : { version: 49, counts: whole.counts, impact: wholeImpact };
      }
      if (method === 'POST' && /\/verified-queries\/q-\d\/validate$/.test(route)) {
        const ok = route.includes('q-1');
        return { validation: { ok, error: ok ? null : 'It does not run' }, item: { id: ok ? 'q-1' : 'q-2', status: ok ? 'active' : 'disabled' } };
      }
      if (restored && /\/history\/elements\/l-net$/.test(route)) return restoredTimeline;
      return respond(method, path);
    };
  };

  return { respond, restoring };
}
