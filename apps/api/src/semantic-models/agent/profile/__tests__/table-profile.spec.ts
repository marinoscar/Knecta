import type { ColumnInfo } from '../../../../connections/drivers/driver.interface';
import { DEFAULT_VALUE_INDEX_DENY_PATTERNS } from '../../../../common/schemas/settings.schema';
import { RandomSampleFailedError } from '../../../../discovery/table-profile-sql';
import { CrossSourceError } from '../../../sources/cross-source-relation';
import { describeColumnLine } from '../../prompts/describe-dataset-prompt';
import {
  ProfileDiscovery,
  TableProfileError,
  columnEvidence,
  deriveFlags,
  detectDateFormat,
  isKeyLikeName,
  profileTable,
  summarizeTableProfile,
} from '../table-profile';

const col = (name: string, dataType: string, extra: Partial<ColumnInfo> = {}): ColumnInfo => ({
  name,
  dataType,
  nativeType: dataType,
  isNullable: true,
  isPrimaryKey: false,
  ...extra,
});

const SENTINEL = 'ZZ-SENTINEL-VALUE-ZZ';

/**
 * A fake discovery service over an in-memory table: statistics and top values
 * are computed from `rows` the way the SQL would compute them.
 */
function fakeDiscovery(columns: ColumnInfo[], rows: Record<string, unknown>[], opts: {
  failStatsFor?: string[];
  failGroups?: boolean;
  failValuesFor?: string[];
  /** Fails a statistics statement over these columns with the error it returns. */
  statsError?: (columns: string[]) => Error | undefined;
  /** The same for a statement over the values of several columns, and for one over one column (`single`). */
  valuesError?: (columns: string[], single: boolean) => Error | undefined;
  /** Fails the check over the whole table (#775). */
  uniqueError?: Error;
  comment?: string | null;
  failColumns?: boolean;
  uniqueConstraints?: string[][];
} = {}) {
  /** The columns of each statement: statistics, values of several columns, values of one column. */
  const calls = { stats: [] as string[][], values: [] as string[][], singles: [] as string[], unique: [] as string[][] };
  const topValues = (column: string, sample: Record<string, unknown>[], limit: number): string[] => {
    const counts = new Map<string, number>();
    for (const r of sample) {
      const v = r[column];
      if (v === null || v === undefined || String(v).trim() === '') continue;
      counts.set(String(v), (counts.get(String(v)) ?? 0) + 1);
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, limit).map(([v]) => v);
  };
  const isEmpty = (v: unknown, kind: string) => v === null || v === undefined || (kind === 'text' && String(v).trim() === '');
  const discovery: ProfileDiscovery = {
    listColumns: jest.fn(async () => {
      if (opts.failColumns) throw new Error('permission denied');
      return { data: columns };
    }),
    getTableComment: jest.fn(async () => ({ data: opts.comment ?? null })),
    listUniqueConstraints: jest.fn(async () => ({ data: opts.uniqueConstraints ?? [] })),
    profileColumnStats: jest.fn(async (_c, _d, _s, _t, specs, sampleRows) => {
      calls.stats.push(specs.map((s) => s.name));
      const error = opts.statsError?.(specs.map((s) => s.name));
      if (error) throw error;
      if (opts.failGroups && specs.length > 1) throw new Error('group failed');
      if (specs.some((s) => opts.failStatsFor?.includes(s.name))) throw new Error('column failed');
      const sample = rows.slice(0, sampleRows);
      return {
        data: {
          sampledRows: sample.length,
          columns: specs.map((s) => {
            const vals = sample.map((r) => r[s.name]);
            const nonEmpty = vals.filter((v) => !isEmpty(v, s.kind));
            const notNull = vals.filter((v) => v !== null && v !== undefined);
            const numericOrDate = s.kind === 'numeric' || s.kind === 'temporal';
            const sorted = [...nonEmpty].map(String).sort();
            return {
              distinctCount: new Set(notNull.map(String)).size,
              emptyCount: vals.length - nonEmpty.length,
              min: numericOrDate && sorted.length ? sorted[0] : null,
              max: numericOrDate && sorted.length ? sorted[sorted.length - 1] : null,
            };
          }),
        },
      };
    }),
    getTopValuesOfColumns: jest.fn(async (_c, _d, _s, _t, names, sampleRows, limit) => {
      calls.values.push(names);
      const error = opts.valuesError?.(names, false);
      if (error) throw error;
      if (names.some((n) => opts.failValuesFor?.includes(n))) throw new Error('values failed');
      return { data: names.map((n) => topValues(n, rows.slice(0, sampleRows), limit)) };
    }),
    countUniqueColumns: jest.fn(async (_c, _d, _s, _t, names) => {
      calls.unique.push(names);
      if (opts.uniqueError) throw opts.uniqueError;
      return {
        data: {
          rowCount: rows.length,
          columns: names.map((n) => {
            const vals = rows.map((r) => r[n]).filter((v) => v !== null && v !== undefined);
            return { distinctCount: new Set(vals).size, nonNullCount: vals.length };
          }),
        },
      };
    }),
    getTopColumnValues: jest.fn(async (_c, _d, _s, _t, column, sampleRows, limit) => {
      calls.singles.push(column);
      const error = opts.valuesError?.([column], true);
      if (error) throw error;
      if (opts.failValuesFor?.includes(column)) throw new Error('values failed');
      // Its sample leaves out the empty rows of the column
      return { data: topValues(column, rows.filter((r) => r[column] !== null && r[column] !== undefined).slice(0, sampleRows), limit) };
    }),
  };
  return { discovery, calls };
}

const settings = { sampleRows: 1000, maxSampleValues: 5, denyPatterns: DEFAULT_VALUE_INDEX_DENY_PATTERNS };

const COLUMNS = [
  col('id', 'integer', { isPrimaryKey: true, isNullable: false }),
  col('code', 'character varying'),
  col('status', 'character varying', { comment: 'Order status' }),
  col('email', 'character varying'),
  col('legacy_note', 'text'),
  col('created_txt', 'character varying'),
  col('amount', 'numeric'),
  col('long_status_name', 'character varying'),
];

function rowsOf(n: number) {
  return Array.from({ length: n }, (_, i) => ({
    id: i + 1,
    code: `C${String(i + 1).padStart(4, '0')}`,
    status: ['Open', 'Closed', 'Pending'][i % 3],
    email: `${SENTINEL}${i}@example.com`,
    legacy_note: i % 2 === 0 ? null : '  ',
    created_txt: `2024-0${(i % 9) + 1}-1${i % 9}`,
    amount: i % 2 === 0 ? 10.5 : 20,
    long_status_name: i % 2 === 0 ? 'A very long status value that is cut' : 'Short',
  }));
}

describe('detectDateFormat', () => {
  it('detects ISO and other rule-based formats', () => {
    expect(detectDateFormat(['2024-01-31', '2023-12-01'])).toBe('YYYY-MM-DD');
    expect(detectDateFormat(['2024-01-31 10:00:00', '2024-01-31T10:00:00Z'])).toBe('YYYY-MM-DD HH:MM:SS');
    expect(detectDateFormat(['2024/01/31'])).toBe('YYYY/MM/DD');
    expect(detectDateFormat(['20240131', '19991231'])).toBe('YYYYMMDD');
    expect(detectDateFormat(['2024-01', '2024-12'])).toBe('YYYY-MM');
    expect(detectDateFormat(['31/01/2024', '02/03/2024'])).toBe('DD/MM/YYYY');
    expect(detectDateFormat(['01/31/2024', '02/03/2024'])).toBe('MM/DD/YYYY');
    expect(detectDateFormat(['01.02.2024'])).toBe('DD.MM.YYYY or MM.DD.YYYY (order unknown)');
  });

  it('returns null when any value does not follow the format', () => {
    expect(detectDateFormat(['2024-01-31', 'not a date'])).toBeNull();
    expect(detectDateFormat(['2024-13-01'])).toBeNull();
    expect(detectDateFormat(['12345678'])).toBeNull();
    expect(detectDateFormat([])).toBeNull();
    expect(detectDateFormat(['Open', 'Closed'])).toBeNull();
  });
});

describe('deriveFlags', () => {
  it('computes isUnique at 95% distinct among non-empty values and allEmpty', () => {
    expect(deriveFlags(100, 95, 0)).toEqual({ emptyShare: 0, isUnique: true, allEmpty: false });
    expect(deriveFlags(100, 94, 0).isUnique).toBe(false);
    expect(deriveFlags(100, 50, 50)).toEqual({ emptyShare: 0.5, isUnique: true, allEmpty: false });
    expect(deriveFlags(10, 0, 10)).toEqual({ emptyShare: 1, isUnique: false, allEmpty: true });
  });

  it('is unknown without counts or rows', () => {
    expect(deriveFlags(null, 3, 0)).toEqual({ emptyShare: null, isUnique: null, allEmpty: null });
    expect(deriveFlags(0, 0, 0)).toEqual({ emptyShare: null, isUnique: null, allEmpty: null });
    expect(deriveFlags(10, null, 0).isUnique).toBeNull();
  });
});

describe('profileTable', () => {
  const input = (overrides = {}) => ({
    connectionId: 'c', databaseName: 'db', tableFQN: 'sales.orders', foreignKeys: [], rowCountEstimate: 120, settings, ...overrides,
  });

  it('profiles every column with flags, formats and samples', async () => {
    const { discovery, calls } = fakeDiscovery(COLUMNS, rowsOf(60), { comment: 'Customer orders' });
    const p = await profileTable(discovery, input());
    const by = Object.fromEntries(p.columns.map((c) => [c.name, c]));

    expect(p.status).toBe('profiled');
    expect(p.comment).toBe('Customer orders');
    expect(p.sampledRows).toBe(60);
    expect(p.rowCountEstimate).toBe(120);
    expect(by.id).toMatchObject({ status: 'profiled', isUnique: true, allEmpty: false, emptyShare: 0, min: '1' });
    expect(by.code).toMatchObject({ isUnique: true, sampleValues: [], sampleValuesReason: 'high_cardinality' });
    expect(by.status).toMatchObject({ isUnique: false, distinctCount: 3, comment: 'Order status' });
    expect(by.status.sampleValues).toEqual(['Closed', 'Open', 'Pending']);
    expect(by.legacy_note).toMatchObject({ allEmpty: true, emptyShare: 1, sampleValues: [] });
    expect(by.created_txt.dateFormat).toBe('YYYY-MM-DD');
    expect(by.amount).toMatchObject({ kind: 'numeric', sampleValuesReason: 'not_text' });
    // Sample values are cut to 25 characters
    expect(by.long_status_name.sampleValues).toContain('A very long status value ');
    expect(by.long_status_name.sampleValues.every((v) => v.length <= 25)).toBe(true);
    // One statistics query for the 8 columns
    expect(calls.stats).toHaveLength(1);
    // code and email are unique on the sample and not the key: unique key candidates
    expect(p.uniqueKeyCandidates).toEqual(['code', 'email']);
  });

  it('reads text columns declared with 16,777,216 characters, as Snowflake reports a VARCHAR (#1555)', async () => {
    const long = (name: string) => col(name, 'text', { nativeType: 'TEXT', maxLength: 16_777_216 });
    const { discovery, calls } = fakeDiscovery(['status', 'code', 'created_txt', 'email'].map(long), rowsOf(60));
    const p = await profileTable(discovery, input());
    const by = Object.fromEntries(p.columns.map((c) => [c.name, c]));
    expect(by.status.sampleValues).toEqual(['Closed', 'Open', 'Pending']);
    expect(by.code).toMatchObject({ sampleValues: [], sampleValuesReason: 'high_cardinality' });
    expect(by.created_txt.dateFormat).toBe('YYYY-MM-DD');
    expect(by.email).toMatchObject({ sampleValues: [], sampleValuesReason: 'deny_pattern' });
    expect([...calls.values.flat(), ...calls.singles]).not.toContain('email');
  });

  it('takes no unique key from a small sample or a foreign key column', async () => {
    const small = await profileTable(fakeDiscovery(COLUMNS, rowsOf(30)).discovery, input());
    expect(small.columns.find((c) => c.name === 'code')!.isUnique).toBe(true);
    expect(small.uniqueKeyCandidates).toEqual([]);
    const fk = [{ constraintName: 'fk', fromSchema: 'sales', fromTable: 'orders', fromColumns: ['code'], toSchema: 'sales', toTable: 'codes', toColumns: ['code'] }];
    const withFk = await profileTable(fakeDiscovery(COLUMNS, rowsOf(60)).discovery, input({ foreignKeys: fk }));
    expect(withFk.uniqueKeyCandidates).toEqual(['email']);
  });

  it('reads no value of a column a dataset query derives from a sensitive one, whatever it is called (S4)', async () => {
    const { discovery, calls } = fakeDiscovery(COLUMNS, rowsOf(30));
    // `code` is the new name the query gave a sensitive column
    const p = await profileTable(discovery, input({ isSensitiveColumn: (name: string) => name === 'code' }));
    const code = p.columns.find((c) => c.name === 'code')!;
    expect(calls.values.flat()).not.toContain('code');
    expect(code.sampleValues).toEqual([]);
    expect(code.sampleValuesReason).toBe('deny_pattern');
  });

  it('reads no value of a deny-pattern column', async () => {
    const { discovery, calls } = fakeDiscovery(COLUMNS, rowsOf(30));
    const p = await profileTable(discovery, input());
    const email = p.columns.find((c) => c.name === 'email')!;
    expect([...calls.values.flat(), ...calls.singles]).not.toContain('email');
    expect(email.sampleValues).toEqual([]);
    expect(email.sampleValuesReason).toBe('deny_pattern');
    expect(JSON.stringify(p)).not.toContain(SENTINEL);
  });

  it('falls back to one query per column and leaves a failing column inconclusive', async () => {
    const { discovery, calls } = fakeDiscovery(COLUMNS, rowsOf(30), { failGroups: true, failStatsFor: ['amount'] });
    const p = await profileTable(discovery, input());
    const amount = p.columns.find((c) => c.name === 'amount')!;
    expect(amount).toMatchObject({ status: 'inconclusive', reasonCode: 'query_failed', isUnique: null, allEmpty: null });
    expect(p.columns.filter((c) => c.status === 'profiled')).toHaveLength(COLUMNS.length - 1);
    expect(p.status).toBe('partial');
    expect(calls.stats.length).toBe(1 + COLUMNS.length);
  });

  it('reads the values one column at a time when their statement fails, and only the column at fault loses them', async () => {
    const { discovery, calls } = fakeDiscovery(COLUMNS, rowsOf(30), { failValuesFor: ['status'] });
    const p = await profileTable(discovery, input());
    expect(calls.values).toHaveLength(1);
    expect(calls.singles).toEqual(['code', 'status', 'created_txt', 'long_status_name']);
    expect(p.columns.find((c) => c.name === 'long_status_name')!.sampleValues).toHaveLength(2);
    expect(p.columns.find((c) => c.name === 'created_txt')!.dateFormat).toBe('YYYY-MM-DD');
    // Columns, comment, constraints, statistics, one statement for all values, four for one column
    expect(p.warehouseQueries).toBe(9);
    const status = p.columns.find((c) => c.name === 'status')!;
    expect(status).toMatchObject({ status: 'profiled', sampleValues: [], sampleValuesReason: 'values_query_failed', distinctCount: 3 });
  });

  describe('statements (#756)', () => {
    const wide = (n: number) => Array.from({ length: n }, (_, i) => col(`c${String(i).padStart(3, '0')}`, 'text'));
    const wideRows = (n: number) => Array.from({ length: 12 }, (_, r) => Object.fromEntries(wide(n).map((c, i) => [c.name, `v${(r * (i + 1)) % 3}`])));

    it('reads the values of all eligible text columns in one statement', async () => {
      const { discovery, calls } = fakeDiscovery(COLUMNS, rowsOf(60));
      const p = await profileTable(discovery, input());
      // Not a key, not a number, not denied (email), not all empty (legacy_note)
      expect(calls.values).toEqual([['code', 'status', 'created_txt', 'long_status_name']]);
      expect(calls.singles).toEqual([]);
      expect(p.warehouseQueries).toBe(5);
    });

    it('takes 50 columns per statement', async () => {
      const { discovery, calls } = fakeDiscovery(wide(120), wideRows(120));
      const p = await profileTable(discovery, input());
      expect(calls.stats.map((s) => s.length)).toEqual([50, 50, 20]);
      expect(calls.values.map((s) => s.length)).toEqual([50, 50, 20]);
      expect(calls.values.flat()).toEqual(wide(120).map((c) => c.name));
      expect(p.warehouseQueries).toBe(3 + 6);
      expect(p.columns.every((c) => c.sampleValues.length > 0)).toBe(true);
    });

    it('sends no values statement when no column is eligible', async () => {
      const { discovery, calls } = fakeDiscovery([COLUMNS[0], COLUMNS[3], COLUMNS[6]], rowsOf(60));
      expect((await profileTable(discovery, input())).warehouseQueries).toBe(4);
      expect(calls.values).toEqual([]);
    });

    it('a column that is empty in the sample gives no values and stays profiled', async () => {
      const sparse = [...rowsOf(6).map((r) => ({ ...r, code: null })), ...rowsOf(3)];
      const { discovery } = fakeDiscovery(COLUMNS, sparse);
      const p = await profileTable(discovery, input({ settings: { ...settings, sampleRows: 6 } }));
      expect(p.columns.find((c) => c.name === 'code')).toMatchObject({ status: 'profiled', allEmpty: true, sampleValues: [], dateFormat: null });
    });
  });

  describe('after a time limit (#756)', () => {
    const TIMEOUTS: [string, Error][] = [
      ['PostgreSQL', Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' })],
      ['Snowflake', Object.assign(new Error('Statement reached its statement or warehouse timeout of 60 second(s) and was canceled.'), { code: '000630' })],
      ['DuckDB', new Error('statement timeout')],
      ['a wait for a session', new Error('Timed out waiting for a warehouse session (limit 5 per connection)')],
      ['a query over several sources', new CrossSourceError('timeout')],
    ];
    const wide = Array.from({ length: 120 }, (_, i) => col(`c${String(i).padStart(3, '0')}`, 'text'));
    const wideRows = Array.from({ length: 12 }, (_, r) => Object.fromEntries(wide.map((c, i) => [c.name, `v${(r * (i + 1)) % 3}`])));

    it.each(TIMEOUTS)('of the statistics (%s), nothing more is read of the table', async (_name, error) => {
      const { discovery, calls } = fakeDiscovery(COLUMNS, rowsOf(30), { statsError: () => error });
      const p = await profileTable(discovery, input());
      expect(calls).toEqual({ stats: [COLUMNS.map((c) => c.name)], values: [], singles: [], unique: [] });
      expect(p.status).toBe('partial');
      expect(p.sampledRows).toBeNull();
      expect(p.columns.every((c) => c.status === 'inconclusive' && c.reasonCode === 'timeout' && c.isUnique === null)).toBe(true);
      const reason = (name: string) => p.columns.find((c) => c.name === name)!.sampleValuesReason;
      expect([reason('amount'), reason('email'), reason('status')]).toEqual(['not_text', 'deny_pattern', 'timeout']);
      expect(p.warehouseQueries).toBe(4);
    });

    it('of a later group, the columns that were read keep their evidence and no values are read', async () => {
      const { discovery, calls } = fakeDiscovery(wide, wideRows, { statsError: (names) => (names.includes('c050') ? TIMEOUTS[0][1] : undefined) });
      const p = await profileTable(discovery, input());
      expect(calls.stats).toHaveLength(2);
      expect([...calls.values, ...calls.singles]).toEqual([]);
      expect(p.columns.slice(0, 50).every((c) => c.status === 'profiled' && c.distinctCount !== null && c.reasonCode === undefined)).toBe(true);
      expect(p.columns.slice(50).every((c) => c.status === 'inconclusive' && c.reasonCode === 'timeout')).toBe(true);
      expect(p.columns.every((c) => c.sampleValuesReason === 'timeout' && c.sampleValues.length === 0)).toBe(true);
    });

    it('while columns are read one by one, the reads stop there', async () => {
      const { discovery, calls } = fakeDiscovery(COLUMNS, rowsOf(30), {
        failGroups: true,
        failStatsFor: ['code'],
        statsError: (names) => (names.length === 1 && names[0] === 'email' ? TIMEOUTS[0][1] : undefined),
      });
      const p = await profileTable(discovery, input());
      expect(calls.stats).toHaveLength(1 + 4);
      expect(p.columns.map((c) => c.reasonCode)).toEqual([undefined, 'query_failed', undefined, 'timeout', 'timeout', 'timeout', 'timeout', 'timeout']);
      expect([...calls.values, ...calls.singles]).toEqual([]);
    });

    it('of the values, the statistics stay and no other values statement is sent', async () => {
      const { discovery, calls } = fakeDiscovery(wide, wideRows, { valuesError: (names) => (names.includes('c050') ? TIMEOUTS[1][1] : undefined) });
      const p = await profileTable(discovery, input());
      expect(calls.values).toHaveLength(2);
      expect(calls.singles).toEqual([]);
      expect(p.status).toBe('profiled');
      expect(p.columns.slice(0, 50).every((c) => c.sampleValues.length > 0)).toBe(true);
      expect(p.columns.slice(50).every((c) => c.status === 'profiled' && c.sampleValuesReason === 'timeout')).toBe(true);
    });

    it('while values are read one by one, the reads stop there', async () => {
      const { discovery, calls } = fakeDiscovery(COLUMNS, rowsOf(30), {
        valuesError: (names, single) => (!single ? new Error('collation') : names[0] === 'status' ? TIMEOUTS[0][1] : undefined),
      });
      const p = await profileTable(discovery, input());
      expect(calls.singles).toEqual(['code', 'status']);
      const reasons = ['code', 'status', 'created_txt', 'long_status_name'].map((n) => p.columns.find((c) => c.name === n)!.sampleValuesReason);
      expect(reasons).toEqual(['high_cardinality', 'timeout', 'timeout', 'timeout']);
    });

    it('an error that only quotes the word is no time limit', async () => {
      const { discovery, calls } = fakeDiscovery(COLUMNS, rowsOf(30), {
        statsError: (names) => (names.length > 1 ? new Error('operator does not exist for column "session timeout"') : undefined),
      });
      const p = await profileTable(discovery, input());
      expect(calls.stats).toHaveLength(1 + COLUMNS.length);
      expect(p.status).toBe('profiled');
    });
  });

  describe('unique keys are unique over the whole table (#775)', () => {
    const KEYS = [
      col('doc_id', 'integer'),
      col('ticket', 'text'),
      col('parent_ref', 'text'),
      col('serial_no', 'text'),
      col('cost_amount', 'number'),
      col('kind', 'text'),
    ];
    /** 200 rows, of which 100 are sampled: `parent_ref` repeats and `serial_no` is empty only after them. */
    const keyRows = Array.from({ length: 200 }, (_, i) => ({
      doc_id: i,
      ticket: `T${i}`,
      parent_ref: `P${i % 150}`,
      serial_no: i < 150 ? `S${i}` : null,
      cost_amount: i + 0.5,
      kind: `k${i % 3}`,
    }));
    const sampled = (sampleRows: number, extra = {}) => input({ settings: { ...settings, sampleRows }, ...extra });

    it('checks the candidates in one statement and keeps those with no repeat and no empty row, basis full', async () => {
      const { discovery, calls } = fakeDiscovery(KEYS, keyRows);
      const p = await profileTable(discovery, sampled(100));
      // Not the amount, though every value differs
      expect(calls.unique).toEqual([['doc_id', 'ticket', 'parent_ref', 'serial_no']]);
      expect(p.uniqueKeyCandidates).toEqual(['doc_id', 'ticket']);
      expect(p.uniqueKeysLeftOut).toEqual([{ column: 'parent_ref', reason: 'not_unique' }, { column: 'serial_no', reason: 'has_nulls' }]);
      // Columns, comment, constraints, statistics, values, and the check
      expect(p.warehouseQueries).toBe(6);
      const summary = summarizeTableProfile(p);
      expect(summary.uniqueKeys).toEqual([{ columns: ['doc_id'], basis: 'full' }, { columns: ['ticket'], basis: 'full' }]);
      expect(summary.uniqueKeysLeftOut).toEqual(p.uniqueKeysLeftOut);
    });

    it('a column shown to repeat is no longer unique for prompts and checks; one with empty rows still is', async () => {
      const p = await profileTable(fakeDiscovery(KEYS, keyRows).discovery, sampled(100));
      const unique = (name: string) => p.columns.find((c) => c.name === name)!.isUnique;
      expect([unique('parent_ref'), unique('serial_no'), unique('ticket')]).toEqual([false, true, true]);
      expect(describeColumnLine(p.columns.find((c) => c.name === 'parent_ref')!, p)).not.toContain('unique');
      expect(summarizeTableProfile(p).uniqueColumns).not.toContain('parent_ref');
    });

    it.each([
      ['the sample held every row', 201, 'sample', 0],
      ['the sample is as long as the table, so there may be more', 200, 'full', 1],
    ])('when %s', async (_name, sampleRows, basis, statements) => {
      const complete = keyRows.map(({ doc_id, ticket, kind }) => ({ doc_id, ticket, kind }));
      const { discovery, calls } = fakeDiscovery([KEYS[0], KEYS[1], KEYS[5]], complete);
      const p = await profileTable(discovery, sampled(sampleRows));
      expect(calls.unique).toHaveLength(statements);
      expect(summarizeTableProfile(p).uniqueKeys).toEqual([{ columns: ['doc_id'], basis }, { columns: ['ticket'], basis }]);
      expect(p).not.toHaveProperty('uniqueKeysLeftOut');
      expect(summarizeTableProfile(p)).not.toHaveProperty('uniqueKeysLeftOut');
    });

    it('sends nothing without a candidate', async () => {
      const { discovery, calls } = fakeDiscovery([KEYS[4], KEYS[5]], keyRows);
      await profileTable(discovery, sampled(100));
      expect(calls.unique).toEqual([]);
    });

    it.each([
      ['timeout', Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' })],
      ['check_failed', new Error('permission denied: "secret"')],
    ])('a check that ends in %s leaves the columns out with that reason, once, and the table stays profiled', async (reason, uniqueError) => {
      const { discovery, calls } = fakeDiscovery(KEYS, keyRows, { uniqueError, uniqueConstraints: [['cost_amount']] });
      const p = await profileTable(discovery, sampled(100));
      expect(calls.unique).toHaveLength(1);
      expect(p.uniqueKeyCandidates).toEqual([]);
      expect(p.uniqueKeysLeftOut).toEqual(['doc_id', 'ticket', 'parent_ref', 'serial_no'].map((column) => ({ column, reason })));
      expect(p.status).toBe('profiled');
      expect(p.columns.every((c) => c.status === 'profiled' && c.reasonCode === undefined)).toBe(true);
      // A declared constraint is a key whatever its type and name
      expect(summarizeTableProfile(p).uniqueKeys).toEqual([{ columns: ['cost_amount'], basis: 'declared' }]);
      expect(JSON.stringify(summarizeTableProfile(p))).not.toContain('secret');
    });

    it('is not sent after a time limit of the table', async () => {
      const { discovery, calls } = fakeDiscovery(KEYS, keyRows, { valuesError: () => new Error('statement timeout') });
      const p = await profileTable(discovery, sampled(100));
      expect(calls.unique).toEqual([]);
      expect(p.uniqueKeyCandidates).toEqual([]);
      expect(p.uniqueKeysLeftOut).toHaveLength(4);
      expect(p.uniqueKeysLeftOut!.every((k) => k.reason === 'timeout')).toBe(true);
      // A sample that held the whole table needs no statement, so its keys stay
      const whole = await profileTable(fakeDiscovery([KEYS[1]], keyRows, { valuesError: () => new Error('statement timeout') }).discovery, sampled(1000));
      expect(whole.uniqueKeyCandidates).toEqual(['ticket']);
    });

    it('counts it does not get are no proof', async () => {
      const { discovery } = fakeDiscovery([KEYS[1]], keyRows);
      discovery.countUniqueColumns = async () => ({ data: { rowCount: null, columns: [{ distinctCount: null, nonNullCount: null }] } });
      expect((await profileTable(discovery, sampled(100))).uniqueKeysLeftOut).toEqual([{ column: 'ticket', reason: 'check_failed' }]);
    });

    it('checks at most 50 columns, in one statement, and names the others', async () => {
      const many = Array.from({ length: 53 }, (_, i) => col(`c${i}`, 'text'));
      const rows = Array.from({ length: 120 }, (_, r) => Object.fromEntries(many.map((c) => [c.name, `v${r}`])));
      const { discovery, calls } = fakeDiscovery(many, rows);
      const p = await profileTable(discovery, sampled(100));
      expect(calls.unique.map((c) => c.length)).toEqual([50]);
      expect(p.uniqueKeyCandidates).toHaveLength(50);
      expect(p.uniqueKeysLeftOut).toEqual(['c50', 'c51', 'c52'].map((column) => ({ column, reason: 'too_many_candidates' })));
    });

    it('a number that is unique by accident is no key, also when the sample held the whole table', async () => {
      const p = await profileTable(fakeDiscovery(KEYS, keyRows).discovery, sampled(1000));
      expect(p.uniqueKeyCandidates).not.toContain('cost_amount');
      expect(p.uniqueKeyCandidates).toContain('doc_id');
    });

    it.each(['id', 'ID', 'order_id', 'orderId', 'orderID', 'CUSTOMER_NO', 'customer key', 'custkey', 'BARCODE', 'ss_item_sk', 'id_customer', 'invoiceNumber', 'line_seq', 'ACCOUNT_CODE_2', 'UUID'])(
      '%s reads like a key',
      (name) => expect(isKeyLikeName(name)).toBe(true),
    );
    it.each(['FIELD_ESTIMATE_AMOUNT', 'DAILY_FIELD_COST', 'paid', 'humidity', 'notes', 'num_orders', 'NUMBER_OF_WELLS', 'no_of_items', 'ref_price', 'depth', 'idle_minutes', '', '42'])(
      '"%s" does not',
      (name) => expect(isKeyLikeName(name)).toBe(false),
    );
  });

  it('marks every column inconclusive (no_rows) on an empty table, not all empty', async () => {
    const { discovery } = fakeDiscovery(COLUMNS, []);
    const p = await profileTable(discovery, input());
    expect(p.sampledRows).toBe(0);
    expect(p.columns.every((c) => c.status === 'inconclusive' && c.reasonCode === 'no_rows' && c.allEmpty === null)).toBe(true);
  });

  describe('values for the describe prompt (#1556)', () => {
    const columns = [col('region', 'text'), col('contact_email', 'text'), col('seen_on', 'text')];
    // 20 regions, 3 addresses, and 10 dates that come before 10 other words by frequency
    const rows = Array.from({ length: 100 }, (_, i) => ({
      region: `Region ${String((i % 20) + 1).padStart(2, '0')}`,
      contact_email: `${SENTINEL}${i % 3}@example.com`,
      seen_on: i < 60 ? `2024-03-${10 + (i % 10)}` : `unknown ${(i % 10) + 1}`,
    }));
    const run = async (maxSampleValues: number) => {
      const fake = fakeDiscovery(columns, rows);
      const p = await profileTable(fake.discovery, input({ settings: { ...settings, maxSampleValues } }));
      const by = Object.fromEntries(p.columns.map((c) => [c.name, c]));
      const statementLimit = jest.mocked(fake.discovery.getTopValuesOfColumns).mock.calls[0][6];
      return { p, by, calls: fake.calls, statementLimit };
    };

    it('keeps up to 50 values for the prompt and maxSampleValues for the model, in the same statement', async () => {
      const { p, by, calls, statementLimit } = await run(5);
      expect(by.region.describeValues).toHaveLength(20);
      expect(by.region.sampleValues).toEqual(by.region.describeValues!.slice(0, 5));
      expect(describeColumnLine(by.region, p)).toContain('Region 20');
      expect(statementLimit).toBe(50);
      expect(calls.values).toEqual([['region', 'seen_on']]);
      expect(p.warehouseQueries).toBe(5);
      // Dates are detected on the first values only, as before
      expect(by.seen_on.describeValues).toHaveLength(20);
      expect(by.seen_on.dateFormat).toBe('YYYY-MM-DD');
    });

    it('reads no value into the profile with maxSampleValues 0', async () => {
      const { p, by, statementLimit } = await run(0);
      expect(p.columns.every((c) => c.sampleValues.length === 0 && c.describeValues === undefined)).toBe(true);
      expect(describeColumnLine(by.region, p)).not.toContain('values');
      expect(statementLimit).toBe(10);
      expect(p.warehouseQueries).toBe(5);
    });

    it('has none for a deny-pattern column', async () => {
      const { p, by, calls } = await run(5);
      expect(by.contact_email).toMatchObject({ sampleValues: [], sampleValuesReason: 'deny_pattern' });
      expect(by.contact_email.describeValues).toBeUndefined();
      expect([...calls.values.flat(), ...calls.singles]).not.toContain('contact_email');
      expect(JSON.stringify(p)).not.toContain(SENTINEL);
    });
  });

  it('respects maxSampleValues and the sample size', async () => {
    const { discovery } = fakeDiscovery(COLUMNS, rowsOf(30));
    const p = await profileTable(discovery, input({ settings: { ...settings, sampleRows: 6, maxSampleValues: 2 } }));
    expect(p.sampledRows).toBe(6);
    expect(p.columns.find((c) => c.name === 'status')!.sampleValues).toHaveLength(2);
  });

  it('fails the table only when its columns cannot be listed', async () => {
    const { discovery } = fakeDiscovery(COLUMNS, rowsOf(3), { failColumns: true });
    await expect(profileTable(discovery, input())).rejects.toBeInstanceOf(TableProfileError);
  });

  it('summarises evidence without any value', async () => {
    const { discovery } = fakeDiscovery(COLUMNS, rowsOf(60), { comment: 'Customer orders', uniqueConstraints: [['status', 'amount'], ['missing_col']] });
    const p = await profileTable(discovery, input());
    const summary = summarizeTableProfile(p);
    expect(summary).toMatchObject({
      table: 'sales.orders', columns: 8, inconclusiveColumns: 0, hasComment: true, commentedColumns: 1,
      allEmptyColumns: ['legacy_note'], dateFormatColumns: ['created_txt'], uniqueKeys: [
        { columns: ['status', 'amount'], basis: 'declared' },
        { columns: ['code'], basis: 'sample' },
        { columns: ['email'], basis: 'sample' },
      ],
    });
    const evidence = p.columns.map((c) => columnEvidence(c, p.sampledRows));
    const text = JSON.stringify({ summary, evidence });
    for (const value of ['Open', 'Closed', 'Pending', 'C0001', '2024-0', 'Customer orders', 'Order status', '10.5']) {
      expect(text).not.toContain(value);
    }
    expect(evidence[0]).not.toHaveProperty('min');
    expect(evidence[0]).not.toHaveProperty('sampleValues');
  });
});

describe('the random sample (#1345)', () => {
  const columns = [col('id', 'integer'), col('status', 'character varying')];
  const rows = rowsOf(30);

  /** `answer`: what a statistics statement over random rows gives in place of the usual result. */
  function setup(answer: 'random' | 'first_rows' | 'too_few' | 'fails' | 'times_out') {
    const fake = fakeDiscovery(columns, rows);
    const inner = fake.discovery.profileColumnStats;
    const asked: unknown[] = [];
    fake.discovery.profileColumnStats = jest.fn(async (...args: Parameters<ProfileDiscovery['profileColumnStats']>) => {
      const random = args[6];
      asked.push(random);
      if (random && answer === 'fails') throw new RandomSampleFailedError(new Error('TABLESAMPLE is not allowed here'));
      if (random && answer === 'times_out') throw new RandomSampleFailedError(Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' }));
      const res = await inner(...args);
      if (!random) return res;
      return { data: { ...res.data, sampleKind: answer === 'first_rows' ? ('first_rows' as const) : ('random' as const), ...(answer === 'too_few' ? { tooFewRows: true } : {}) } };
    });
    const profile = (extra: Record<string, unknown> = {}) =>
      profileTable(fake.discovery, {
        connectionId: 'c', databaseName: 'db', tableFQN: 's.t', foreignKeys: [], rowCountEstimate: 5000, settings: { ...settings, ...extra },
      });
    /** The last argument of the values statement: the request for random rows, or the limit. */
    const valuesArgs = () => jest.mocked(fake.discovery.getTopValuesOfColumns).mock.calls[0].slice(7);
    return { fake, asked, profile, valuesArgs };
  }

  it('asks for random rows, with the row estimate, for both statements and records the kind', async () => {
    const t = setup('random');
    const profile = await t.profile();
    expect(t.asked).toEqual([{ rowCountEstimate: 5000 }]);
    expect(t.valuesArgs()).toEqual([{ rowCountEstimate: 5000 }]);
    expect(profile.sampleKind).toBe('random');
    expect(summarizeTableProfile(profile).sampleKind).toBe('random');
    // Random rows are never the whole table, however few they are
    expect(profile.readWhole).toBeUndefined();
  });

  it('asks for none with the setting off', async () => {
    const t = setup('random');
    const profile = await t.profile({ randomSample: false });
    expect(t.asked).toEqual([undefined]);
    expect(t.valuesArgs()).toEqual([]);
    expect(profile.sampleKind).toBe('first_rows');
  });

  it.each(['first_rows', 'too_few', 'fails'] as const)('reads the first rows in every statement when the random sample is %s', async (answer) => {
    const t = setup(answer);
    const profile = await t.profile();
    // One extra statement at most, and none when the first one already read the first rows
    expect(t.asked).toEqual(answer === 'first_rows' ? [{ rowCountEstimate: 5000 }] : [{ rowCountEstimate: 5000 }, undefined]);
    expect(t.valuesArgs()).toEqual([]);
    expect(profile.sampleKind).toBe('first_rows');
    expect(profile.status).toBe('profiled');
    expect(profile.sampledRows).toBe(30);
  });

  it('reads the first rows, which cost little, when the random sample ran out of time', async () => {
    const t = setup('times_out');
    const profile = await t.profile();
    expect(t.asked).toEqual([{ rowCountEstimate: 5000 }, undefined]);
    expect(profile.sampleKind).toBe('first_rows');
    expect(profile.status).toBe('profiled');
  });
});
