/** #638: the keys of the sources of a model (`semantic_model_sources.key`). */
import { SOURCE_KEY_MAX_LENGTH, sourceKeyFor, sourceKeySlug } from '../source-key';
import { newModelSources } from '../source-rows';

const VALID_KEY = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** The keys of `n` sources of one model, each added after the others. */
function keysOf(n: number, name: string, database: string | null): string[] {
  const taken = new Set<string>();
  return Array.from({ length: n }, () => {
    const key = sourceKeyFor(name, database, taken);
    taken.add(key);
    return key;
  });
}

describe('sourceKeySlug', () => {
  it.each([
    ['Ventas Warehouse', 'ventas-warehouse'],
    ['Almacén de Operación (Peña)', 'almacen-de-operacion-pena'],
    ['  --Ventas__2026!!  ', 'ventas-2026'],
    ['Ａ', 'source'],
  ])('%s -> %s', (name, slug) => {
    expect(sourceKeySlug(name)).toBe(slug);
  });

  it.each(['', '   ', '!!! ??? ///', '---', 'Склад'])('is "source" when nothing is left of %j', (name) => {
    expect(sourceKeySlug(name)).toBe('source');
  });

  it('drops the hyphen a cut at 40 would end on', () => {
    const slug = sourceKeySlug(`${'a'.repeat(39)} bcd`);
    expect(slug).toBe('a'.repeat(39));
  });

  it('keeps at most 40 characters', () => {
    expect(sourceKeySlug('x'.repeat(300))).toBe('x'.repeat(SOURCE_KEY_MAX_LENGTH));
    expect(SOURCE_KEY_MAX_LENGTH).toBe(40);
  });
});

describe('sourceKeyFor', () => {
  it('takes the database name, then numbers, when the connection name is taken', () => {
    expect(keysOf(4, 'Ventas', 'Operación')).toEqual(['ventas', 'ventas-operacion', 'ventas-operacion-2', 'ventas-operacion-3']);
  });

  it('numbers straight away without a database', () => {
    expect(keysOf(3, 'Ventas', null)).toEqual(['ventas', 'ventas-2', 'ventas-3']);
  });

  it.each([
    ['a long name', 'w'.repeat(120), 'sales'],
    ['a long name without a database', 'w'.repeat(120), null],
    ['a name whose cut lands on a hyphen', `${'a'.repeat(37)} bc`, 'sales'],
    ['a short name with a long database', 'wh', 'd'.repeat(200)],
    ['symbols only', '***', null],
  ])('stays valid, unique and at most 40 for %s', (_label, name, database) => {
    const keys = keysOf(120, name, database);
    expect(new Set(keys).size).toBe(keys.length);
    for (const key of keys) {
      expect(key.length).toBeLessThanOrEqual(SOURCE_KEY_MAX_LENGTH);
      expect(key).toMatch(VALID_KEY);
    }
  });
});

describe('newModelSources', () => {
  const db = {
    dataConnection: { findMany: jest.fn().mockResolvedValue([{ id: 'c1', name: 'Ventas' }, { id: 'c2', name: 'Ventas' }]) },
  } as any;

  it('writes the pairs in order with unique keys; an empty database is null', async () => {
    const out = await newModelSources(db, [
      { connectionId: 'c1', databaseName: 'ops' },
      { connectionId: 'c2', databaseName: 'ops' },
      { connectionId: 'c1', databaseName: '' },
    ]);
    expect(out.create).toEqual([
      { connection: { connect: { id: 'c1' } }, databaseName: 'ops', key: 'ventas', position: 0 },
      { connection: { connect: { id: 'c2' } }, databaseName: 'ops', key: 'ventas-ops', position: 1 },
      { connection: { connect: { id: 'c1' } }, databaseName: null, key: 'ventas-2', position: 2 },
    ]);
  });

  it('refuses a connection that no longer exists', async () => {
    await expect(newModelSources(db, [{ connectionId: 'gone', databaseName: 'x' }])).rejects.toThrow('no longer exists');
  });
});
