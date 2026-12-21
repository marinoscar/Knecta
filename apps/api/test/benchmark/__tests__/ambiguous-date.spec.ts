/**
 * #147: the ambiguous date guard over the benchmark's own questions.
 *
 * No LLM: each question's reference SQL stands in for the router's simple
 * query (datasets, joins and the dataset it measures are read from it), and
 * the guard runs over the fixture model's dataset YAML. Only the two
 * questions written to need a clarification may clarify; every question that
 * names its date ("placed", "by order date", "by ship date") or has one date
 * field must not.
 */
import * as yaml from 'js-yaml';
import { buildOsiModel } from '../../../src/benchmarks/packs/knecta-fixture/osi-model';
import { FIXTURE_SCHEMA } from '../../../src/benchmarks/packs/knecta-fixture/data';
import { loadQuestions, referencedTables } from '../../../src/benchmarks/suites/questions';
import { QUESTIONS_PATH } from '../lib/pack';
import { checkAmbiguousDate } from '../../../src/data-agent/agent/utils/ambiguous-date';
import type { TopologyEdge } from '../../../src/ontologies/join-paths/join-path-resolver';

const model = buildOsiModel().semantic_model[0];
const DATASETS = model.datasets.map((d) => ({ name: d.name, yaml: yaml.dump(d) }));
const EDGES: TopologyEdge[] = (model.relationships ?? []).map((r) => ({
  relationshipName: r.name,
  fromDataset: r.from,
  toDataset: r.to,
  fromColumns: r.from_columns,
  toColumns: r.to_columns,
  aiContext: typeof r.ai_context === 'string' ? r.ai_context : undefined,
}));

/** The router query the reference SQL stands for. */
function queryOf(sql: string) {
  const datasetsUsed = referencedTables(sql, FIXTURE_SCHEMA);
  const onClauses = sql.split(/\bJOIN\b/i).slice(1).map((s) => s.toLowerCase());
  const relationshipsUsed = EDGES.filter(
    (e) =>
      datasetsUsed.includes(e.fromDataset) &&
      datasetsUsed.includes(e.toDataset) &&
      onClauses.some((on) => on.includes(`.${e.fromColumns[0]}`) && on.includes(`.${e.toColumns[0]}`)),
  ).map((e) => e.relationshipName);
  const from = new RegExp(`\\bFROM\\s+${FIXTURE_SCHEMA}\\.([a-z_]+)`, 'i').exec(sql)?.[1];
  const measureDatasets = /\b(SUM|COUNT|AVG|MIN|MAX)\s*\(/i.test(sql) && from ? [from] : [];
  return { sql, datasetsUsed, relationshipsUsed, measureDatasets };
}

const questions = loadQuestions(QUESTIONS_PATH);
const byId = new Map(questions.map((q) => [q.id, q]));

describe('ambiguous date guard over the benchmark questions (#147)', () => {
  it.each(questions.filter((q) => q.referenceSql).map((q) => [q.id, q] as const))('%s does not clarify', (_id, q) => {
    const previous = q.followUpOf ? byId.get(q.followUpOf)?.referenceSql : undefined;
    const { clarification, outcome } = checkAmbiguousDate({
      question: q.question,
      query: queryOf(q.referenceSql!),
      datasets: DATASETS,
      relationships: EDGES,
      preferences: [],
      previousSql: previous ? [previous] : null,
    });
    expect({ id: q.id, clarification, candidates: outcome.candidates }).toEqual({
      id: q.id,
      clarification: null,
      candidates: outcome.candidates,
    });
  });

  it('aj_orders_per_month_unspecified clarifies (the router counted orders by order_date)', () => {
    const q = byId.get('aj_orders_per_month_unspecified')!;
    const sql =
      'SELECT DATE_TRUNC(\'month\', o.order_date) AS m, COUNT(*) FROM knecta_bench.orders o GROUP BY 1';
    const { clarification, outcome } = checkAmbiguousDate({
      question: q.question,
      query: { ...queryOf(sql), measureDatasets: ['orders'] },
      datasets: DATASETS,
      relationships: EDGES,
      preferences: [],
    });
    expect(outcome.candidates).toEqual(['orders.order_date', 'orders.ship_date']);
    expect(clarification?.question).toContain('order date (orders.order_date)');
    expect(clarification?.question).toContain('ship date (orders.ship_date)');
    expect(clarification?.assumption).toContain('orders.order_date');
  });

  it('aj_revenue_by_weekday_unspecified clarifies (the router joined the calendar by order_date)', () => {
    const q = byId.get('aj_revenue_by_weekday_unspecified')!;
    const sql = `SELECT d.day_name, SUM(oi.line_total) FROM knecta_bench.order_items oi
      JOIN knecta_bench.orders o ON oi.order_id = o.order_id
      JOIN knecta_bench.dim_date d ON o.order_date = d.date_key GROUP BY d.day_name`;
    const { clarification, outcome } = checkAmbiguousDate({
      question: q.question,
      query: queryOf(sql),
      datasets: DATASETS,
      relationships: EDGES,
      preferences: [],
    });
    expect(outcome.candidates).toEqual(['orders.order_date', 'orders.ship_date']);
    expect(outcome.joinAlternatives).toEqual(['orders_to_order_date', 'orders_to_ship_date']);
    expect(clarification).not.toBeNull();
  });

  it('a stock question that also joins stores keeps the snapshot date only (the store opening date describes the store)', () => {
    const sql = `SELECT SUM(i.units_on_hand) FROM knecta_bench.inventory i
      JOIN knecta_bench.stores s ON s.store_id = i.store_id
      JOIN knecta_bench.products p ON p.product_id = i.product_id WHERE i.snapshot_date = DATE '2024-12-31'`;
    const { clarification, outcome } = checkAmbiguousDate({
      question: 'How many units were on hand across all stores and products on 2024-12-31?',
      query: queryOf(sql),
      datasets: DATASETS,
      relationships: EDGES,
      preferences: [],
    });
    expect(outcome.candidates).toEqual(['inventory.snapshot_date']);
    expect(clarification).toBeNull();
  });
});
