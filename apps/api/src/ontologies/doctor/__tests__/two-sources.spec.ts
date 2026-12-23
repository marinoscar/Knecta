/**
 * #639: the Doctor reads the first source of a model. A table with the same
 * `schema.table` in another source is not looked up in it: nothing there is
 * "removed" or "changed"; it is `inconclusive`.
 */
import { setSourceKey } from '../../../semantic-models/sources/dataset-source';
import { runModelChecks } from '../checks/model-checks';
import { runVerifiedQueryChecks } from '../checks/verified-query-checks';
import { runWarehouseChecks } from '../checks/warehouse-checks';
import { CatalogReader } from '../catalog-reader.service';
import type { DependencyInput } from '../dependency-index';
import { DATABASE, dataset, doctorFixture, plainField, withQueries } from './doctor-fixture';
import { catalogModel, catalogReader, dropColumn, indexOf, Warehouse, warehouseOf } from './fake-warehouse';

const SOURCES = [
  { key: 'ventas', connectionId: 'connection-1', databaseName: 'warehouse' },
  { key: 'ops', connectionId: 'connection-2', databaseName: 'ops' },
];

/** The Doctor fixture in `ventas`, and `ops.crm.customers` and `ops.hr.staff` in `ops`. */
function input(): DependencyInput {
  return doctorFixture((i) => {
    const datasets = i.model.semantic_model[0].datasets;
    datasets.forEach((d) => setSourceKey(d, 'ventas'));
    const ops = [
      dataset('ops_customers', 'crm', [plainField('customer_id', 'customer_id', 'integer'), plainField('supplier_tier')], {
        source: 'ops.crm.customers',
      }),
      dataset('staff', 'hr', [plainField('staff_id')], { source: 'ops.hr.staff' }),
    ];
    ops.forEach((d) => setSourceKey(d, 'ops'));
    datasets.push(...ops);
  });
}

/** The first source holds the tables of its own datasets only. */
function firstWarehouse(i: DependencyInput, vary?: (w: Warehouse) => void) {
  const own = { ...i, model: JSON.parse(JSON.stringify(i.model)) };
  own.model.semantic_model[0].datasets = own.model.semantic_model[0].datasets.filter((d: any) => !['ops_customers', 'staff'].includes(d.name));
  return warehouseOf(own, vary);
}

async function examine(vary?: (w: Warehouse) => void) {
  const i = input();
  const { reader, discovery } = catalogReader(firstWarehouse(i, vary));
  const catalog = await (reader as CatalogReader).read({ ...catalogModel(i), sources: SOURCES });
  const warehouse = runWarehouseChecks({ model: i.model, catalog, index: indexOf(i), renameSuggestion: true });
  return { i, catalog, warehouse, discovery };
}

describe('Ontology Doctor with two sources', () => {
  it('reads nothing for the other source and lists its datasets as not read', async () => {
    const { catalog, discovery } = await examine();
    expect(catalog.datasetsNotRead).toEqual(['ops_customers', 'staff']);
    expect(catalog.datasetsWithoutTable).toEqual([]);
    expect(catalog.missingTables).toEqual([]);
    expect(discovery.listTables.mock.calls.map((c: unknown[]) => c[2])).not.toContain('hr');
  });

  it('says `inconclusive`, never "removed", and notes how many datasets it did not read', async () => {
    const { warehouse } = await examine();
    expect(warehouse.findings).toEqual([]);
    expect(warehouse.layer).toMatchObject({ status: 'inconclusive' });
    expect(JSON.stringify(warehouse.layer)).toContain('datasets_in_other_source:2');
  });

  it('a change of the first source’s table concerns its own datasets only', async () => {
    const { warehouse } = await examine((w) => {
      w.tables.delete('crm.customers');
      dropColumn(w, 'sales.orders', 'amount');
    });
    expect(warehouse.findings.map((f) => `${f.code} ${f.subject.key}`).sort()).toEqual([
      'column_removed orders.amount',
      'table_removed warehouse.crm.customers',
    ]);
    expect(warehouse.findings.find((f) => f.code === 'table_removed')!.evidence.datasets).toEqual(['customers']);
    expect(JSON.stringify(warehouse.findings)).not.toMatch(/ops_customers|supplier_tier|staff/);
  });

  it('the model checks compare no field of the other source with the first', async () => {
    const { i, catalog } = await examine();
    const out = runModelChecks({ model: i.model, catalog, index: indexOf(i), elements: [] });
    expect(JSON.stringify(out.findings)).not.toMatch(/supplier_tier|staff_id/);
  });

  it('a verified query over a table of the other source is not compared, not called broken', async () => {
    const { i, catalog } = await examine();
    const withQuery = { ...i, verifiedQueries: [...i.verifiedQueries] };
    withQueries(withQuery, 'SELECT staff_id FROM hr.staff');
    const out = runVerifiedQueryChecks({
      model: i.model,
      databaseName: DATABASE,
      catalog,
      index: indexOf(withQuery),
      queries: [{ id: 'q1', status: 'active', hasValidationError: false }],
    });
    expect(out.findings).toEqual([]);
    expect(out.layer.status).toBe('inconclusive');
    expect(JSON.stringify(out.layer)).toContain('queries_not_compared:1');
  });
});
