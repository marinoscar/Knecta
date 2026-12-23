import {
  ADMIN_DIAGNOSTICS_MAX_PAGE_SIZE,
  ADMIN_DIAGNOSTICS_PAGE_SIZE,
  adminDiagnosticsExportQuerySchema,
  adminDiagnosticsListQuerySchema,
  adminMessageDiagnosticsQuerySchema,
} from './admin-diagnostics-query.dto';
import { DIAGNOSTIC_MODES, DIAGNOSTIC_OUTCOMES } from '../outcome';
import { DIAGNOSTIC_SIGNAL_CODES } from '../types';

/** DIAG.4 (#518): the queries of the three administrator routes. */
const UUID = '11111111-1111-4111-8111-111111111111';
const INJECTION = "'; DROP TABLE data_chats; --";
const FILTER_KEYS = ['from', 'to', 'outcome', 'mode', 'rating', 'signal', 'userId'] as const;

describe.each([
  ['list', adminDiagnosticsListQuerySchema],
  ['export', adminDiagnosticsExportQuerySchema],
] as const)('admin diagnostics %s query: filters', (_name, schema) => {
  const parse = (q: Record<string, unknown>) => schema.safeParse(q);
  const data = (q: Record<string, unknown>) => schema.parse(q) as Record<string, any>;

  it('has no filter by default, and an empty value is the same as none', () => {
    const none = data({});
    const empty = data(Object.fromEntries(FILTER_KEYS.map((k) => [k, ''])));
    for (const key of FILTER_KEYS) {
      expect(none[key]).toBeUndefined();
      expect(empty[key]).toBeUndefined();
    }
  });

  it.each([
    ['outcome', DIAGNOSTIC_OUTCOMES],
    ['mode', DIAGNOSTIC_MODES],
    ['rating', ['up', 'down', 'none']],
    ['signal', DIAGNOSTIC_SIGNAL_CODES],
  ] as const)('accepts every %s value', (key, values) => {
    for (const value of values) expect(data({ [key]: value })[key]).toBe(value);
    expect(parse({ [key]: 'nope' }).success).toBe(false);
  });

  it.each(FILTER_KEYS)('rejects SQL-like text in %s', (key) => {
    expect(parse({ [key]: INJECTION }).success).toBe(false);
  });

  it('userId must be a uuid', () => {
    expect(data({ userId: UUID }).userId).toBe(UUID);
    expect(parse({ userId: 'u1' }).success).toBe(false);
  });

  it.each(['from', 'to'] as const)('%s is an ISO 8601 instant with a time zone, parsed to a Date', (key) => {
    expect(data({ [key]: '2026-01-02T03:04:05Z' })[key]).toEqual(new Date('2026-01-02T03:04:05Z'));
    expect(data({ [key]: '2026-01-02T03:04:05.123-06:00' })[key]).toEqual(new Date('2026-01-02T09:04:05.123Z'));
    for (const bad of ['2026-01-02', '2026-01-02T03:04:05', 'yesterday', '1767323045000', '2026-13-01T00:00:00Z']) {
      expect({ bad, ok: parse({ [key]: bad }).success }).toEqual({ bad, ok: false });
    }
  });

  it('requires to to be after from', () => {
    const from = '2026-01-02T00:00:00Z';
    expect(parse({ from, to: '2026-01-02T00:00:00.001Z' }).success).toBe(true);
    for (const to of [from, '2026-01-01T23:59:59Z', '2026-01-02T01:00:00+01:00']) {
      const res = parse({ from, to });
      expect(res.success).toBe(false);
      expect((res as any).error.issues[0].path).toEqual(['to']);
    }
  });
});

describe('admin diagnostics list paging', () => {
  it('defaults to page 1 of 50 and coerces the query strings', () => {
    expect(ADMIN_DIAGNOSTICS_PAGE_SIZE).toBe(50);
    expect(adminDiagnosticsListQuerySchema.parse({})).toMatchObject({ page: 1, pageSize: 50 });
    expect(adminDiagnosticsListQuerySchema.parse({ page: '3', pageSize: '10' })).toMatchObject({ page: 3, pageSize: 10 });
  });

  it('allows at most 100 per page', () => {
    expect(ADMIN_DIAGNOSTICS_MAX_PAGE_SIZE).toBe(100);
    expect(adminDiagnosticsListQuerySchema.safeParse({ pageSize: '100' }).success).toBe(true);
    for (const q of [{ pageSize: '101' }, { pageSize: '0' }, { page: '0' }, { page: '1.5' }, { page: 'x' }]) {
      expect(adminDiagnosticsListQuerySchema.safeParse(q).success).toBe(false);
    }
  });
});

describe('admin diagnostics format and level', () => {
  it('export defaults to jsonl shareable and accepts jsonl or md', () => {
    expect(adminDiagnosticsExportQuerySchema.parse({})).toMatchObject({ format: 'jsonl', level: 'shareable' });
    expect(adminDiagnosticsExportQuerySchema.parse({ format: 'md', level: 'full' })).toMatchObject({ format: 'md', level: 'full' });
    expect(adminDiagnosticsExportQuerySchema.safeParse({ format: 'json' }).success).toBe(false);
    expect(adminDiagnosticsExportQuerySchema.safeParse({ level: 'public' }).success).toBe(false);
  });

  it('one answer defaults to json shareable and accepts json or md', () => {
    expect(adminMessageDiagnosticsQuerySchema.parse({})).toEqual({ format: 'json', level: 'shareable' });
    expect(adminMessageDiagnosticsQuerySchema.parse({ format: 'md' }).format).toBe('md');
    expect(adminMessageDiagnosticsQuerySchema.safeParse({ format: 'jsonl' }).success).toBe(false);
    expect(adminMessageDiagnosticsQuerySchema.safeParse({ level: 'x' }).success).toBe(false);
  });
});
