/** SMQ.16 (#324): schema drift (pure), failed-table bookkeeping and the graph scope helpers. */
import { field, shopModel } from '../../elements/__tests__/fixtures';
import { computeSchemaDrift, DriftCatalog, modelSchemas } from '../schema-drift';
import { isRegenerationPlan, outstandingFailedTables } from '../regeneration-types';
import { parseDatasetSource, tableKey } from '../../sources/dataset-source';
import { limitFindingsToRun, limitOutputToScope, scopedNode, METRICS_NOT_IN_SCOPE } from '../regeneration-graph';

const col = (name: string, dataType = 'text') => ({ name, dataType, nativeType: dataType, isNullable: true, isPrimaryKey: false });
const tbl = (name: string) => ({ name, schema: 'public', database: 'db', type: 'TABLE' as const });

function catalog(): DriftCatalog {
  return {
    schemas: new Map([['public', { status: 'checked', items: [tbl('customers'), tbl('orders'), tbl('payments')] }]]),
    columns: new Map<string, any>([
      ['public.customers', { status: 'checked', items: [col('customer_id'), col('name'), col('region'), col('email')] }],
      ['public.orders', { status: 'checked', items: [col('order_id'), col('customer_id'), col('amount', 'numeric'), col('order_date')] }],
    ]),
  };
}

describe('computeSchemaDrift', () => {
  it('lists new and removed tables, new and removed columns and changed types', () => {
    const drift = computeSchemaDrift(shopModel(), catalog(), ['public.payments']);
    expect(drift.status).toBe('checked');
    expect(drift.newTables).toEqual([{ table: 'public.payments', type: 'TABLE', previouslyFailed: true }]);
    expect(drift.removedTables).toEqual([{ dataset: 'notes', table: 'public.notes' }]);
    expect(drift.newColumns).toEqual([{ dataset: 'customers', table: 'public.customers', column: 'email', dataType: 'text' }]);
    expect(drift.removedColumns).toEqual([]);
    expect(drift.changedTypes).toEqual([
      { dataset: 'orders', table: 'public.orders', field: 'orders.amount', column: 'amount', modelType: 'text', liveType: 'numeric' },
    ]);
    expect(drift.counts).toEqual({ newTables: 1, removedTables: 1, newColumns: 1, removedColumns: 0, changedTypes: 1 });
  });

  it('reports a removed column, and skips computed fields', () => {
    const doc = shopModel();
    doc.semantic_model[0].datasets[0].fields.push(field('vip_flag'), { name: 'full', expression: { dialects: [{ dialect: 'ANSI_SQL', expression: 'a || b' }] } });
    const drift = computeSchemaDrift(doc, catalog());
    expect(drift.removedColumns).toEqual([{ dataset: 'customers', table: 'public.customers', field: 'customers.vip_flag', column: 'vip_flag' }]);
    expect(drift.uncheckedFields).toBe(1);
  });

  it('reads a name with a space, a hyphen or a leading digit as a column, stored raw or quoted (#614)', () => {
    const doc = shopModel();
    const quoted = { name: 'remapped', expression: { dialects: [{ dialect: 'ANSI_SQL', expression: '"Ship To"' }] } };
    doc.semantic_model[0].datasets[0].fields.push(field('Customer Name'), field('unit-price'), field('2024_total'), quoted);
    const c = catalog();
    const read = c.columns.get('public.customers') as any;
    read.items.push(col('Customer Name'), col('unit-price'), col('2024_total'), col('Ship To'));
    const drift = computeSchemaDrift(doc, c);
    expect(drift.removedColumns).toEqual([]);
    expect(drift.newColumns.map((x) => x.column)).toEqual(['email']);
    expect(drift.uncheckedFields).toBe(0);

    read.items = read.items.filter((x: any) => x.name !== 'unit-price');
    expect(computeSchemaDrift(doc, c).removedColumns).toEqual([
      { dataset: 'customers', table: 'public.customers', field: 'customers.unit-price', column: 'unit-price' },
    ]);
  });

  it('is inconclusive, never "no drift", when the catalog cannot be read', () => {
    const drift = computeSchemaDrift(shopModel(), {
      schemas: new Map([['public', { status: 'inconclusive', reasonCode: 'discovery_failed' }]]),
      columns: new Map([['public.orders', { status: 'inconclusive', reasonCode: 'permission_denied' }]]),
    });
    expect(drift.status).toBe('inconclusive');
    expect(drift.schemas).toEqual([{ schema: 'public', status: 'inconclusive', reasonCode: 'discovery_failed' }]);
    expect(drift.inconclusiveTables).toEqual([{ dataset: 'orders', table: 'public.orders', reasonCode: 'permission_denied' }]);
  });

  it('is partial when some reads fail', () => {
    const c = catalog();
    c.columns.set('public.orders', { status: 'inconclusive', reasonCode: 'discovery_failed' });
    expect(computeSchemaDrift(shopModel(), c).status).toBe('partial');
  });

  it('finds the schemas of the model', () => {
    expect(modelSchemas(shopModel())).toEqual(['public']);
  });
});

describe('regeneration types', () => {
  it('reads table names from sources', () => {
    expect(tableKey(parseDatasetSource({ source: 'DB."Public"."Orders"' })!)).toBe('public.orders');
    expect(parseDatasetSource({ source: 'db.Sales.Orders' })).toMatchObject({ schema: 'Sales', table: 'Orders' });
    expect(parseDatasetSource({ source: 'orders' })).toBeNull();
    expect(isRegenerationPlan({ kind: 'regeneration', scope: 'datasets', tables: [] })).toBe(true);
    expect(isRegenerationPlan(null)).toBe(false);
  });

  it('keeps a failed table outstanding until it is in the model, newest reason first', () => {
    const doc = shopModel();
    const runs = [
      { id: 'r2', report: { datasets: { failed: [{ table: 'public.payments', reasonCode: 'llm_error', message: 'm2' }] } } },
      { id: 'r1', report: { datasets: { failed: [{ table: 'public.payments', reasonCode: 'discovery_failed', message: 'm1' }, { table: 'public.orders', reasonCode: 'llm_error', message: 'x' }] } } },
      { id: 'r0', report: null },
    ];
    expect(outstandingFailedTables(doc, runs)).toEqual([{ table: 'public.payments', reasonCode: 'llm_error', message: 'm2', runId: 'r2' }]);
  });
});

describe('graph scope helpers', () => {
  const ctx: any = {
    kind: 'regeneration',
    scope: 'datasets',
    datasets: ['orders'],
    tables: ['public.orders'],
    includeMetrics: false,
    baseModelVersion: 1,
    semanticModelId: 'm1',
    base: shopModel(),
    baseRows: [],
  };
  const orders = shopModel().semantic_model[0].datasets[1];
  const state: any = { regeneration: ctx, datasets: [orders], relationships: [], regenerationOwned: ['field:orders.amount'] };

  it('gives relationship nodes the other datasets as context and cuts their output back', async () => {
    let seen: string[] = [];
    const node = scopedNode('prove_relationships', async (s) => {
      seen = s.datasets.map((d) => d.name);
      return {
        datasets: s.datasets,
        relationships: [
          { name: 'a', from: 'orders', to: 'customers', from_columns: [], to_columns: [] },
          { name: 'b', from: 'notes', to: 'customers', from_columns: [], to_columns: [] },
        ],
      } as any;
    });
    const out: any = await node(state);
    expect(seen.sort()).toEqual(['customers', 'notes', 'orders']);
    expect(out.datasets.map((d: any) => d.name)).toEqual(['orders']);
    expect(out.relationships.map((r: any) => r.name)).toEqual(['a']);
  });

  it('skips the metrics proposal unless asked, and records why', async () => {
    const node = scopedNode('propose_metrics', async () => {
      throw new Error('must not run');
    });
    const out: any = await node(state);
    expect(out.metricsProposal).toMatchObject({ answer: 'skipped', reason: METRICS_NOT_IN_SCOPE });
  });

  it('cuts candidates to those touching a table in scope', () => {
    const out: any = limitOutputToScope(
      'discover_relationships',
      {
        relationshipCandidates: [
          { fromSchema: 'public', fromTable: 'orders', toSchema: 'public', toTable: 'customers' },
          { fromSchema: 'public', fromTable: 'notes', toSchema: 'public', toTable: 'customers' },
        ],
      } as any,
      state,
    );
    expect(out.relationshipCandidates).toHaveLength(1);
  });

  it('keeps verify findings only for elements the run produced', () => {
    const out: any = limitFindingsToRun(
      {
        verifyFindings: [
          { elementKey: 'orders.amount', elementKind: 'field' },
          { elementKey: 'customers.name', elementKind: 'field' },
        ],
        review: { ran: true, findings: [{ elementKey: 'orders.amount', elementKind: 'field', message: 'x' }, { elementKey: 'customers', elementKind: 'dataset', message: 'y' }] },
      } as any,
      state,
    );
    expect(out.verifyFindings).toHaveLength(1);
    expect(out.review.findings).toHaveLength(1);
    expect(out.review.outOfScopeFindings).toBe(1);
  });

  it('is a no-op for a new model', async () => {
    const node = jestFn();
    await scopedNode('discover_relationships', node)({ regeneration: null } as any);
    expect(node.calls).toBe(1);
    expect(limitFindingsToRun({ verifyFindings: [1] } as any, { regeneration: null } as any)).toEqual({ verifyFindings: [1] });
  });
});

function jestFn() {
  const f: any = async () => {
    f.calls = (f.calls ?? 0) + 1;
    return {};
  };
  return f;
}
