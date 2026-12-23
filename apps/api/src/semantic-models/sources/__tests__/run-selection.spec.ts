/** #638: the selection of a generation run. */
import {
  normalizeSelection,
  runSelectionColumns,
  selectionOfLegacyBody,
  selectionOfRun,
  sourcesOfSelection,
  multiSourceRefusal,
} from '../run-selection';

const A = 'aaaaaaaa-0000-4000-8000-000000000001';
const B = 'bbbbbbbb-0000-4000-8000-000000000002';
const ref = (connectionId: string, database: string, schema: string, table: string) => ({ connectionId, database, schema, table });

describe('run selection', () => {
  it('splits an old table name at its first dot', () => {
    expect(selectionOfLegacyBody({ connectionId: A, databaseName: 'db', selectedTables: ['main.sales.2026.csv'] })).toEqual([
      ref(A, 'db', 'main', 'sales.2026.csv'),
    ]);
  });

  it('keeps each table once, connection ids in lower case, in first order', () => {
    expect(
      normalizeSelection([
        ref(A.toUpperCase(), 'db', 's', 't'),
        ref(A, 'db', 's', 'u'),
        ref(A, 'db', 's', 't'),
        ref(A, 'DB', 's', 't'),
      ]),
    ).toEqual([ref(A, 'db', 's', 't'), ref(A, 'db', 's', 'u'), ref(A, 'DB', 's', 't')]);
  });

  it('takes two databases of one connection as two sources, in the order they appear', () => {
    const selection = [ref(A, 'two', 's', 't'), ref(B, 'x', 's', 't'), ref(A, 'one', 's', 't'), ref(A, 'two', 's', 'u')];
    expect(sourcesOfSelection(selection)).toEqual([
      { connectionId: A, databaseName: 'two' },
      { connectionId: B, databaseName: 'x' },
      { connectionId: A, databaseName: 'one' },
    ]);
  });

  it('fills the deprecated columns from the first source', () => {
    expect(runSelectionColumns([ref(B, 'x', 's', 't'), ref(A, 'y', 'r', 'u'), ref(B, 'x', 's', 'v')])).toMatchObject({
      connectionId: B,
      databaseName: 'x',
      selectedSchemas: ['s', 'r'],
      selectedTables: ['s.t', 'r.u', 's.v'],
    });
  });

  it('builds the selection of a run stored without one', () => {
    const run = { selection: null, connectionId: A, databaseName: 'db', selectedTables: ['s.t'] };
    expect(selectionOfRun(run)).toEqual([ref(A, 'db', 's', 't')]);
    expect(selectionOfRun({ ...run, connectionId: null })).toEqual([]);
    expect(multiSourceRefusal(run)).toBeNull();
  });

  it('refuses a run over two sources, one connection or not', () => {
    const run = { connectionId: A, databaseName: 'one', selectedTables: [] };
    expect(multiSourceRefusal({ ...run, selection: [ref(A, 'one', 's', 't'), ref(A, 'two', 's', 't')] })).toMatchObject({
      code: 'MULTI_SOURCE_NOT_SUPPORTED',
    });
    expect(multiSourceRefusal({ ...run, selection: [ref(A, 'one', 's', 't'), ref(A, 'one', 's', 'u')] })).toBeNull();
  });
});
