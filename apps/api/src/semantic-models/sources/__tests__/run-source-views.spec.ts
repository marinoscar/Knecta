/** #646: the sources of a page of runs, read with two queries. */
import { describeRunSources } from '../run-source-views';

const A = 'aaaaaaaa-0000-4000-8000-000000000001';
const B = 'bbbbbbbb-0000-4000-8000-000000000002';
const run = (tables: [string, string][], semanticModelId: string | null = null) => ({
  semanticModelId,
  connectionId: tables[0]?.[0] ?? null,
  databaseName: tables[0]?.[1] ?? null,
  selectedTables: [],
  selection: tables.map(([connectionId, database]) => ({ connectionId, database, schema: 's', table: 't' })),
});
const setup = (modelSources: object[] = []) => ({
  dataConnection: {
    findMany: jest.fn(async (_args: any) => [{ id: A, name: 'Ventas', dbType: 'postgresql' }]),
  },
  semanticModelSource: { findMany: jest.fn(async (_args: any) => modelSources) },
});
const everything = async (connections: { connectionId: string }[]) => connections;
const viewsOf = (db: ReturnType<typeof setup>, runs: ReturnType<typeof run>[], usable = everything) => describeRunSources(db as any, runs, usable);

describe('describeRunSources', () => {
  it('asks once for the connections and once for the models, for names only', async () => {
    const db = setup();
    await viewsOf(db, [run([[A, 'x']], 'm1'), run([[A, 'x'], [B, 'y']], 'm1'), run([[B, 'y']], 'm2')]);
    expect(db.dataConnection.findMany.mock.calls).toEqual([
      [{ where: { id: { in: [A, B] } }, select: { id: true, name: true, dbType: true } }],
    ]);
    expect(db.semanticModelSource.findMany).toHaveBeenCalledTimes(1);
    expect(db.semanticModelSource.findMany.mock.calls[0][0].where).toEqual({ semanticModelId: { in: ['m1', 'm2'] } });
  });

  it('asks nothing for no runs', async () => {
    const db = setup();
    expect(await viewsOf(db, [])).toEqual([]);
    expect(db.dataConnection.findMany).not.toHaveBeenCalled();
    expect(db.semanticModelSource.findMany).not.toHaveBeenCalled();
  });

  it('takes keys from the model of each run only; a source of the whole connection reads all its databases', async () => {
    const db = setup([
      { semanticModelId: 'm1', key: 'ventas', connectionId: A, databaseName: null },
      { semanticModelId: 'm2', key: 'other', connectionId: A, databaseName: 'x' },
    ]);
    const views = await viewsOf(db, [run([[A, 'x'], [A, 'y'], [B, 'z']], 'm1'), run([[A, 'x']], 'm2'), run([[A, 'x']])]);
    expect(views.map((v) => v.map((s) => [s.key, s.connectionName, s.databaseName]))).toEqual([
      [['ventas', 'Ventas', 'x'], ['ventas', 'Ventas', 'y'], [null, null, 'z']],
      [['other', 'Ventas', 'x']],
      [[null, 'Ventas', 'x']],
    ]);
  });

  it('names a connection the model does not have only to a person who may use it, and asks once', async () => {
    const runs = [run([[A, 'x']], 'm1'), run([[A, 'y']], 'm1'), run([[A, 'x']], 'm2'), run([[A, 'x']])];
    const names = async (usable: jest.Mock) =>
      (await viewsOf(setup([{ semanticModelId: 'm2', key: 'ventas', connectionId: A, databaseName: 'x' }]), runs, usable)).map(([s]) => [s.connectionName, s.dbType]);
    const none = jest.fn(async () => []);
    // The runs of m1, whose model has no such source; the other two are its model's and its starter's
    expect(await names(none)).toEqual([[null, null], [null, null], ['Ventas', 'postgresql'], ['Ventas', 'postgresql']]);
    expect(none.mock.calls).toEqual([[[{ connectionId: A }]]]);
    expect(await names(jest.fn(everything))).toEqual(Array(4).fill(['Ventas', 'postgresql']));
  });
});
