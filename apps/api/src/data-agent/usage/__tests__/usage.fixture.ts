/**
 * A shop for the Question usage specs (#1053). Metadata is built with the real
 * `buildEvidence`, so the specs prove the two fit together.
 */
import { buildEvidence } from '../../agent/evidence/build-evidence';
import type { QuerySpec, StepResult } from '../../agent/types';
import type { ContextPackConcept } from '../../../ontologies/grounding/grounding.types';
import { deriveAnswerUsage } from '../derive-usage';
import type { DeriveInput, UsageModelFacts } from '../usage.types';

const NAMES = ['order_items', 'orders', 'customers'];
const DATASETS = NAMES.map((name) => ({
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
  { relationshipName: 'items_order', fromDataset: 'order_items', toDataset: 'orders', fromColumns: ['order_id'], toColumns: ['id'] },
  { relationshipName: 'order_customer', fromDataset: 'orders', toDataset: 'customers', fromColumns: ['customer_id'], toColumns: ['id'] },
  { relationshipName: 'order_bill_to', fromDataset: 'orders', toDataset: 'customers', fromColumns: ['bill_to_id'], toColumns: ['id'] },
];

const METRICS = [{ name: 'revenue', expression: 'SUM(order_items.amount)' }];

export const MODEL: UsageModelFacts = {
  datasets: DATASETS.map((d) => ({ name: d.name, source: d.source })),
  databaseTypes: { common: 'postgresql', bySourceKey: {} },
  columns: new Map(
    [
      'order_items.amount', 'order_items.order_id', 'order_items.quantity',
      'orders.id', 'orders.customer_id', 'orders.bill_to_id', 'orders.status', 'orders.channel', 'orders.order_date', 'orders.ship_date',
      'customers.id', 'customers.region', 'customers.segment',
    ].map((c) => [c, c]),
  ),
  timeFields: new Set(['orders.order_date', 'orders.ship_date']),
  pairedRelationships: new Set(['order_customer', 'order_bill_to']),
  metricDatasets: new Map([['revenue', ['order_items']]]),
};

export const FROM =
  'FROM public.order_items oi JOIN public.orders o ON oi.order_id = o.id JOIN public.customers c ON o.customer_id = c.id';

/** Revenue per region and month for one year, one status. */
export const baseSql = ({ year = 2024, status = 'shipped' } = {}) =>
  `SELECT c.region, date_trunc('month', o.order_date) AS month, SUM(oi.amount) AS revenue ${FROM} ` +
  `WHERE o.status = '${status}' AND o.order_date >= '${year}-01-01' AND o.order_date < '${year + 1}-01-01' GROUP BY 1, 2`;

export interface AnswerOptions {
  /** Extra metadata, over the built one. */
  extra?: Record<string, unknown>;
  timeWindow?: string;
  filters?: string[];
  sourceKeys?: string[];
  concepts?: Array<Pick<ContextPackConcept, 'name' | 'description' | 'rules' | 'mapsTo'>>;
  metrics?: Array<{ name: string; expression: string }>;
  /** What the plan declares: all the evidence has for SQL it cannot parse. */
  datasetsUsed?: string[];
  /** Default `postgresql`. */
  databaseType?: string;
}

/** The metadata of an answer that ran these statements, evidence included. */
export function answerMetadata(statements: string | string[], options: AnswerOptions = {}): Record<string, unknown> {
  const sql = Array.isArray(statements) ? statements : [statements];
  const querySpecs: QuerySpec[] = sql.map((fullSql, i) => ({
    stepId: i + 1,
    description: 'step',
    fullSql,
    expectedColumns: [],
    notes: '',
    measureDatasets: [],
    groupByColumns: [],
    ...(options.datasetsUsed ? { datasetsUsed: options.datasetsUsed } : {}),
  }));
  const stepResults: StepResult[] = sql.map((_, i) => ({
    stepId: i + 1,
    description: 'step',
    strategy: 'sql',
    sqlResult: { rowCount: 3, columns: ['a'], data: 'a\n---\n1', truncated: false },
    executedAt: '2026-12-21T10:00:00.000Z',
    ...(options.sourceKeys?.[i] ? { sourceKey: options.sourceKeys[i] } : {}),
  }));
  const metrics = (options.metrics ?? METRICS).map((m) => ({
    ...m,
    description: '',
    expressions: { ANSI_SQL: m.expression },
    synonyms: [],
    aiContext: '',
    datasets: [],
    unresolved: false,
    matched: true,
  }));
  const evidence = buildEvidence({
    contextPack: {
      datasets: DATASETS,
      metrics,
      relationships: RELATIONSHIPS,
      valueMatches: [],
      concepts: options.concepts?.map((c) => ({ ...c, displayName: null, synonyms: [], status: 'mapped' as const, matchedBy: 'lexical' as const })),
    },
    plan: { timeWindow: options.timeWindow ?? '2024', filters: options.filters ?? [], grain: 'region', steps: [] },
    querySpecs,
    stepResults,
    verificationReport: null,
    joinPlan: null,
    caveats: [],
    databaseType: options.databaseType ?? 'postgresql',
  });
  return {
    routing: { tier: 'simple' },
    evidence,
    executedQueries: sql.map((s, i) => ({ id: `q${i + 1}`, kind: 'answer', sql: s })),
    durationMs: 1200,
    llmCallCount: 3,
    tokensUsed: { prompt: 100, completion: 20, total: 120 },
    ...options.extra,
  };
}

export const derive = (metadata: unknown, input: Partial<DeriveInput> = {}) =>
  deriveAnswerUsage({ metadata, status: 'complete', question: 'revenue by region per month in 2024', model: MODEL, ...input });

export const answer = (sql: string | string[] = baseSql(), options: AnswerOptions = {}, input: Partial<DeriveInput> = {}) =>
  derive(answerMetadata(sql, options), {
    ...(options.databaseType ? { model: { ...MODEL, databaseTypes: { common: options.databaseType, bySourceKey: {} } } } : {}),
    ...input,
  });
