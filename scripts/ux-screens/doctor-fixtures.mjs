// Fixtures of the Ontology Doctor (epic #565, issues #576, #577 and #579) for web.mjs.
//
// The findings of mocks 1 and 2 (docs/ux/mocks/ontology-doctor/) on the sales
// ontology o-1. Shapes follow apps/web/src/services/ontologyDoctor.ts, and the
// counts and groups are computed from the findings, so the page is consistent
// with itself. Names, codes and counts only, as the API returns.
const SEVERITIES = ['breaking', 'degraded', 'inconclusive', 'info'];
const DOMAINS = { Customer: 'Sales', Order: 'Sales', Shipment: 'Logistics' };

const refs = (kind, keys) => keys.map((key) => ({ kind, key, name: key.split(/::|\./).pop() }));
const affects = (a = {}) => ({
  fields: refs('field', a.fields ?? []),
  relationships: refs('relationship', a.relationships ?? []),
  metrics: refs('metric', a.metrics ?? []),
  concepts: refs('concept', a.concepts ?? []),
  verifiedQueries: refs('verified_query', a.verifiedQueries ?? []),
  valueIndexFields: refs('field', a.valueIndexFields ?? []),
});
// The question texts the API resolves for the finding page.
const QUESTIONS = { 'vq-1': 'Revenue by region last quarter', 'vq-2': 'Top 10 customers by region', 'vq-3': 'Average order value by month' };
const SHIPMENT_FIELDS = ['id', 'order_id', 'carrier', 'shipped_at', 'delivered_at', 'status', ...Array.from({ length: 28 }, (_, i) => `leg_${i + 1}_location`)];
const option = (action, params = {}) => ({ action, params });
const treatment = (action, params = {}, alternatives = []) => ({ ...option(action, params), alternatives });

const QUICK_STEPS = ['loading', 'catalog', 'warehouse', 'semantic_model', 'business_ontology', 'verified_queries', 'saving'];
const FULL_STEPS = [...QUICK_STEPS.slice(0, -1), 'proving_relationships', 'dry_running_metrics', 'dry_running_verified_queries', 'saving'];
/** The steps of a check-up at `key` (#824), as `JobProgressView`; only the step it is at may have counts. */
const progressAt = (tier, key, { percent, startedAt, done = null, total = null, errorCode = null, finishedAt = null, startedBy = null }) => {
  const keys = tier === 'full' ? FULL_STEPS : QUICK_STEPS;
  const at = keys.indexOf(key);
  const here = errorCode ? 'failed' : 'running';
  return {
    kind: `check_up_${tier}`, status: here, percent, stepIndex: at + 1, stepCount: keys.length,
    steps: keys.map((k, i) => ({ key: k, state: i < at ? 'done' : i === at ? here : 'waiting', done: i === at ? done : null, total: i === at ? total : null, errorCode: i === at ? errorCode : null })),
    startedAt, finishedAt, updatedAt: finishedAt ?? startedAt, startedBy, errorCode, canCancel: !errorCode, canRetry: false,
  };
};
/** A person stopped it: the step it was at waits again. */
const cancelledAt = (view) => ({ ...view, status: 'cancelled', canCancel: false, steps: view.steps.map((s) => (s.state === 'running' ? { ...s, state: 'waiting' } : s)) });

export function doctorFixtures({ ago }) {
  const finding = (id, f) => ({
    id, fingerprint: `fp-${id}`, concepts: [], evidence: {}, causedBy: null, carriedFromRunId: null, carriedFromCheckedAt: null,
    firstSeenAt: ago(60 * 24 * 4), acknowledged: null, isNew: false, foldedCount: 0, ...f, affects: affects(f.affects),
  });

  const findings = [
    finding('f-1', {
      code: 'column_removed', severity: 'breaking', layer: 'warehouse', concepts: ['Customer'],
      subject: { kind: 'column', key: 'customers.region_code', dataset: 'customers', field: 'region_code', source: 'sales.customers' },
      evidence: { fields: ['region'], storedType: 'varchar(20)', renameCandidates: ['sales_region'] },
      affects: { fields: ['customers.region', 'customers.region_label'], relationships: ['customers_to_regions'], metrics: ['Revenue by region', 'Active customers'], concepts: ['Customer'], verifiedQueries: ['vq-1', 'vq-2'] },
      treatment: treatment('remap_field', { dataset: 'customers', field: 'region', toColumn: 'sales_region', dependents: '7' }, [option('remove_field', { dataset: 'customers', field: 'region', dependents: '7' })]),
    }),
    finding('f-2', {
      code: 'column_type_changed', severity: 'breaking', layer: 'warehouse', concepts: ['Order'],
      subject: { kind: 'column', key: 'orders.total_amount', dataset: 'orders', field: 'total_amount', source: 'sales.orders' },
      evidence: { fields: ['total_amount'], storedType: 'numeric', liveType: 'text', change: 'breaking' },
      affects: { fields: ['orders.total_amount'], metrics: ['Revenue', 'Average order value', 'Revenue per customer'], verifiedQueries: ['vq-3'] },
      treatment: treatment('regenerate_datasets', { datasets: ['orders'] }),
    }),
    finding('f-3', {
      code: 'table_removed', severity: 'breaking', layer: 'warehouse', concepts: ['Shipment'],
      subject: { kind: 'table', key: 'logistics.shipments_legacy', dataset: 'shipments_legacy', source: 'logistics.shipments_legacy' },
      evidence: { existenceConfirmed: true, datasets: ['shipments_legacy'] },
      affects: { fields: SHIPMENT_FIELDS.map((f) => `shipments_legacy.${f}`), relationships: ['shipments_to_orders'], concepts: ['Shipment'] },
      treatment: treatment('open_concept_mapping', { concept: 'Shipment' }, [option('remove_dataset', { dataset: 'shipments_legacy' })]),
    }),
    finding('f-4', {
      code: 'relationship_orphan_rows', severity: 'degraded', layer: 'semantic_model', concepts: ['Order', 'Customer'],
      carriedFromRunId: 'dr-full', carriedFromCheckedAt: ago(60 * 24 * 3),
      subject: { kind: 'relationship', key: 'orders_to_customers' },
      evidence: { orphanRows: 1240, orphanPercent: 4 },
      affects: { relationships: ['orders_to_customers'] },
      treatment: treatment('review_relationship', { relationship: 'orders_to_customers' }),
    }),
    finding('f-5', {
      code: 'ontology_out_of_date', severity: 'degraded', layer: 'business_ontology', subject: { kind: 'ontology', key: 'ontology' }, treatment: treatment('rebuild_ontology'),
    }),
    finding('f-6', {
      code: 'table_unreadable', severity: 'inconclusive', layer: 'warehouse',
      subject: { kind: 'table', key: 'finance.invoices', dataset: 'invoices', source: 'finance.invoices' },
      evidence: { reason: 'permission_denied', datasets: ['invoices'] },
      affects: { fields: Array.from({ length: 14 }, (_, i) => `invoices.column_${i + 1}`), metrics: ['Invoiced amount', 'Overdue amount'] },
      treatment: treatment('grant_read_access', { source: 'finance.invoices', statement: 'GRANT USAGE ON SCHEMA "finance" TO <role>;\nGRANT SELECT ON "finance"."invoices" TO <role>;' }),
    }),
    finding('f-7', {
      code: 'new_table', severity: 'info', layer: 'warehouse', subject: { kind: 'table', key: 'sales.*', source: 'sales.*' },
      evidence: { count: 2, tables: ['sales.return_items', 'sales.returns'] },
      treatment: treatment('add_tables', { tables: ['sales.return_items', 'sales.returns'] }),
    }),
  ];

  // What f-1, f-2 and f-3 explain: shown on their page only, on the row of the element.
  const folded = {
    'f-1': [
      finding('f-1a', { code: 'computed_field_unresolved', severity: 'breaking', layer: 'semantic_model', subject: { kind: 'field', key: 'customers.region_label', dataset: 'customers', field: 'region_label' }, evidence: { missing: ['customers.region_code'], count: 1 }, treatment: treatment('edit_field', { dataset: 'customers', field: 'region_label' }) }),
      finding('f-1b', { code: 'verified_query_will_fail', severity: 'breaking', layer: 'verified_queries', subject: { kind: 'verified_query', key: 'vq-1' }, evidence: { missingTables: [], missingColumns: ['customers.region_code'] }, treatment: treatment('edit_verified_query', { queryId: 'vq-1' }) }),
      finding('f-1c', { code: 'verified_query_will_fail', severity: 'breaking', layer: 'verified_queries', subject: { kind: 'verified_query', key: 'vq-2' }, evidence: { missingTables: [], missingColumns: ['customers.region_code'] }, treatment: treatment('edit_verified_query', { queryId: 'vq-2' }) }),
    ],
    'f-2': [
      finding('f-2a', { code: 'metric_check_failed', severity: 'degraded', layer: 'semantic_model', subject: { kind: 'metric', key: 'Revenue' }, evidence: { reason: 'dry_run_failed' }, treatment: treatment('edit_metric', { metric: 'Revenue' }) }),
    ],
    'f-3': [
      finding('f-3a', { code: 'relationship_check_failed', severity: 'degraded', layer: 'semantic_model', subject: { kind: 'relationship', key: 'shipments_to_orders' }, evidence: { reason: 'query_failed' }, treatment: treatment('review_relationship', { relationship: 'shipments_to_orders' }) }),
    ],
  };
  // Found by the check-up of this morning, not by the one before it.
  for (const f of findings) if (['f-1', 'f-3'].includes(f.id)) Object.assign(f, { isNew: true, firstSeenAt: ago(180) });
  for (const f of findings) f.foldedCount = folded[f.id]?.length ?? 0;

  const countsOf = (list) => Object.fromEntries(SEVERITIES.map((s) => [s, list.filter((f) => f.severity === s).length]));
  const run = {
    id: 'dr-1', tier: 'quick', trigger: 'schedule', status: 'completed', verdict: 'needs_treatment', counts: countsOf(findings),
    layers: [
      { layer: 'warehouse', status: 'issues', checked: 17 },
      { layer: 'semantic_model', status: 'issues', checked: 212 },
      { layer: 'business_ontology', status: 'issues', checked: 38 },
      { layer: 'verified_queries', status: 'issues', checked: 24 },
    ].map((l) => ({ ...l, openFindings: countsOf(findings.filter((f) => f.layer === l.layer)) })),
    errorCode: null, startedBy: null, createdAt: ago(181), startedAt: ago(181), finishedAt: ago(180), durationMs: 41_000, affectedConcepts: 3,
  };
  const healthyRun = {
    ...run, id: 'dr-2', trigger: 'manual', verdict: 'healthy', counts: countsOf([]), affectedConcepts: 0, startedBy: { id: 'u-1', name: 'María López' },
    layers: run.layers.map((l) => ({ ...l, status: 'ok', openFindings: countsOf([]) })),
  };

  // Nothing found, one layer only partly examined, and the model changed since the last full examination.
  const partialRun = {
    ...healthyRun, id: 'dr-4', verdict: 'needs_attention',
    layers: healthyRun.layers.map((l) => (l.layer === 'warehouse' ? { ...l, status: 'inconclusive', notes: ['schemas_not_listed:1', 'types_not_compared:12'] } : l.layer === 'semantic_model' ? { ...l, notes: ['full_results_stale'] } : l)),
  };

  // f-2 and f-5 acknowledged: the API leaves them out of the verdict, the counts and the open findings of a layer.
  const snoozed = { 'f-2': { until: ago(-60 * 24 * 6), byUserId: 'u-1' }, 'f-5': { until: ago(-60 * 24 * 13), byUserId: null } };
  const someAcknowledged = findings.map((f) => ({ ...f, acknowledged: snoozed[f.id] ?? null }));
  const openOnes = someAcknowledged.filter((f) => !f.acknowledged);
  const acknowledgedRun = {
    ...run, counts: countsOf(openOnes), affectedConcepts: 2,
    layers: run.layers.map((l) => ({ ...l, openFindings: countsOf(openOnes.filter((f) => f.layer === l.layer)) })),
  };

  // History: the latest check-up and the ones before it, newest first.
  const DAY = 60 * 24;
  const older = (id, minutes, o) => ({
    ...healthyRun, id, trigger: 'schedule', startedBy: { id: null, name: 'Schedule' }, durationMs: 39_000, createdAt: ago(minutes), startedAt: ago(minutes), finishedAt: ago(minutes), ...o,
  });
  const attention = (degraded, inconclusive = 0) => ({ verdict: 'needs_attention', counts: { breaking: 0, degraded, inconclusive, info: 0 }, affectedConcepts: 1 });
  const noResult = { verdict: null, counts: countsOf([]), layers: [], affectedConcepts: 0 };
  const pastFindings = findings.filter((f) => ['f-4', 'f-5'].includes(f.id)).map((f) => ({ ...f, isNew: f.id === 'f-5' }));
  const pastRun = older('dr-past', DAY + 180, {
    ...attention(2), affectedConcepts: 2, layers: healthyRun.layers.map((l) => {
      const open = pastFindings.filter((f) => f.layer === l.layer);
      return { ...l, status: open.length > 0 ? 'issues' : 'ok', openFindings: countsOf(open) };
    }),
  });
  const history = [
    { ...run, startedBy: { id: null, name: 'Schedule' } },
    pastRun,
    older('dr-h3', DAY * 2 + 60, { ...attention(2), trigger: 'model_change', startedBy: { id: 'u-2', name: 'Javier Castillo' } }),
    older('dr-h4', DAY * 2 + 200, { ...noResult, status: 'failed', errorCode: 'timeout', durationMs: 120_000 }),
    older('dr-full', DAY * 3, { ...attention(1), tier: 'full', durationMs: 412_000 }),
    older('dr-h6', DAY * 3 + 400, { trigger: 'manual', startedBy: { id: 'u-1', name: 'María López' } }),
    older('dr-h7', DAY * 4, {
      ...noResult, status: 'cancelled', trigger: 'manual', startedBy: { id: 'u-3', name: 'Lucía Fernández' }, durationMs: 6_000,
      progress: cancelledAt(progressAt('quick', 'warehouse', { percent: 34, startedAt: ago(DAY * 4), finishedAt: ago(DAY * 4), startedBy: { id: 'u-3', name: 'Lucía Fernández' } })),
    }),
    older('dr-h8', DAY * 5, attention(0, 1)),
    older('dr-failed', DAY * 5 + 300, {
      ...noResult, tier: 'full', status: 'failed', errorCode: 'timeout', trigger: 'manual', startedBy: { id: 'u-2', name: 'Javier Castillo' }, durationMs: 900_000,
      progress: progressAt('full', 'proving_relationships', { percent: 52, startedAt: ago(DAY * 5 + 315), finishedAt: ago(DAY * 5 + 300), done: 86, total: 200, errorCode: 'timeout', startedBy: { id: 'u-2', name: 'Javier Castillo' } }),
    }),
    older('dr-h9', DAY * 6, { trigger: 'rebuild', startedBy: { id: 'u-2', name: 'Javier Castillo' } }),
  ];

  const overview = (o = {}) => ({ enabled: true, latest: null, previousFailure: null, live: null, nextRunAt: null, ...o });
  const live = { runId: 'dr-3', tier: 'quick', trigger: 'manual', status: 'running', startedAt: ago(0), progress: progressAt('quick', 'semantic_model', { percent: 60, startedAt: ago(0), startedBy: { id: 'u-1', name: 'María López' } }) };
  const liveFull = {
    ...live, runId: 'dr-5', tier: 'full', startedAt: ago(4),
    progress: progressAt('full', 'proving_relationships', { percent: 46, startedAt: ago(4), done: 86, total: 200, startedBy: { id: 'u-2', name: 'Javier Castillo' } }),
  };
  const never = overview();

  // OD.13: a tier's next time in the future, at the UTC time of the schedule (06:00 Mexico City; Sunday 02:00 Madrid in winter).
  const nextUtc = (h, weekday) => {
    const d = new Date();
    d.setUTCHours(h, 0, 0, 0);
    do d.setUTCDate(d.getUTCDate() + 1); while (weekday !== undefined && d.getUTCDay() !== weekday);
    return d.toISOString();
  };
  const schedule = {
    quickEnabled: true, fullEnabled: true, onChangeEnabled: true, emailEnabled: false, emailAvailable: false,
    quickTime: '06:00', quickTimeZone: 'America/Mexico_City', fullWeekday: 0, fullTime: '02:00', fullTimeZone: 'Europe/Madrid',
    nextQuickAt: nextUtc(12), nextFullAt: nextUtc(1, 0),
  };

  /** Answers the Doctor's routes from one state of the tab; undefined for any other request. */
  const respond = (state) => (method, path) => {
    const m = /\/ontologies\/[^/]+\/doctor(\/[^?]*)?(?:\?(.*))?$/.exec(path);
    if (method !== 'GET' || !m) return undefined;
    if (!m[1]) return state;
    if (m[1] === '/schedule') return state.enabled ? schedule : { ...schedule, nextQuickAt: null, nextFullAt: null };
    if (m[1] === '/runs') return { items: history, total: 112, page: 1, pageSize: 50 };
    const past = history.find((r) => r.id !== run.id && m[1] === `/runs/${r.id}`);
    if (past) return { progress: null, ...past };
    const list = m[1].startsWith(`/runs/${pastRun.id}/`) ? pastFindings : state.latest === acknowledgedRun ? someAcknowledged : state.latest?.id !== run.id ? [] : findings;
    const one = /\/findings\/([^/]+)$/.exec(m[1]);
    if (one) {
      const f = list.find((x) => x.id === one[1]);
      return f && {
        ...f, folded: folded[f.id] ?? [], domain: DOMAINS[f.concepts[0]] ?? null,
        resolved: {
          verifiedQueries: f.affects.verifiedQueries.map((r) => ({ id: r.key, question: QUESTIONS[r.key] })),
          concepts: [...new Set([...f.concepts, ...f.affects.concepts.map((r) => r.key)])].map((name) => ({ name, domain: DOMAINS[name] ?? null })),
        },
      };
    }
    if (!/\/findings$/.test(m[1])) return undefined;
    const query = new URLSearchParams(m[2] ?? '');
    const severity = query.getAll('severity');
    const acknowledged = query.get('acknowledged');
    const items = list
      .filter((f) => severity.length === 0 || severity.includes(f.severity))
      .filter((f) => acknowledged === null || String(f.acknowledged !== null) === acknowledged);
    const concepts = [...new Set(items.map((f) => f.concepts[0] ?? null))];
    return {
      items, total: items.length, page: 1, pageSize: 50, counts: countsOf(list.filter((f) => !f.acknowledged)),
      groups: concepts.map((c) => ({ concept: c, domain: DOMAINS[c] ?? null, count: items.filter((f) => (f.concepts[0] ?? null) === c).length })),
    };
  };

  return {
    /** For every other ontology shot: never examined, so the tab has no badge. */
    respondNever: respond(never),
    diagnosis: respond(overview({ latest: run, nextRunAt: ago(-60 * 24) })),
    acknowledged: respond(overview({ latest: acknowledgedRun, nextRunAt: ago(-60 * 24) })),
    partial: respond(overview({ latest: partialRun })),
    healthy: respond(overview({ latest: healthyRun })),
    running: respond(overview({ latest: run, live })),
    runningFull: respond(overview({ latest: run, live: liveFull })),
    failed: respond(overview({ previousFailure: { runId: 'dr-0', tier: 'quick', errorCode: 'timeout', finishedAt: ago(20) } })),
    disabled: respond(overview({ enabled: false, latest: run })),
  };
}
