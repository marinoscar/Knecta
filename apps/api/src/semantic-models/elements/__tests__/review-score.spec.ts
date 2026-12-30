/** What a person should review first (#1350): the points of every reason, the levels, the reasons and the uses. */
import { Prisma } from '@prisma/client';
import { PROVENANCE_KINDS } from '../provenance';
import {
  CHECKED_KINDS,
  MAX_REVIEW_REASONS,
  RANK_FROM,
  REVIEW_REASONS,
  RISK_POINTS,
  USED_OFTEN_FROM,
  isNamesOnly,
  namesOnlyWhere,
  reviewOf,
  riskOf,
  usesOf,
  type ScoredRow,
} from '../review-score';

/** A field that the database declares, with a source beyond names: no points at all. */
const row = (change: Partial<Record<keyof ScoredRow, unknown>> = {}): ScoredRow =>
  ({ kind: 'field', origin: 'declared', checkStatus: 'passed', reasonCode: null, provenance: [{ kind: 'note' }], ...change }) as ScoredRow;

const sql = (statements?: number, kind = 'sql_file') => ({ kind, ...(statements === undefined ? {} : { statements }) });
const view = (viewName: string) => ({ kind: 'view', viewName });

describe('the weights', () => {
  it('are these', () => {
    expect(RISK_POINTS).toEqual({
      check: { failed: 300, inconclusive: 200, not_checked: 100, passed: 0 },
      finding: { fan_out: 40, filter_value_unknown: 30 },
      origin: { model_suggested: 20, inferred: 15 },
      namesOnly: 10,
    });
    expect(RANK_FROM).toEqual({ high: 200, medium: 25 });
    expect(USED_OFTEN_FROM).toBe(10);
  });

  it('let the check decide: all other points together are fewer than one step of it', () => {
    const { check, finding, origin, namesOnly } = RISK_POINTS;
    const rest = Math.max(...Object.values(finding)) + Math.max(...Object.values(origin)) + namesOnly;
    const steps = Object.values(check).sort((a, b) => a - b);
    for (let i = 1; i < steps.length; i += 1) expect(rest).toBeLessThan(steps[i] - steps[i - 1]);
  });
});

describe('the points and the reason of each thing that is uncertain', () => {
  it.each([
    ['nothing', row(), 0, [], 'low'],
    ['a failed check', row({ checkStatus: 'failed' }), 300, ['check_failed'], 'high'],
    ['an inconclusive check', row({ checkStatus: 'inconclusive' }), 200, ['check_inconclusive'], 'high'],
    ['a relationship nobody checked', row({ kind: 'relationship', origin: 'generated', checkStatus: 'not_checked' }), 100, ['not_checked'], 'medium'],
    ['a metric nobody checked', row({ kind: 'metric', checkStatus: 'not_checked' }), 100, ['not_checked'], 'medium'],
    ['a field nobody checked', row({ kind: 'field', checkStatus: 'not_checked' }), 0, [], 'low'],
    ['a dataset nobody checked', row({ kind: 'dataset', checkStatus: 'not_checked' }), 0, [], 'low'],
    ['a fan out', row({ reasonCode: 'fan_out' }), 40, ['fan_out'], 'medium'],
    ['an unknown filter value', row({ reasonCode: 'filter_value_unknown' }), 30, ['filter_value_unknown'], 'medium'],
    ['a suggestion of the model', row({ origin: 'model_suggested' }), 20, ['model_suggested'], 'low'],
    ['an inferred element', row({ origin: 'inferred' }), 15, ['inferred'], 'low'],
    ['names only', row({ origin: 'generated', provenance: [] }), 10, ['names_only'], 'low'],
    ['an inferred element of names only', row({ origin: 'inferred', provenance: [] }), 25, ['inferred', 'names_only'], 'medium'],
    ['a suggestion of names only', row({ origin: 'model_suggested', provenance: [] }), 30, ['model_suggested', 'names_only'], 'medium'],
  ] as const)('%s', (_title, given, points, reasons, rank) => {
    expect(riskOf(given)).toBe(points);
    expect(reviewOf(given)).toEqual({ rank, reasons, uses: null });
  });

  it.each([[null], ['low_match'], ['dry_run_failed'], ['plain_aggregate'], ['FAN_OUT'], ['toString']])('gives no points and no reason for the other code %p', (reasonCode) => {
    expect(riskOf(row({ reasonCode }))).toBe(0);
    expect(reviewOf(row({ reasonCode })).reasons).toEqual([]);
  });

  it('gives no points for the origins that a database or a person states', () => {
    for (const origin of ['declared', 'generated', 'imported', 'user']) expect(riskOf(row({ origin }))).toBe(0);
  });

  it('counts only relationships and metrics as checked at generation', () => {
    expect([...CHECKED_KINDS].sort()).toEqual(['metric', 'relationship']);
  });
});

describe('the reasons', () => {
  const worst = { kind: 'relationship', origin: 'model_suggested', checkStatus: 'failed', reasonCode: 'fan_out' };

  it('are at most four, most important first', () => {
    const review = reviewOf(row({ ...worst, provenance: [sql(USED_OFTEN_FROM)] }));
    expect(MAX_REVIEW_REASONS).toBe(4);
    // A SQL file is a source beyond names, so the fourth is its use
    expect(review.reasons).toEqual(['check_failed', 'fan_out', 'model_suggested', 'used_often']);
    expect(reviewOf(row({ ...worst, provenance: [] }), true).reasons).toEqual(['check_failed', 'fan_out', 'model_suggested', 'names_only']);
  });

  it('keep the order of the list of reasons', () => {
    for (const unused of [false, true]) {
      const { reasons } = reviewOf(row({ ...worst, provenance: null }), unused);
      expect(reasons.map((r) => REVIEW_REASONS.indexOf(r))).toEqual(reasons.map((r) => REVIEW_REASONS.indexOf(r)).sort((a, b) => a - b));
    }
  });
});

describe('uses', () => {
  it.each([
    ['no provenance', undefined, null],
    ['null', null, null],
    ['JSON that is no list', { kind: 'view' }, null],
    ['an empty list', [], null],
    ['sources that show no statement', [{ kind: 'note' }, { kind: 'catalog' }], null],
    ['a view', [view('public.v_orders')], 1],
    ['two views', [view('public.a'), view('public.b')], 2],
    ['statements of a SQL file and of the query history', [sql(4), sql(3, 'query_history')], 7],
    ['views and statements', [view('public.a'), sql(9)], 10],
    ['a SQL file without counts', [sql()], null],
    ['statements in another kind', [{ kind: 'document', statements: 50 }], null],
  ])('of %s', (_title, provenance, uses) => {
    expect(usesOf(row({ provenance }))).toBe(uses);
  });

  it('is used often from ten on', () => {
    expect(reviewOf(row({ provenance: [sql(9)] })).reasons).toEqual([]);
    expect(reviewOf(row({ provenance: [sql(10)] }))).toEqual({ rank: 'low', reasons: ['used_often'], uses: 10 });
  });

  it('is 0 and unused only when it is known that the SQL does not show the element', () => {
    expect(reviewOf(row(), true)).toEqual({ rank: 'low', reasons: ['unused'], uses: 0 });
    expect(reviewOf(row())).toEqual({ rank: 'low', reasons: [], uses: null });
    // What is seen wins over what the caller says
    expect(reviewOf(row({ provenance: [view('public.a')] }), true)).toEqual({ rank: 'low', reasons: [], uses: 1 });
  });

  it('never changes the rank', () => {
    const risky = { kind: 'metric', checkStatus: 'not_checked' };
    expect(reviewOf(row({ ...risky, provenance: [sql(1000)] })).rank).toBe('medium');
    expect(reviewOf(row(risky), true).rank).toBe('medium');
  });
});

/** Every way a row can stand to `names_only`. */
const PROVENANCES: [string, unknown, boolean][] = [
  ['absent', undefined, true],
  ['SQL null', null, true],
  ['JSON null', Prisma.JsonNull, true],
  ['an empty list', [], true],
  ['catalog and profile', [{ kind: 'catalog' }, { kind: 'profile' }], true],
  ...PROVENANCE_KINDS.filter((k) => k !== 'catalog' && k !== 'profile').map((kind): [string, unknown, boolean] => [kind, [{ kind: 'catalog' }, { kind }], false]),
];

describe('names only', () => {
  const KINDS = ['dataset', 'field', 'relationship', 'metric'];
  const ORIGINS = ['declared', 'inferred', 'model_suggested', 'generated', 'imported', 'user'];

  it.each(PROVENANCES)('with a provenance that is %s: %#', (_title, provenance, beyondNothing) => {
    for (const kind of KINDS) {
      for (const origin of ORIGINS) {
        const known = origin === 'user' || (kind === 'relationship' && origin === 'declared');
        const value = provenance === Prisma.JsonNull ? null : provenance;
        const given = row({ kind, origin, provenance: value });
        expect({ kind, origin, namesOnly: isNamesOnly(given) }).toEqual({ kind, origin, namesOnly: !known && beyondNothing });
        expect(reviewOf(given).reasons.includes('names_only')).toBe(!known && beyondNothing);
      }
    }
  });

  it('names every kind of source but the database itself in the filter', () => {
    const where = JSON.stringify(namesOnlyWhere());
    for (const kind of PROVENANCE_KINDS) expect(where.includes(`"kind":"${kind}"`)).toBe(kind !== 'catalog' && kind !== 'profile');
    expect(where).toContain('"origin":"user"');
    expect(where).toContain('"kind":"relationship","origin":"declared"');
  });
});
