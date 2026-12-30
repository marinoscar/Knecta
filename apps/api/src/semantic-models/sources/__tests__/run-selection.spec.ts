/** #638: the selection of a generation run. */
import {
  normalizeDraftSelection,
  normalizeSelection,
  runSelectionColumns,
  selectionOfLegacyBody,
  selectionOfRun,
  sourcesOfRun,
  sourcesOfSelection,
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

  it('keeps how a table of a draft was added first, and the search text only with a search (#1343)', () => {
    expect(
      normalizeDraftSelection([
        { ...ref(A.toUpperCase(), 'db', 's', 't'), via: 'search', q: 'ped' },
        { ...ref(A, 'db', 's', 't'), via: 'schema' },
        ref(A, 'db', 's', 'u'),
        { ...ref(A, 'db', 's', 'u'), via: 'documents' },
        { ...ref(A, 'db', 's', 'v'), via: 'schema', q: 'ped' },
        { ...ref(A, 'db', 's', 'w'), q: 'ped' },
        { ...ref(A, 'db', 's', 'x'), via: 'search', q: '' },
      ]),
    ).toStrictEqual([
      { ...ref(A, 'db', 's', 't'), via: 'search', q: 'ped' },
      ref(A, 'db', 's', 'u'),
      { ...ref(A, 'db', 's', 'v'), via: 'schema' },
      ref(A, 'db', 's', 'w'),
      { ...ref(A, 'db', 's', 'x'), via: 'search' },
    ]);
  });

  it('takes how a table was added out of the selection of a run', () => {
    expect(normalizeSelection([{ ...ref(A, 'db', 's', 't'), via: 'search', q: 'ped' } as never])).toStrictEqual([ref(A, 'db', 's', 't')]);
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
  });

  it('tells the sources of a stored run, also of one that recorded no table', () => {
    const run = { selection: null, connectionId: A, databaseName: 'db', selectedTables: ['s.t'] };
    const pair = [{ connectionId: A, databaseName: 'db' }];
    expect(sourcesOfRun(run)).toEqual(pair);
    expect(sourcesOfRun({ ...run, selectedTables: [] })).toEqual(pair);
    expect(sourcesOfRun({ ...run, selection: [] })).toEqual(pair);
    expect(sourcesOfRun({ ...run, databaseName: '' })).toEqual([{ connectionId: A, databaseName: null }]);
    expect(sourcesOfRun({ ...run, connectionId: null })).toEqual([]);
    expect(sourcesOfRun({ ...run, selection: [ref(B, 'x', 's', 't'), ref(A, 'db', 's', 't'), ref(B, 'x', 's', 'u')] })).toEqual([
      { connectionId: B, databaseName: 'x' },
      ...pair,
    ]);
  });
});
