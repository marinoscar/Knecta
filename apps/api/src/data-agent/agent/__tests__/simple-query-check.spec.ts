/**
 * DA2.13 (#121) — the simple tier's checks, the router prompt and routing.
 */
import {
  checkQuotedColumns,
  checkSimpleQuery,
  findUnlistedTables,
  SimpleCheckContext,
  stripSqlLiterals,
} from '../utils/simple-query-check';
import { buildRouterPrompt, buildRouterInstructions, buildPlannerEscalationSection } from '../prompts/router.prompt';
import { buildPlannerPrompt } from '../prompts/planner.prompt';
import { routeAfterRouter, routeAfterValidate } from '../graph';
import { planFromRouterQuery } from '../nodes/router.node';
import { buildResultCaveats } from '../utils/result-caveats';
import { phaseForTrace } from '../phase-models';
import type { RouterQuery } from '../types';

// Star: line_items → orders → customers; line_items → products; stock → products
const edges = [
  { relationshipName: 'line_order', fromDataset: 'line_items', toDataset: 'orders', fromColumns: ['order_id'], toColumns: ['order_id'] },
  { relationshipName: 'order_customer', fromDataset: 'orders', toDataset: 'customers', fromColumns: ['customer_id'], toColumns: ['customer_id'] },
  { relationshipName: 'line_product', fromDataset: 'line_items', toDataset: 'products', fromColumns: ['product_id'], toColumns: ['product_id'] },
  { relationshipName: 'stock_product', fromDataset: 'stock', toDataset: 'products', fromColumns: ['product_id'], toColumns: ['product_id'] },
];
const yaml = (name: string, fields: string[]) => `name: ${name}\nfields:\n${fields.map((f) => `  - name: ${f}`).join('\n')}\n`;
const schemas = [
  { name: 'line_items', source: 's.line_items', yaml: yaml('line_items', ['order_id', 'product_id', 'quantity', 'unit_price']) },
  { name: 'orders', source: 's.orders', yaml: yaml('orders', ['order_id', 'customer_id', 'shipping_cost']) },
  { name: 'customers', source: 's.customers', yaml: yaml('customers', ['customer_id', 'state']) },
  { name: 'products', source: 's.products', yaml: yaml('products', ['product_id', 'category']) },
  { name: 'stock', source: 's.stock', yaml: yaml('stock', ['product_id', 'on_hand']) },
];

function ctx(resolution: any = { status: 'ok', tree: { datasets: [], bridgeDatasets: [], edges: [] } }): SimpleCheckContext {
  const names = schemas.map((s) => s.name);
  return {
    topology: { datasets: names, edges },
    resolveName: (n) => names.find((x) => x.toLowerCase() === n.toLowerCase()) ?? null,
    datasets: new Map(schemas.map((s) => [s.name, s])),
    resolve: jest.fn().mockResolvedValue(resolution),
  };
}

function q(overrides: Partial<RouterQuery>): RouterQuery {
  return {
    sql: 'SELECT 1',
    description: '',
    datasetsUsed: [],
    relationshipsUsed: [],
    measureDatasets: [],
    groupByColumns: [],
    expectedColumns: [],
    reconcileSql: null,
    chart: null,
    assumptions: [],
    ...overrides,
  };
}

const CATEGORY_SQL =
  'SELECT p."category", SUM(li."quantity" * li."unit_price") AS "revenue" FROM s.line_items li JOIN s.products p ON li."product_id" = p."product_id" GROUP BY p."category"';

describe('checkSimpleQuery', () => {
  it('accepts declared joins that connect the datasets, known columns and a safe tree', async () => {
    const r = await checkSimpleQuery(
      q({ sql: CATEGORY_SQL, datasetsUsed: ['line_items', 'products'], relationshipsUsed: ['line_product'], measureDatasets: ['line_items'] }),
      ctx(),
    );
    expect(r.violations).toEqual([]);
    expect(r.fanOut?.classification).toBe('safe');
    expect(r.tree?.edges.map((e) => e.relationshipName)).toEqual(['line_product']);
  });

  it('rejects an undeclared relationship and an unknown dataset', async () => {
    const r = await checkSimpleQuery(
      q({ datasetsUsed: ['line_items', 'suppliers'], relationshipsUsed: ['line_supplier'] }),
      ctx(),
    );
    expect(r.violations.join(' ')).toContain('suppliers are not in the ontology');
    expect(r.violations.join(' ')).toContain('"line_supplier" is not declared');
  });

  it('reports missing bridge tables from the resolver when the joins do not connect the datasets', async () => {
    const resolution = {
      status: 'ok',
      tree: { datasets: ['line_items', 'customers', 'orders'], bridgeDatasets: ['orders'], edges: [edges[0], edges[1]] },
    };
    const c = ctx(resolution);
    const r = await checkSimpleQuery(q({ datasetsUsed: ['line_items', 'customers'], relationshipsUsed: [] }), c);
    expect(c.resolve).toHaveBeenCalledWith(['line_items', 'customers']);
    expect(r.violations[0]).toContain('customers is not joined to line_items');
    expect(r.violations[0]).toContain('Missing bridge tables: orders');
  });

  it('reports "no declared path" when the resolver finds none', async () => {
    const r = await checkSimpleQuery(
      q({ datasetsUsed: ['customers', 'stock'] }),
      ctx({ status: 'not_connected', disconnected: [['customers', 'stock']] }),
    );
    expect(r.violations[0]).toContain('no relationship path between customers and stock');
  });

  it('rejects a relationship whose datasets are not both listed', async () => {
    const r = await checkSimpleQuery(q({ datasetsUsed: ['line_items'], relationshipsUsed: ['line_order'] }), ctx());
    expect(r.violations[0]).toContain('datasetsUsed does not list both');
  });

  it('rejects a table the SQL reads without listing its dataset (undeclared join)', async () => {
    const r = await checkSimpleQuery(
      q({ sql: CATEGORY_SQL + ' JOIN s.stock st ON st."product_id" = p."product_id"', datasetsUsed: ['line_items', 'products'], relationshipsUsed: ['line_product'] }),
      ctx(),
    );
    expect(r.violations.join(' ')).toContain('The SQL reads stock');
  });

  it('classifies fan-out and requires reconcileSql when not safe', async () => {
    // shipping_cost (orders) summed after joining to line_items: one-to-many from orders
    const base = {
      sql: 'SELECT SUM(o."shipping_cost") AS "shipping" FROM s.orders o JOIN s.line_items li ON li."order_id" = o."order_id"',
      datasetsUsed: ['orders', 'line_items'],
      relationshipsUsed: ['line_order'],
      measureDatasets: ['orders'],
    };
    const bad = await checkSimpleQuery(q(base), ctx());
    expect(bad.fanOut?.classification).toBe('fan_out');
    expect(bad.violations[0]).toContain('Fan-out (fan_out)');
    const ok = await checkSimpleQuery(q({ ...base, reconcileSql: 'SELECT SUM("shipping_cost") AS "shipping" FROM s.orders' }), ctx());
    expect(ok.violations).toEqual([]);
  });

  it('classifies two facts meeting through a shared dimension as multi_fact', async () => {
    const r = await checkSimpleQuery(
      q({
        sql: 'SELECT 1',
        datasetsUsed: ['line_items', 'products', 'stock'],
        relationshipsUsed: ['line_product', 'stock_product'],
        measureDatasets: ['line_items', 'stock'],
      }),
      ctx(),
    );
    expect(r.fanOut?.classification).toBe('multi_fact');
    expect(r.violations[0]).toContain('Fan-out (multi_fact)');
  });
});

describe('column check', () => {
  it('flags a quoted identifier that no schema, table or alias explains', () => {
    const v = checkQuotedColumns(CATEGORY_SQL.replace('"category"', '"categry"'), [schemas[0], schemas[3]]);
    expect(v[0]).toContain('"categry"');
  });

  it('accepts output aliases, CTE names, table aliases and qualifiers; ignores string literals', () => {
    const sql =
      'WITH "per_cat" AS (SELECT p."category", SUM(li."quantity") AS "units" FROM s.line_items li JOIN s.products "p" ON li."product_id" = p."product_id" GROUP BY 1) ' +
      `SELECT "category", "units" FROM "per_cat" WHERE "category" <> 'a "quoted" text'`;
    expect(checkQuotedColumns(sql, [schemas[0], schemas[3]])).toEqual([]);
    expect(stripSqlLiterals(`SELECT 'it''s "x"' -- "y"\n`)).not.toContain('"x"');
  });

  it('finds schema-qualified pack tables not listed in datasetsUsed', () => {
    expect(findUnlistedTables('select * from "s"."orders"', new Set(['line_items']), schemas)).toEqual(['orders']);
    expect(findUnlistedTables('select * from s.orders_archive', new Set(), [schemas[1]])).toEqual([]);
  });
});

describe('router prompt', () => {
  const input = {
    databaseType: 'postgresql',
    clarificationRound: 0,
    datasets: [{ name: 'orders', description: 'Orders', source: 's.orders', yaml: 'name: orders' }],
    otherDatasetNames: ['stock'],
    relationships: [edges[1]],
    semanticContext: null,
    userPreferences: [{ key: 'currency', value: 'USD' }],
    previousTurn: null,
    conversationContext: 'User asked about revenue before.',
  };

  it('puts the stable instructions first and the context pack last (prompt caching)', () => {
    const prompt = buildRouterPrompt(input);
    const other = buildRouterPrompt({ ...input, datasets: [], conversationContext: 'different' });
    const instructions = buildRouterInstructions('postgresql', 0);
    expect(prompt.startsWith(instructions)).toBe(true);
    expect(other.startsWith(instructions)).toBe(true);
    const at = (s: string) => prompt.indexOf(s);
    expect(at('## Available Datasets')).toBeGreaterThan(at('## Clarification Decision Framework'));
    expect(at('order_customer')).toBeGreaterThan(at('## Available Datasets'));
    expect(at('## Previous Conversation')).toBeGreaterThan(at('order_customer'));
  });

  it('carries the Planner clarification rules unchanged', () => {
    const planner = buildPlannerPrompt('', [], [], [], 1);
    const start = planner.indexOf('## Clarification Decision Framework');
    const end = planner.indexOf('Prioritize questions by impact');
    const rules = planner.slice(start, end);
    expect(rules.length).toBeGreaterThan(1000);
    expect(buildRouterPrompt({ ...input, clarificationRound: 1 })).toContain(rules);
  });

  it('states the round limit', () => {
    expect(buildRouterInstructions('postgresql', 3)).toContain('ROUND LIMIT REACHED');
  });

  it('gives the Planner the diagnosis only after an escalation', () => {
    expect(buildPlannerEscalationSection(null)).toBe('');
    expect(buildPlannerEscalationSection({ fastPath: true, escalated: false })).toBe('');
    const s = buildPlannerEscalationSection({ fastPath: true, escalated: true, escalationReason: 'failed twice', violations: ['bad join'] });
    expect(s).toContain('failed twice');
    expect(s).toContain('- bad join');
  });
});

describe('routing functions', () => {
  const routing = (tier: any) => ({ fastPath: true, route: tier, tier, escalated: false, repairs: 0 });

  it('routes after the router', () => {
    expect(routeAfterRouter({ routing: routing('clarify'), plan: { shouldClarify: true, clarificationQuestions: [{}] } } as any)).toBe('__end__');
    expect(routeAfterRouter({ routing: routing('conversational'), plan: { complexity: 'conversational' } } as any)).toBe('explainer');
    expect(routeAfterRouter({ routing: routing('simple'), routerQuery: { sql: 'SELECT 1' } } as any)).toBe('validate');
    expect(routeAfterRouter({ routing: routing('analytical') } as any)).toBe('planner');
    expect(routeAfterRouter({ routing: routing('simple'), routerQuery: null } as any)).toBe('planner');
  });

  it('routes after validation: executor when it passed, planner after an escalation', () => {
    expect(routeAfterValidate({ routing: routing('simple'), querySpecs: [{}] } as any)).toBe('executor');
    expect(routeAfterValidate({ routing: { ...routing('analytical'), escalated: true }, querySpecs: null } as any)).toBe('planner');
  });

  it('the repair call of the validate phase uses the repair model', () => {
    expect(phaseForTrace({ phase: 'validate', purpose: 'simple_query_repair' })).toBe('repair');
    expect(phaseForTrace({ phase: 'router', purpose: 'route' })).toBe('router');
  });
});

describe('synthesized plan and caveats', () => {
  it('builds a one-step SQL plan from the router query', () => {
    const plan = planFromRouterQuery(
      { intent: 'units by category', ambiguities: [], confidenceLevel: 'high', followUpOf: null },
      q({ description: 'Units per category', datasetsUsed: ['line_items', 'products'], groupByColumns: ['category'], assumptions: ['all years'], chart: { type: 'bar', x: 'category', y: ['units'], title: 't' } }),
    );
    expect(plan).toMatchObject({
      complexity: 'simple',
      grain: 'per category',
      steps: [{ id: 1, strategy: 'sql', datasets: ['line_items', 'products'], chartType: 'bar' }],
    });
    expect(plan.ambiguities).toEqual([{ question: 'Assumption made while writing the query', assumption: 'all years' }]);
  });

  it('states a simple-tier repair and an escalation as caveats', () => {
    const repaired = buildResultCaveats([], null, { fastPath: true, route: 'simple', tier: 'simple', escalated: false, repairs: 1 });
    expect(repaired.join(' ')).toContain('repaired automatically');
    const escalated = buildResultCaveats([], null, {
      fastPath: true,
      route: 'simple',
      tier: 'analytical',
      escalated: true,
      escalationReason: 'x'.repeat(500),
      repairs: 1,
    });
    expect(escalated).toHaveLength(1);
    expect(escalated[0]).toContain('multi-step pipeline');
    expect(escalated[0].length).toBeLessThan(450);
    expect(buildResultCaveats([], null, null)).toEqual([]);
  });
});
