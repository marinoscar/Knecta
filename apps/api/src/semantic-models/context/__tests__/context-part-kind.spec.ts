import { CONTEXT_PART_KINDS } from '../context-parts';
import { kindOf, SQL_FILE_PARTS, toKindColumns, withKind } from '../context-part-kind';

/** #1430: the version before SQL files runs beside this one, and knows `text` and `file` only. */
describe('context-part-kind', () => {
  it.each(CONTEXT_PART_KINDS)('%s is stored as a kind the previous version knows, and read back as it was', (kind) => {
    const stored = toKindColumns(kind);
    expect(['text', 'file']).toContain(stored.kind);
    expect(kindOf(stored)).toBe(kind);
  });

  it('a SQL file is the file with the mark', () => {
    expect(toKindColumns('sql')).toEqual(SQL_FILE_PARTS);
    expect(toKindColumns('file')).toEqual({ kind: 'file', isSql: false });
  });

  it('a row keeps its other columns and loses the mark', () => {
    expect(withKind({ id: 'p1', title: 'vistas.sql', kind: 'file' as const, isSql: true })).toEqual({ id: 'p1', title: 'vistas.sql', kind: 'sql' });
  });
});
