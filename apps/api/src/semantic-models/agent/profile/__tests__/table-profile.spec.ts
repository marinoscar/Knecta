import type { ColumnInfo } from '../../../../connections/drivers/driver.interface';
import { DEFAULT_VALUE_INDEX_DENY_PATTERNS } from '../../../../common/schemas/settings.schema';
import {
  ProfileDiscovery,
  TableProfileError,
  columnEvidence,
  deriveFlags,
  detectDateFormat,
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
  comment?: string | null;
  failColumns?: boolean;
  uniqueConstraints?: string[][];
} = {}) {
  const calls = { stats: [] as string[][], values: [] as string[] };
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
    getTopColumnValues: jest.fn(async (_c, _d, _s, _t, column, sampleRows, limit) => {
      calls.values.push(column);
      if (opts.failValuesFor?.includes(column)) throw new Error('values failed');
      const counts = new Map<string, number>();
      for (const r of rows.slice(0, sampleRows)) {
        const v = r[column];
        if (v === null || v === undefined || String(v).trim() === '') continue;
        counts.set(String(v), (counts.get(String(v)) ?? 0) + 1);
      }
      const data = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, limit).map(([v]) => v);
      return { data };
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
    expect(calls.values).not.toContain('code');
    expect(code.sampleValues).toEqual([]);
    expect(code.sampleValuesReason).toBe('deny_pattern');
  });

  it('reads no value of a deny-pattern column', async () => {
    const { discovery, calls } = fakeDiscovery(COLUMNS, rowsOf(30));
    const p = await profileTable(discovery, input());
    const email = p.columns.find((c) => c.name === 'email')!;
    expect(calls.values).not.toContain('email');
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

  it('keeps the evidence when the values query fails', async () => {
    const { discovery } = fakeDiscovery(COLUMNS, rowsOf(30), { failValuesFor: ['status'] });
    const p = await profileTable(discovery, input());
    const status = p.columns.find((c) => c.name === 'status')!;
    expect(status).toMatchObject({ status: 'profiled', sampleValues: [], sampleValuesReason: 'values_query_failed', distinctCount: 3 });
  });

  it('marks every column inconclusive (no_rows) on an empty table, not all empty', async () => {
    const { discovery } = fakeDiscovery(COLUMNS, []);
    const p = await profileTable(discovery, input());
    expect(p.sampledRows).toBe(0);
    expect(p.columns.every((c) => c.status === 'inconclusive' && c.reasonCode === 'no_rows' && c.allEmpty === null)).toBe(true);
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
