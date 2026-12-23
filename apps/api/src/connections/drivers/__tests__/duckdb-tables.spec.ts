import { TableSession, withLockedTables } from '../duckdb-tables';

const TABLES = [{ name: 't', columns: [{ name: 'k', type: 'VARCHAR' }], rows: [['a'], ["o'b"]] }];

function session(failing?: 'exec' | 'lockDown') {
  const order: string[] = [];
  const step = (name: 'exec' | 'lockDown' | 'close') =>
    jest.fn(async () => {
      order.push(name);
      if (name === failing) throw new Error(name);
    });
  const fake = { exec: step('exec'), lockDown: step('lockDown'), close: step('close'), query: jest.fn() } as unknown as TableSession;
  return { fake, order };
}

describe('withLockedTables', () => {
  it('locks the session after loading and before use, then closes it', async () => {
    const { fake, order } = session();
    await expect(withLockedTables(TABLES, async () => (order.push('use'), 7), async () => fake)).resolves.toBe(7);
    expect(order).toEqual(['exec', 'exec', 'lockDown', 'use', 'close']);
  });

  it.each(['exec', 'lockDown'] as const)('closes the session and never calls use when %s fails', async (failing) => {
    const { fake, order } = session(failing);
    const use = jest.fn();
    await expect(withLockedTables(TABLES, use, async () => fake)).rejects.toThrow(failing);
    expect(use).not.toHaveBeenCalled();
    expect(order[order.length - 1]).toBe('close');
  });

  it('closes the session when use fails', async () => {
    const { fake, order } = session();
    await expect(withLockedTables(TABLES, async () => Promise.reject(new Error('use')), async () => fake)).rejects.toThrow('use');
    expect(order[order.length - 1]).toBe('close');
  });

  it('holds the rows on a real session, which can read no file', async () => {
    const rows = await withLockedTables(TABLES, async (s) => {
      await expect(s.query("SELECT * FROM read_csv('/etc/hostname')")).rejects.toThrow();
      return (await s.query('SELECT k FROM t ORDER BY k')).rows;
    });
    expect(rows).toEqual([['a'], ["o'b"]]);
  });
});
