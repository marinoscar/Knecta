/** OD.4 (#572): every finding of the semantic model layer, on the fixture ontology. */
import { createHash } from 'crypto';
import * as validator from '../../../semantic-models/agent/validation/structural-validator';
import { ModelElementRow, runModelChecks } from '../checks/model-checks';
import type { DependencyInput } from '../dependency-index';
import type { RawFinding } from '../doctor.types';
import { computedField, datasetIn, doctorFixture, metric, relationship } from './doctor-fixture';
import { dropColumn, indexOf, readCatalog, Warehouse, warehouseOf, oneSourceCatalog } from './fake-warehouse';

jest.mock('../../../semantic-models/agent/validation/structural-validator', () => {
  const actual = jest.requireActual('../../../semantic-models/agent/validation/structural-validator');
  return { ...actual, validateAndFixModel: jest.fn(actual.validateAndFixModel) };
});

const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const lines = (findings: RawFinding[]) => findings.map((f) => `${f.code} ${f.severity} ${f.subject.key}`);

async function check(
  input: DependencyInput = doctorFixture(),
  { vary, elements = [], withCatalog = true }: { vary?: (w: Warehouse) => void; elements?: ModelElementRow[]; withCatalog?: boolean } = {},
) {
  const catalog = withCatalog ? oneSourceCatalog(input, await readCatalog(input, warehouseOf(input, vary))) : null;
  return runModelChecks({ model: input.model, catalog, index: indexOf(input), elements });
}

const element = (kind: string, key: string, over: Partial<ModelElementRow> = {}): ModelElementRow => ({
  kind,
  key,
  checkStatus: 'failed',
  reasonCode: null,
  reviewStatus: 'accepted',
  inModel: true,
  ...over,
});

describe('runModelChecks', () => {
  it('is ok with no finding on a sound model', async () => {
    const result = await check();
    expect(result.findings).toEqual([]);
    expect(result.layer).toMatchObject({ layer: 'semantic_model', status: 'ok' });
    expect(result.layer.checked).toBeGreaterThan(5);
  });

  it('raises model_schema_invalid as degraded, with pointers only', async () => {
    const input = doctorFixture((i) => Object.assign(datasetIn(i, 'customers'), { colour: 'Lucía Hernández' }));
    const result = await check(input);
    expect(lines(result.findings)).toEqual(['model_schema_invalid degraded ontology']);
    expect(result.findings[0].evidence.count).toBeGreaterThan(0);
    expect(JSON.stringify(result.findings[0].evidence)).not.toContain('Lucía');
    expect(result.layer.status).toBe('issues');
  });

  it('raises model_rule_broken as breaking on the element the rule is about', async () => {
    const input = doctorFixture((i) => {
      i.model.semantic_model[0].relationships!.push(relationship('to_nowhere', 'orders', ['order_id'], 'nowhere', ['id']));
    });
    const result = await check(input);
    const broken = result.findings.filter((f) => f.code === 'model_rule_broken');
    expect(lines(broken)).toEqual(['model_rule_broken breaking to_nowhere']);
    expect(broken[0].subject.kind).toBe('relationship');
    expect(broken[0].evidence.count).toBe(1);
  });

  it('raises model_rule_broken as inconclusive when the validator cannot run', async () => {
    jest.mocked(validator.validateAndFixModel).mockImplementationOnce(() => {
      throw new Error('boom');
    });
    const result = await check();
    expect(lines(result.findings)).toEqual(['model_rule_broken inconclusive ontology']);
    expect(result.findings[0].evidence).toEqual({ reason: 'check_failed' });
    expect(result.layer.status).toBe('inconclusive');
  });

  it('raises metric_unresolved as breaking for a metric that names nothing', async () => {
    const input = doctorFixture((i) => i.model.semantic_model[0].metrics!.push(metric('Ghost', 'SUM(orders.vanished)')));
    const result = await check(input);
    expect(lines(result.findings)).toEqual(['metric_unresolved breaking Ghost']);
    expect(result.findings[0].evidence).toEqual({ count: 1, missing: ['orders.vanished'] });
  });

  it('raises metric_unresolved as inconclusive for a metric that cannot be read', async () => {
    const input = doctorFixture((i) => i.model.semantic_model[0].metrics!.push(metric('Broken', "SUM(('Lucía")));
    const result = await check(input);
    expect(lines(result.findings)).toEqual(['metric_unresolved inconclusive Broken']);
    expect(JSON.stringify(result.findings)).not.toContain('Lucía');
    expect(result.layer.status).toBe('inconclusive');
  });

  it('raises computed_field_unresolved as breaking for a column the live table does not have', async () => {
    const input = doctorFixture((i) => datasetIn(i, 'orders').fields!.push(computedField('net', 'amount - discount')));
    const result = await check(input);
    expect(lines(result.findings)).toEqual(['computed_field_unresolved breaking orders.net']);
    expect(result.findings[0].evidence).toEqual({ count: 1, missing: ['orders.discount'] });
  });

  it('raises computed_field_unresolved as inconclusive for an expression that cannot be read', async () => {
    const input = doctorFixture((i) => datasetIn(i, 'orders').fields!.push(computedField('odd', '(((')));
    const result = await check(input);
    expect(lines(result.findings)).toEqual(['computed_field_unresolved inconclusive orders.odd']);
  });

  it.each([
    ['no catalog was read', { withCatalog: false }],
    ['the table is refused', { vary: (w: Warehouse) => w.columnErrors.set('sales.orders', new Error('denied')) }],
    [
      'the column is hidden',
      {
        vary: (w: Warehouse) => {
          dropColumn(w, 'sales.orders', 'amount');
          w.access = [{ schema: 'sales', table: 'orders', readable: true, unreadableColumns: ['amount'] }];
        },
      },
    ],
  ])('does not call a computed field broken or healthy when %s', async (_name, options) => {
    const input = doctorFixture((i) => datasetIn(i, 'orders').fields!.push(computedField('vat', 'amount * 2')));
    const result = await check(input, options);
    expect(result.findings).toEqual([]);
    expect(result.layer.status).toBe('inconclusive');
    expect(result.layer.notes).toEqual(['computed_fields_not_compared:1', 'stored_checks_not_run:6']);
  });

  it('keeps only the code of an unresolved reason, never the parser text', async () => {
    const input = doctorFixture((i) => datasetIn(i, 'orders').fields!.push(computedField('net', 'amount * 2')));
    const index = indexOf(input);
    const reason = 'parse_error: unexpected token in SUM(orders.secret_margin)';
    index.unresolved.push({ kind: 'metric', key: 'Margin', reason }, { kind: 'computed_field', key: 'orders.net', reason });
    const result = runModelChecks({ model: input.model, catalog: oneSourceCatalog(input, await readCatalog(input, warehouseOf(input))), index, elements: [] });
    expect(lines(result.findings).sort()).toEqual(['computed_field_unresolved inconclusive orders.net', 'metric_unresolved inconclusive Margin']);
    expect(result.findings.map((f) => f.evidence)).toEqual([{ reason: 'parse_error' }, { reason: 'parse_error' }]);
    expect(JSON.stringify(result)).not.toMatch(/secret_margin|SUM|unexpected/);
  });

  it('raises the stored failed checks of in-model, not rejected elements', async () => {
    const result = await check(doctorFixture(), {
      elements: [
        element('relationship', 'orders_to_customers', { reasonCode: 'join_empty' }),
        element('metric', 'Revenue by region', { reviewStatus: 'needs_review' }),
        element('metric', 'Customers per region', { reviewStatus: 'rejected' }),
        element('relationship', 'gone', { inModel: false }),
        element('relationship', 'fine', { checkStatus: 'passed' }),
        element('field', 'orders.amount'),
      ],
    });
    expect(lines(result.findings)).toEqual([
      'metric_check_failed degraded Revenue by region',
      'relationship_check_failed degraded orders_to_customers',
    ]);
    expect(result.findings[1].evidence).toEqual({ reason: 'join_empty' });
    expect(result.layer.status).toBe('issues');
  });

  /** A row that passed for every relationship and metric of the fixture; `over` changes some by key. */
  const allChecked = (over: Record<string, Partial<ModelElementRow>> = {}) =>
    [
      ...['customers_to_sales_regions', 'orders_to_customers', 'shipments_to_orders', 'invoices_to_orders'].map((key) => ['relationship', key]),
      ...['Revenue by region', 'Customers per region'].map((key) => ['metric', key]),
    ].map(([kind, key]) => element(kind, key, { checkStatus: 'passed', ...over[key] }));

  it('raises the stored checks without a result of in-model, not rejected elements, with the reason code only (#627)', async () => {
    const inconclusive = { checkStatus: 'inconclusive' };
    const result = await check(doctorFixture(), {
      elements: allChecked({
        orders_to_customers: { ...inconclusive, reasonCode: 'no_rows' },
        shipments_to_orders: { ...inconclusive, reviewStatus: 'rejected' },
        invoices_to_orders: { ...inconclusive, inModel: false },
        'Revenue by region': { ...inconclusive, reviewStatus: 'needs_review' },
      }),
    });
    expect(lines(result.findings)).toEqual([
      'metric_check_inconclusive inconclusive Revenue by region',
      'relationship_check_inconclusive inconclusive orders_to_customers',
    ]);
    expect(result.findings.map((f) => f.evidence)).toEqual([{}, { reason: 'no_rows' }]);
    expect(result.layer.status).toBe('inconclusive');
    expect(result.layer.notes).toBeUndefined();
  });

  it('adds no stored check without a result to an element that has a finding already', async () => {
    const input = doctorFixture((i) => i.model.semantic_model[0].metrics!.push(metric('Ghost', 'SUM(orders.vanished)')));
    const result = await check(input, { elements: [...allChecked(), element('metric', 'Ghost', { checkStatus: 'inconclusive', reasonCode: 'dry_run_error' })] });
    expect(lines(result.findings)).toEqual(['metric_unresolved breaking Ghost']);
  });

  it('counts what was never checked in a note and stays ok (#627)', async () => {
    const all = allChecked({ orders_to_customers: { checkStatus: 'not_checked' } });
    expect((await check(doctorFixture(), { elements: all })).layer).toMatchObject({ status: 'ok', notes: ['stored_checks_not_run:1'] });
    // No row counts too: a model from before the checks existed
    expect((await check(doctorFixture(), { elements: all.slice(0, 4) })).layer).toMatchObject({ status: 'ok', notes: ['stored_checks_not_run:3'] });
    expect((await check(doctorFixture(), { elements: allChecked() })).layer.notes).toBeUndefined();
  });

  it('never changes the stored model, although the validator repairs its copy', async () => {
    const input = doctorFixture((i) => datasetIn(i, 'orders').fields!.push(computedField('net', 'amount - discount')));
    const before = hash(input.model);
    await check(input, { elements: [element('metric', 'Revenue by region')] });
    expect(hash(input.model)).toBe(before);
  });

  it('does not throw on a document that is not a model', () => {
    const input = doctorFixture();
    input.model = {} as never;
    const result = runModelChecks({ model: {}, catalog: null, index: indexOf(input), elements: [] });
    expect(result.findings.map((f) => f.code)).toEqual(expect.arrayContaining(['model_rule_broken', 'model_schema_invalid']));
  });
});
