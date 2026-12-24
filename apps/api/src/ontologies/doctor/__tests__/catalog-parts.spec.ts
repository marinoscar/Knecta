/** #648: what is read of a model with several sources, and what the warehouse layer says when a part cannot be read. */
import { Logger } from '@nestjs/common';
import { setDatasetQuery, setSourceKey } from '../../../semantic-models/sources/dataset-source';
import type { RunSource } from '../../../semantic-models/sources/run-sources';
import { catalogModelOf, catalogPartsOf, joinedSources, partOfDataset, sharedTableNames, type DoctorCatalog } from '../catalog-parts';
import { runSourceChecks } from '../checks/warehouse-checks';
import { buildDependencyIndex, type DependencyInput } from '../dependency-index';
import { judgeRun } from '../verdict';
import { dataset, doctorFixture, plainField } from './doctor-fixture';
import { engineError } from './fake-examination';
import { catalogReader, dropColumn, warehouseOf } from './fake-warehouse';

const source = (key: string, n: number, databaseName: string | null): RunSource => ({
  key,
  connectionId: `connection-${n}`,
  databaseName,
  dbType: 'postgresql',
});
const VENTAS = source('ventas', 1, 'warehouse');
const OPS = source('ops', 2, 'ops');
const SECRET = 'password authentication failed for user "ana" at db-host.internal';

const at = (name: string, address: string, key?: string) => {
  const d = dataset(name, 'x', [plainField('id')], { source: address });
  if (key) setSourceKey(d, key);
  return d;
};
const doc = (...datasets: object[]) => ({ semantic_model: [{ name: 'm', datasets }] });
const shapes = (parts: ReturnType<typeof catalogPartsOf>['parts']) =>
  parts.map((p) => ({ scope: p.scope, sourceKey: p.sourceKey, connectionId: p.connectionId, databaseName: p.databaseName, datasets: p.datasets }));

describe('catalogPartsOf', () => {
  it('a dataset whose query reads several sources is of no part, and is not unresolved (#676)', () => {
    const across: any = dataset('order_customers', 'x', [plainField('id')], {});
    setDatasetQuery(across, 'SELECT o.id FROM ventas.s.orders o JOIN ops.s.customers c ON c.id = o.id', ['ventas', 'ops']);
    const { parts, unresolved } = catalogPartsOf(doc(at('orders', 'warehouse.s.orders', 'ventas'), at('customers', 'ops.s.customers', 'ops'), across), [VENTAS, OPS]);
    // Nothing about it is unknown: the warehouse layer has no gap because of it
    expect(unresolved).toEqual([]);
    expect(parts.map((p) => p.datasets)).toEqual([['orders'], ['customers']]);
    for (const part of parts) expect(part.datasets).not.toContain('order_customers');
  });

  it('is one unnamed part for a model with one source', () => {
    const { parts, unresolved } = catalogPartsOf(doc(at('a', 'warehouse.s.a'), at('view', 'not a table')), [VENTAS]);
    expect(shapes(parts)).toEqual([{ scope: null, sourceKey: 'ventas', connectionId: 'connection-1', databaseName: 'warehouse', datasets: ['a', 'view'] }]);
    expect(unresolved).toEqual([]);
  });

  it('takes the database of the datasets for a source that covers every one, and one part per database', () => {
    const whole = source('wh', 1, null);
    expect(shapes(catalogPartsOf(doc(at('a', 'sales.s.a'), at('b', 'SALES.s.b')), [whole]).parts)).toEqual([
      expect.objectContaining({ scope: null, datasets: ['a', 'b'] }),
    ]);

    const two = catalogPartsOf(doc(at('a', 'sales.s.a'), at('b', 'crm.s.b'), at('view', 'not a table')), [whole]).parts;
    expect(shapes(two)).toEqual([
      expect.objectContaining({ scope: 'wh/sales', databaseName: 'sales', datasets: ['a', 'view'] }),
      expect.objectContaining({ scope: 'wh/crm', databaseName: 'crm', datasets: ['b'] }),
    ]);
    expect([...two[1].notRead].sort()).toEqual(['a', 'view']);
  });

  it('is one part per source, each named, and leaves out a dataset whose source cannot be told', () => {
    const model = doc(at('a', 'warehouse.s.a'), at('b', 'ops.s.b'), at('lost', 'elsewhere.s.lost'), at('gone', 'ops.s.gone', 'deleted'));
    const { parts, unresolved } = catalogPartsOf(model, [VENTAS, OPS]);
    expect(shapes(parts)).toEqual([
      expect.objectContaining({ scope: 'ventas', datasets: ['a'] }),
      expect.objectContaining({ scope: 'ops', connectionId: 'connection-2', databaseName: 'ops', datasets: ['b'] }),
    ]);
    expect(unresolved).toEqual(['lost', 'gone']);
    const catalog = { parts: parts.map((p) => ({ ...p, catalog: null as never })) };
    expect(partOfDataset(catalog, 'b')?.sourceKey).toBe('ops');
    expect(partOfDataset(catalog, 'lost')).toBeUndefined();
    expect(joinedSources(catalog, ['a', 'b'])).toEqual(['ventas', 'ops']);
    // With a dataset that is nowhere nothing is claimed about the join
    expect(joinedSources(catalog, ['a', 'lost'])).toEqual([]);
  });

  it('knows the tables that two parts write the same way, and reads the runs of its own source only', () => {
    const model = doc(at('a', 'x.s.t', 'ventas'), at('b', 'x.s.t', 'ops'));
    const { parts } = catalogPartsOf(model, [VENTAS, OPS]);
    expect([...sharedTableNames(model, { parts })]).toEqual(['x.s.t']);

    const target = catalogModelOf({ id: 'model-1', model }, parts[1], [VENTAS, OPS]);
    expect(target).toMatchObject({ connectionId: 'connection-2', databaseName: 'ops' });
    expect(target.isIn!({ connectionId: 'connection-2', database: 'ops', schema: 's', table: 't' })).toBe(true);
    expect(target.isIn!({ connectionId: 'connection-1', database: 'warehouse', schema: 's', table: 't' })).toBe(false);
  });
});

/** The Doctor fixture in `ventas`, `ops.hr.staff` in `ops`, and one dataset in neither. */
function input(): DependencyInput {
  return doctorFixture((i) => {
    const datasets = i.model.semantic_model[0].datasets;
    datasets.forEach((d) => setSourceKey(d, 'ventas'));
    const staff = dataset('staff', 'hr', [plainField('staff_id')], { source: 'ops.hr.staff' });
    setSourceKey(staff, 'ops');
    datasets.push(staff, dataset('lost', 'hr', [plainField('id')], { source: 'elsewhere.hr.lost' }));
    i.verifiedQueries = [];
  });
}

async function examine(vary: { ventas?: Parameters<typeof warehouseOf>[1]; ops?: Parameters<typeof warehouseOf>[1] }) {
  const i = input();
  const sources = [VENTAS, OPS];
  const only = (names: (name: string) => boolean) => {
    const own = JSON.parse(JSON.stringify(i)) as DependencyInput;
    own.model.semantic_model[0].datasets = own.model.semantic_model[0].datasets.filter((d) => names(d.name));
    return own;
  };
  const readers = {
    ventas: catalogReader(warehouseOf(only((n) => n !== 'staff' && n !== 'lost'), vary.ventas)),
    ops: catalogReader(warehouseOf(only((n) => n === 'staff'), vary.ops)),
  };
  const { parts, unresolved } = catalogPartsOf(i.model, sources);
  const catalog: DoctorCatalog = {
    parts: await Promise.all(
      parts.map(async (part) => ({
        ...part,
        catalog: await readers[part.sourceKey as 'ventas' | 'ops'].reader.read(catalogModelOf({ id: 'model-1', model: i.model }, part, sources)),
      })),
    ),
    unresolved,
  };
  const out = runSourceChecks({ model: i.model, catalog, index: buildDependencyIndex(i), renameSuggestion: true });
  const judged = judgeRun(
    [out.layer],
    out.findings.map((f, n) => ({ ...f, fingerprint: String(n), causedBy: null })),
  );
  return { out, judged, readers };
}

describe('runSourceChecks with a source that cannot be read', () => {
  const unresolvedFinding = expect.objectContaining({
    code: 'table_unreadable',
    severity: 'inconclusive',
    evidence: { reason: 'source_unresolved', datasets: ['lost'] },
  });
  let logged: string[];

  beforeEach(() => {
    logged = [];
    for (const level of ['log', 'warn', 'error', 'debug'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => void logged.push(args.map(String).join(' ')));
    }
  });
  afterEach(() => jest.restoreAllMocks());

  it('is never healthy, also when every table that was read is as stored', async () => {
    const { out, judged } = await examine({});
    expect(out.findings).toEqual([unresolvedFinding]);
    expect(out.layer.status).toBe('inconclusive');
    expect(judged.verdict).toBe('needs_attention');
  });

  it.each<[string, NonNullable<Parameters<typeof warehouseOf>[1]>, object]>([
    [
      'a connection that does not open',
      (w) => {
        w.schemaErrors.set('hr', engineError(SECRET));
        w.probe = { available: false, reasonCode: 'authentication_failed' };
      },
      { code: 'connection_unavailable', evidence: expect.objectContaining({ reason: 'authentication_failed', sourceKey: 'ops' }) },
    ],
    [
      'an engine with no catalog read',
      (w) => (w.supported = false),
      { evidence: expect.objectContaining({ sourceKey: 'ops' }) },
    ],
    [
      'a table whose columns cannot be listed',
      (w) => w.columnErrors.set('hr.staff', engineError(SECRET)),
      { code: 'table_unreadable', evidence: expect.objectContaining({ sourceKey: 'ops' }) },
    ],
  ])('%s is inconclusive, and the other source is still checked', async (_name, down, expected) => {
    const { out, judged, readers } = await examine({ ventas: (w) => dropColumn(w, 'sales.orders', 'amount'), ops: down });

    expect(out.findings).toContainEqual(expect.objectContaining({ severity: 'inconclusive', ...expected }));
    expect(out.findings).toContainEqual(expect.objectContaining({ code: 'column_removed', severity: 'breaking' }));
    expect(judged.verdict).toBe('needs_treatment');
    expect(readers.ventas.discovery.listColumns).toHaveBeenCalled();
    // Nothing of the warehouse's words, in findings or in the log
    expect(JSON.stringify(out) + logged.join('\n')).not.toMatch(/password|db-host|"ana"/);
  });

  it('with every source down examines nothing and is not healthy', async () => {
    const down: NonNullable<Parameters<typeof warehouseOf>[1]> = (w) => (w.supported = false);
    const { out, judged } = await examine({ ventas: down, ops: down });
    expect(out.layer).toMatchObject({ checked: 0 });
    expect(out.layer.status).not.toBe('ok');
    expect(judged.verdict).toBe('needs_attention');
  });
});
