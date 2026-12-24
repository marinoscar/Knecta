/**
 * #648: the Doctor reads each source of a model on its own connection. A table
 * with the same `schema.table` in another source is never compared with it.
 */
import { setSourceKey } from '../../../semantic-models/sources/dataset-source';
import { decideQuerySource } from '../../verified-queries/verified-query-source';
import { catalogModelOf, catalogPartsOf, type DoctorCatalog } from '../catalog-parts';
import { runModelChecks } from '../checks/model-checks';
import { runSourceQueryChecks } from '../checks/verified-query-checks';
import { runSourceChecks } from '../checks/warehouse-checks';
import { buildDependencyIndex, type DependencyInput } from '../dependency-index';
import { dataset, doctorFixture, plainField } from './doctor-fixture';
import { catalogReader, dropColumn, Warehouse, warehouseOf } from './fake-warehouse';

const SOURCES = [
  { key: 'ventas', connectionId: 'connection-1', connectionName: 'Ventas', databaseName: 'warehouse', dbType: 'postgresql' },
  { key: 'ops', connectionId: 'connection-2', connectionName: 'Ops', databaseName: 'ops', dbType: 'snowflake' },
];
const OPS = ['ops_customers', 'staff'];

/** The Doctor fixture in `ventas`, and `ops.crm.customers` and `ops.hr.staff` in `ops`. */
function input(): DependencyInput {
  return doctorFixture((i) => {
    const datasets = i.model.semantic_model[0].datasets;
    datasets.forEach((d) => setSourceKey(d, 'ventas'));
    const ops = [
      dataset('ops_customers', 'crm', [plainField('customer_id', 'customer_id', 'integer'), plainField('supplier_tier')], {
        source: 'ops.crm.customers',
      }),
      dataset('staff', 'hr', [plainField('staff_id'), plainField('team')], { source: 'ops.hr.staff' }),
    ];
    ops.forEach((d) => setSourceKey(d, 'ops'));
    datasets.push(...ops);
  });
}

function warehouseWith(i: DependencyInput, isOwn: (dataset: string) => boolean, vary?: (w: Warehouse) => void) {
  const own = { ...i, model: JSON.parse(JSON.stringify(i.model)) };
  own.model.semantic_model[0].datasets = own.model.semantic_model[0].datasets.filter((d: any) => isOwn(d.name));
  return warehouseOf(own, vary);
}

async function examine(vary: { ventas?: (w: Warehouse) => void; ops?: (w: Warehouse) => void } = {}, sql?: string) {
  const i = { ...input(), sources: SOURCES };
  if (sql) {
    const decision = decideQuerySource(i.model, SOURCES, sql);
    i.verifiedQueries = [
      { id: 'q1', status: 'active', sql, source: decision.status === 'source' ? { key: decision.source.key, dialect: 'postgresql' } : null },
    ];
  }
  const readers = {
    ventas: catalogReader(warehouseWith(i, (d) => !OPS.includes(d), vary.ventas)),
    ops: catalogReader(warehouseWith(i, (d) => OPS.includes(d), vary.ops)),
  };
  const { parts, unresolved } = catalogPartsOf(i.model, SOURCES);
  const catalog: DoctorCatalog = {
    parts: await Promise.all(
      parts.map(async (part) => ({
        ...part,
        catalog: await readers[part.sourceKey as 'ventas' | 'ops'].reader.read(catalogModelOf({ id: 'model-1', model: i.model }, part, SOURCES)),
      })),
    ),
    unresolved,
  };
  const index = buildDependencyIndex(i);
  return { i, index, catalog, readers, warehouse: runSourceChecks({ model: i.model, catalog, index, renameSuggestion: true }) };
}

describe('Ontology Doctor with two sources', () => {
  it('reads each source on its own connection and finds nothing when nothing changed', async () => {
    const { warehouse, readers } = await examine();
    expect(warehouse.findings).toEqual([]);
    expect(warehouse.layer.status).toBe('ok');
    expect(warehouse.layer.notes).toBeUndefined();
    expect(readers.ops.discovery.listTables.mock.calls.map((c: unknown[]) => c.slice(0, 3))).toEqual(
      expect.arrayContaining([
        ['connection-2', 'ops', 'crm'],
        ['connection-2', 'ops', 'hr'],
      ]),
    );
    expect(readers.ventas.discovery.listTables.mock.calls.map((c: unknown[]) => c[2])).not.toContain('hr');
  });

  it('a change of one source concerns its own datasets only, and names the source', async () => {
    const { warehouse } = await examine({
      ventas: (w) => {
        w.tables.delete('crm.customers');
        dropColumn(w, 'sales.orders', 'amount');
      },
    });
    expect(warehouse.findings.map((f) => `${f.code} ${f.subject.key} ${f.evidence.sourceKey}`).sort()).toEqual([
      'column_removed orders.amount ventas',
      'table_removed warehouse.crm.customers ventas',
    ]);
    expect(JSON.stringify(warehouse.findings)).not.toMatch(/ops_customers|supplier_tier|staff/);
  });

  it('a source that cannot be opened is one inconclusive finding, and the other one is examined', async () => {
    const { warehouse } = await examine({
      ventas: (w) => dropColumn(w, 'sales.orders', 'amount'),
      ops: (w) => {
        for (const schema of ['crm', 'hr']) w.schemaErrors.set(schema, new Error('down'));
        w.probe = { available: false, reasonCode: 'unreachable' };
      },
    });
    expect(warehouse.findings.map((f) => `${f.code} ${f.severity} ${f.subject.key}`).sort()).toEqual([
      'column_removed breaking orders.amount',
      'connection_unavailable inconclusive source:ops',
    ]);
    expect(warehouse.findings.find((f) => f.code === 'connection_unavailable')!.evidence).toEqual({
      reason: 'unreachable',
      sourceKey: 'ops',
      datasets: OPS,
      count: 2,
    });
  });

  it('the model checks look a dataset up in its own source', async () => {
    const { i, index, catalog } = await examine();
    const out = runModelChecks({ model: i.model, catalog, index, elements: [] });
    expect(out.findings).toEqual([]);
  });

  it('a verified query is compared with the source its tables are in', async () => {
    const run = async (vary: Parameters<typeof examine>[0], sql: string) => {
      const { i, index, catalog } = await examine(vary, sql);
      return runSourceQueryChecks({ model: i.model, catalog, index, queries: [{ id: 'q1', status: 'active', hasValidationError: false, decision: decideQuerySource(i.model, SOURCES, sql) }] });
    };
    const drop = { ops: (w: Warehouse) => dropColumn(w, 'hr.staff', 'staff_id') };
    expect((await run({}, 'SELECT staff_id FROM hr.staff')).layer.status).toBe('ok');
    expect((await run(drop, 'SELECT staff_id FROM hr.staff')).findings.map((f) => f.code)).toEqual(['verified_query_will_fail']);

    const across = await run(drop, 'SELECT s.staff_id FROM hr.staff s JOIN sales.orders o ON o.order_id = s.staff_id');
    expect(across.findings).toEqual([]);
    expect(across.layer).toMatchObject({ status: 'inconclusive', notes: ['queries_not_compared:1'] });
  });
});
