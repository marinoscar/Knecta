/**
 * DA4.4 (#337): the evidence receipt, built in code from the SQL that ran.
 */
import { createHash } from 'crypto';
import {
  adaptedMetrics,
  buildEvidence,
  BuildEvidenceInput,
  executedStatements,
  metricConformanceOutcome,
  metricFingerprint,
  metricUsage,
} from '../build-evidence';
import { normalizeSql } from '../../../../ontologies/verified-queries/verified-query-match';
import type { QuerySpec, StepResult } from '../../types';

const DATASETS = ['order_items', 'orders', 'customers', 'regions', 'products'].map((name) => ({
  name,
  source: `shop.public.${name}`,
  description: '',
  yaml: '',
  role: 'candidate' as const,
  matchedFields: [],
  score: 1,
  reasons: ['retrieved' as const],
  trimmed: false,
}));

const RELATIONSHIPS = [
  { relationshipName: 'order_items_order', fromDataset: 'order_items', toDataset: 'orders', fromColumns: ['order_id'], toColumns: ['order_id'] },
  { relationshipName: 'orders_customer', fromDataset: 'orders', toDataset: 'customers', fromColumns: ['customer_id'], toColumns: ['customer_id'] },
  { relationshipName: 'customers_region', fromDataset: 'customers', toDataset: 'regions', fromColumns: ['region_id'], toColumns: ['region_id'] },
];

const NET_REVENUE = "SUM(CASE WHEN orders.status <> 'cancelled' THEN order_items.line_total ELSE 0 END)";
const METRICS = [
  { name: 'net_revenue', expression: NET_REVENUE },
  { name: 'gross_revenue', expression: 'SUM(order_items.line_total)' },
  { name: 'order_count', expression: 'COUNT(DISTINCT orders.order_id)' },
].map((m) => ({ ...m, description: '', expressions: { ANSI_SQL: m.expression }, synonyms: [], aiContext: '', datasets: [], unresolved: false, matched: true }));

const spec = (stepId: number, fullSql: string, extra: Partial<QuerySpec> = {}): QuerySpec => ({
  stepId,
  description: `step ${stepId}`,
  fullSql,
  expectedColumns: [],
  notes: '',
  measureDatasets: [],
  groupByColumns: [],
  ...extra,
});

const result = (stepId: number, rowCount: number, extra: Partial<StepResult> = {}): StepResult => ({
  stepId,
  description: `step ${stepId}`,
  strategy: 'sql',
  sqlResult: { rowCount, columns: ['a'], data: 'a\n---\n1', truncated: false },
  executedAt: '2026-12-21T10:00:00.000Z',
  ...extra,
});

function input(sql: string, overrides: Partial<BuildEvidenceInput> = {}): BuildEvidenceInput {
  return {
    contextPack: { datasets: DATASETS, metrics: METRICS, relationships: RELATIONSHIPS, valueMatches: [] },
    plan: { timeWindow: '2024', filters: ['region is EU'], grain: 'region', steps: [{ id: 1, description: 's', strategy: 'sql', dependsOn: [], datasets: ['orders'], expectedOutput: '' }] },
    querySpecs: [spec(1, sql)],
    stepResults: [result(1, 3)],
    verificationReport: null,
    joinPlan: null,
    caveats: ['a caveat'],
    databaseType: 'postgresql',
    ...overrides,
  };
}

const THREE_JOINS =
  "SELECT r.name AS region, SUM(CASE WHEN o.status <> 'cancelled' THEN oi.line_total ELSE 0 END) AS net_revenue " +
  'FROM public.order_items oi JOIN public.orders o ON oi.order_id = o.order_id ' +
  'JOIN public.customers c ON o.customer_id = c.customer_id JOIN public.regions r ON c.region_id = r.region_id ' +
  "WHERE o.order_date >= '2024-01-01' AND r.name = 'EU' GROUP BY r.name ORDER BY net_revenue DESC";

describe('buildEvidence (DA4.4)', () => {
  it('a single-table query: datasets, columns, filters, grain and the query, from the parsed SQL', () => {
    const sql = "SELECT COUNT(DISTINCT order_id) AS orders FROM public.orders WHERE status = 'shipped'";
    const e = buildEvidence(input(sql));
    expect(e.source).toBe('parsed_sql');
    expect(e.datasets).toEqual(['orders']);
    expect(e.columns).toEqual(expect.arrayContaining(['orders.order_id', 'orders.status']));
    expect(e.joins).toEqual([]);
    expect(e.filters).toEqual([{ column: 'orders.status', operator: '=', value: "'shipped'" }]);
    expect(e.grain).toBe('single total');
    expect(e.timeWindow).toBe('2024');
    expect(e.queries).toEqual([
      { queryId: 'step-1', sql, engine: 'warehouse', rowCount: 3, truncated: false, executedAt: '2026-12-21T10:00:00.000Z' },
    ]);
    expect(e.caveats).toEqual(['a caveat']);
    expect(e.verifiedQuery).toBeUndefined();
    // Business layer off: no concepts
    expect(e.concepts).toEqual([]);
    expect(e.path).toEqual([]);
    expect(e.mappings).toEqual([]);
  });

  it('a three-join query: every join named by its declared relationship', () => {
    const e = buildEvidence(input(THREE_JOINS));
    expect(e.datasets).toEqual(['order_items', 'orders', 'customers', 'regions']);
    expect(e.joins).toEqual([
      { relationship: 'order_items_order', from: 'order_items', to: 'orders', on: 'order_items.order_id = orders.order_id' },
      { relationship: 'orders_customer', from: 'orders', to: 'customers', on: 'orders.customer_id = customers.customer_id' },
      { relationship: 'customers_region', from: 'customers', to: 'regions', on: 'customers.region_id = regions.region_id' },
    ]);
    expect(e.filters).toEqual([
      { column: 'orders.order_date', operator: '>=', value: "'2024-01-01'" },
      { column: 'regions.name', operator: '=', value: "'EU'" },
    ]);
    expect(e.grain).toBe('regions.name');
    // Output aliases are not cited as columns
    expect(e.columns).not.toContain('net_revenue');
    expect(e.columns.every((c) => c.includes('.'))).toBe(true);
  });

  it('a join that is not a declared relationship is never given a relationship name', () => {
    const sql = 'SELECT COUNT(*) FROM public.orders o JOIN public.regions r ON o.customer_id = r.region_id';
    const e = buildEvidence(input(sql));
    expect(e.joins).toEqual([{ relationship: '(not a declared relationship)', from: 'orders', to: 'regions', on: 'orders.customer_id = regions.region_id' }]);
  });

  it('a metric used verbatim: the definition is in the SQL (table qualifiers aside), with its fingerprint', () => {
    const e = buildEvidence(input(THREE_JOINS));
    expect(e.metrics).toEqual([
      { name: 'net_revenue', expression: NET_REVENUE, fingerprint: createHash('sha256').update(normalizeSql(NET_REVENUE)).digest('hex'), usage: 'verbatim' },
    ]);
    expect(metricConformanceOutcome(e)).toEqual({ checked: true, verbatim: 1, adapted: [] });
  });

  it('a metric adapted: the query names it but computes it differently', () => {
    const sql = 'SELECT r.name, SUM(oi.line_total) AS net_revenue FROM public.order_items oi JOIN public.orders o ON oi.order_id = o.order_id ' +
      'JOIN public.customers c ON o.customer_id = c.customer_id JOIN public.regions r ON c.region_id = r.region_id GROUP BY r.name';
    const e = buildEvidence(input(sql));
    // gross_revenue's expression is applied verbatim (unnamed); net_revenue is named but not applied
    expect(e.metrics.map((m) => [m.name, m.usage])).toEqual([
      ['net_revenue', 'adapted'],
      ['gross_revenue', 'verbatim'],
    ]);
    expect(metricConformanceOutcome(e)).toEqual({ checked: true, verbatim: 1, adapted: ['net_revenue'] });
    expect(adaptedMetrics(sql, METRICS)).toEqual([{ name: 'net_revenue', expression: NET_REVENUE }]);
  });

  it('a metric neither applied nor named is not cited; literals do not change a fingerprint', () => {
    expect(metricUsage(['SELECT COUNT(*) FROM public.orders'], METRICS)).toEqual([]);
    expect(metricFingerprint("SUM(CASE WHEN status <> 'x' THEN 1 END)")).toBe(metricFingerprint("sum(case when status <> 'y' then 1 end)"));
  });

  it('a repaired literal: the statement that ran is the repaired one, and the literal says where it came from', () => {
    const original = "SELECT COUNT(*) FROM public.orders o JOIN public.customers c ON o.customer_id = c.customer_id WHERE c.segment = 'smb' AND o.channel = 'Web'";
    const repaired = "SELECT COUNT(*) FROM public.orders o JOIN public.customers c ON o.customer_id = c.customer_id WHERE c.segment = 'SMB' AND o.channel = 'Web'";
    const e = buildEvidence(
      input(original, {
        contextPack: {
          datasets: DATASETS,
          metrics: METRICS,
          relationships: RELATIONSHIPS,
          valueMatches: [{ phrase: 'web', dataset: 'orders', field: 'channel', value: 'Web', matchType: 'exact' }],
        },
        stepResults: [
          result(1, 7, {
            emptyResultProbe: {
              filters: 2,
              unmatched: ['segment'],
              repaired: true,
              outcome: 'repaired',
              unparsed: 0,
              overCap: 0,
              probeErrors: [],
              probeMs: 3,
              changes: [{ column: 'segment', operator: '=', from: "'smb'", to: "'SMB'" }],
              originalSql: original,
              repairedSql: repaired,
            },
          }),
        ],
      }),
    );
    expect(e.queries[0].sql).toBe(repaired);
    expect(e.filters).toEqual([
      { column: 'customers.segment', operator: '=', value: "'SMB'", resolvedFrom: 'empty_result_repair' },
      { column: 'orders.channel', operator: '=', value: "'Web'", resolvedFrom: 'value_index' },
    ]);
  });

  it('an unparsed statement: declared evidence, from the plan and the declaration; conformance is not checked', () => {
    const sql = 'SELEC region FRM orders';
    const e = buildEvidence(
      input(sql, {
        querySpecs: [spec(1, sql, { datasetsUsed: ['orders', 'customers'], relationshipsUsed: ['orders_customer'] })],
      }),
    );
    expect(e.source).toBe('declared');
    expect(e.datasets).toEqual(['orders', 'customers']);
    expect(e.joins).toEqual([{ relationship: 'orders_customer', from: 'orders', to: 'customers', on: 'orders.customer_id = customers.customer_id' }]);
    expect(e.filters).toEqual([{ column: '', operator: 'declared', value: 'region is EU' }]);
    expect(e.columns).toEqual([]);
    expect(e.grain).toBe('region');
    expect(e.checks).toContainEqual({ name: 'sql_analysis (step 1)', outcome: 'inconclusive', detail: 'the SQL parser could not read the statement' });
    expect(metricConformanceOutcome(e)).toEqual({ checked: false, verbatim: 0, adapted: [], reason: 'not_parsed: a statement could not be parsed' });
  });

  it('a mixed answer (one statement parsed, one not) is declared as a whole', () => {
    const e = buildEvidence(
      input(THREE_JOINS, {
        querySpecs: [spec(1, THREE_JOINS), spec(2, 'SELEC x FRM y')],
        stepResults: [result(1, 3), result(2, 1)],
      }),
    );
    expect(e.source).toBe('declared');
    expect(e.queries.map((q) => q.queryId)).toEqual(['step-1', 'step-2']);
  });

  it('an unknown dialect is declared, never parsed', () => {
    expect(buildEvidence(input(THREE_JOINS, { databaseType: 'oracle' })).source).toBe('declared');
  });

  it('a verified query: id, question, who verified it and when', () => {
    const e = buildEvidence(
      input(THREE_JOINS, { verifiedQueryUsed: { id: 'vq-1', question: 'Net revenue by region?', verifiedBy: 'Ana', verifiedAt: '2026-11-02T08:00:00.000Z' } }),
    );
    expect(e.verifiedQuery).toEqual({ id: 'vq-1', question: 'Net revenue by region?', verifiedBy: 'Ana', verifiedAt: '2026-11-02T08:00:00.000Z' });
    const unknown = buildEvidence(input(THREE_JOINS, { verifiedQueryUsed: { id: 'vq-2', question: 'q' } }));
    expect(unknown.verifiedQuery).toEqual({ id: 'vq-2', question: 'q', verifiedBy: null, verifiedAt: null });
  });

  it('checks come from the verification report and the join check', () => {
    const e = buildEvidence(
      input(THREE_JOINS, {
        verificationReport: {
          status: 'passed',
          passed: true,
          checks: [{ name: 'row_count', passed: true, message: 'Rows returned', stepId: 1, outcome: 'ok', source: 'code' }],
          diagnosis: '',
          recommendedTarget: null,
        },
        joinPlan: {
          version: 2,
          relevantDatasets: [],
          joinPaths: [],
          notes: '',
          steps: [{ stepId: 1, strategy: 'sql', datasets: [], bridgeDatasets: [], status: 'ok', tree: null, alternatives: [], droppedDatasets: [], warnings: [], joinCheckSource: 'parsed_sql' }],
        },
      }),
    );
    expect(e.checks).toEqual([
      { name: 'row_count (step 1)', outcome: 'ok', detail: 'Rows returned' },
      { name: 'join_check (step 1)', outcome: 'ok', detail: 'Every join of the statement is a declared relationship of the step.' },
    ]);
  });

  it('concepts, mappings and path only with the business layer on, and only for datasets the query read', () => {
    const pack = {
      datasets: DATASETS,
      metrics: METRICS,
      relationships: RELATIONSHIPS,
      valueMatches: [],
      concepts: [
        { name: 'Customer', displayName: 'Customer', description: 'A buyer', synonyms: [], status: 'mapped' as const, mapsTo: ['customers'], matchedBy: 'lexical' as const, rules: ['has an account'] },
        { name: 'Region', displayName: 'Region', description: null, synonyms: [], status: 'mapped' as const, mapsTo: ['regions'], matchedBy: 'lexical' as const },
        { name: 'Supplier', displayName: 'Supplier', description: 'Sells to us', synonyms: [], status: 'mapped' as const, mapsTo: ['suppliers'], matchedBy: 'vector' as const },
      ],
      conceptRelationships: [
        { key: 'Customer.livesIn', sentences: ['A Customer lives in a Region.'], concepts: ['Customer', 'Region'] },
        { key: 'Supplier.supplies', sentences: ['A Supplier supplies a Customer.'], concepts: ['Supplier', 'Customer'] },
      ],
    };
    const on = buildEvidence(input(THREE_JOINS, { contextPack: pack }));
    expect(on.concepts).toEqual([
      { name: 'Customer', definition: 'A buyer', rulesApplied: ['has an account'] },
      { name: 'Region', definition: null, rulesApplied: [] },
    ]);
    expect(on.mappings).toEqual([
      { concept: 'Customer', dataset: 'customers', fields: ['customer_id', 'region_id'] },
      { concept: 'Region', dataset: 'regions', fields: ['region_id', 'name'] },
    ]);
    expect(on.path).toEqual(['A Customer lives in a Region.']);
    // A business relationship is never a join
    expect(on.joins.map((j) => j.relationship)).not.toContain('Customer.livesIn');

    const off = buildEvidence(input(THREE_JOINS, { contextPack: pack, includeConcepts: false }));
    expect(off.concepts).toEqual([]);
    expect(off.mappings).toEqual([]);
    expect(off.path).toEqual([]);
  });

  it('a step with no result ran nothing: no statement, conformance not checked', () => {
    expect(executedStatements([{ stepId: 1, description: '', strategy: 'sql', error: 'boom' }], [spec(1, THREE_JOINS)])).toEqual([]);
    const e = buildEvidence(input(THREE_JOINS, { stepResults: [{ stepId: 1, description: '', strategy: 'sql', error: 'boom' }] }));
    expect(e.queries).toEqual([]);
    expect(e.source).toBe('declared');
    expect(metricConformanceOutcome(e).checked).toBe(false);
  });
});
