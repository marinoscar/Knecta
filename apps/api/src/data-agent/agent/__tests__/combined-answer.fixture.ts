/**
 * Two and three connections of the shop with rows of their own (#649):
 * `customers` and `orders` in `ventas`, `ops_orders` in `ops`. Real grounding,
 * graph and DuckDB; the model and the warehouses are fakes.
 *
 * Hand-computed: orders 30.10 + 20.20 (customer 1), 5.50 (customer 2);
 * ops_orders 100.10 + 50.40 (customer 1), 80 (customer 2), 7 (customer 9,
 * who is not in `customers`).
 */
import { AnswerSources, type SourceElement } from '../../../ontologies/sources/answer-sources';
import { twoSourceModel } from '../../../semantic-models/sources/__tests__/two-sources.fixture';
import { answer, buildPack, CROSS_EDGE, grounding, OWN_EDGES, planOf, analytical, type Replies, type RunInput } from './shop-world.fixture';

export const MODEL_SOURCES = [
  { key: 'ventas', connectionId: 'conn-ventas', databaseName: 'erp', dbType: 'postgresql' },
  { key: 'ops', connectionId: 'conn-ops', databaseName: 'ops', dbType: 'snowflake' },
];

export const link = (key: string, over: Partial<SourceElement> = {}): SourceElement => ({
  kind: 'relationship',
  key,
  reviewStatus: 'needs_review',
  checkStatus: 'passed',
  reasonCode: null,
  inModel: true,
  decidedAt: null,
  ...over,
});

export const partQuery = (stepId: number, fullSql: string, datasetsUsed: string[], over: Record<string, unknown> = {}) => ({
  stepId,
  description: `Step ${stepId}`,
  fullSql,
  expectedColumns: [],
  notes: '',
  chart: null,
  relationshipsUsed: [],
  datasetsUsed,
  measureDatasets: [],
  groupByColumns: [],
  reconcileSql: null,
  ...over,
});

/** The step that reads `dataset`, once the plan `[ops_orders, customers]` is split: 2 and 3. */
export const OPS_ORDERS = partQuery(2, 'SELECT o.customer_id AS link_1_k1, SUM(o.amount) AS amount, COUNT(*) AS orders FROM ops.public.orders o GROUP BY o.customer_id', ['ops_orders'], { measureDatasets: ['ops_orders'] });
export const CUSTOMERS = partQuery(3, 'SELECT c.id AS link_1_k1, c.name FROM erp.public.customers c', ['customers']);
export const JOINED =
  '```sql\nSELECT c.name AS customer, SUM(o.amount) AS total FROM step_2 o JOIN step_3 c ON o.link_1 = c.link_1 GROUP BY c.name ORDER BY total DESC\n```';

type Rows = { columns: string[]; rows: unknown[][]; truncated?: boolean };
export const OPS_ROWS: Rows = { columns: ['link_1_k1', 'amount', 'orders'], rows: [[1, '150.50', '2'], [2, '80.00', '1'], [9, '7.00', '1']] };
export const CUSTOMER_ROWS: Rows = { columns: ['link_1_k1', 'name'], rows: [['1', 'Ana'], ['2', 'Berta'], ['3', 'Carla']] };

export interface CombinedInput extends Partial<RunInput> {
  replies?: Partial<Replies>;
  data?: Record<string, Rows>;
  elements?: SourceElement[];
  edges?: typeof OWN_EDGES;
  model?: unknown;
  modelSources?: typeof MODEL_SOURCES;
}

export async function askAcross(opts: CombinedInput = {}) {
  const { replies = {}, data = {}, elements = [link(CROSS_EDGE.relationshipName)], edges = [...OWN_EDGES, CROSS_EDGE], model = twoSourceModel(), modelSources = MODEL_SOURCES, ...run } = opts;
  const sources = new AnswerSources({ sources: modelSources, model, elements });
  const { service, resolver } = grounding(edges);
  const question = run.question ?? 'Total amount of the ops orders of each customer name';
  const pack = await buildPack(service, question, { databaseType: sources.commonDatabaseType, sources });
  const rows: Record<string, Rows> = { 'conn-ops': OPS_ROWS, 'conn-ventas': CUSTOMER_ROWS, ...data };
  return answer({
    at: { connectionId: '', databaseName: '', databaseType: sources.commonDatabaseType },
    combineInputRowCap: 10_000,
    result: (connectionId, _sql, cap) => {
      const own = rows[connectionId];
      return { ...own, rows: own.rows.slice(0, cap), truncated: own.truncated ?? own.rows.length > cap };
    },
    ...run,
    question,
    pack,
    resolver,
    state: { sources, ...run.state },
    replies: { route: analytical(), plan: planOf(['ops_orders', 'customers']), queries: { queries: [OPS_ORDERS, CUSTOMERS] }, combine: [JOINED], ...replies },
  } as RunInput);
}
