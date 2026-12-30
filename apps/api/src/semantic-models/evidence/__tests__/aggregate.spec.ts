/** Counting claims over statements (#1346): once per statement, by distinct fingerprint and login, and what fails by reason only. */
import { Logger } from '@nestjs/common';
import {
  aggregateClaims,
  claimsOfStatement,
  collectClaims,
  limitClaims,
  MAX_CLAIMS_PER_KIND,
  MAX_FINGERPRINT_HASHES,
  mergeClaim,
} from '../aggregate';
import type { EvidenceClaim } from '../claims';
import { MAX_STATEMENT_LENGTH } from '../read-statement';
import { shopVocabulary, statement } from './fixtures';

const vocabulary = shopVocabulary();
const day = (n: number) => new Date(Date.UTC(2026, 0, n));
const only = (claims: EvidenceClaim[], kind: EvidenceClaim['kind']) => claims.filter((c) => c.kind === kind);

const JOIN = 'SELECT o.order_id FROM orders o JOIN customers c ON c.customer_id = o.customer_id';

describe('aggregateClaims', () => {
  it('counts a claim once per statement, however often the statement makes it', () => {
    const { claims } = aggregateClaims([statement(`${JOIN} WHERE o.status = 'open' AND o.status = 'open' UNION ALL ${JOIN} WHERE o.status = 'open'`)], vocabulary);

    expect(claims.map((c) => [c.kind, c.statements])).toEqual(claims.map((c) => [c.kind, 1]));
    expect(only(claims, 'join')).toHaveLength(1);
    expect(only(claims, 'filter')).toHaveLength(1);
  });

  it('counts statements, distinct fingerprints, logins and the times they ran', () => {
    const { claims, summary } = aggregateClaims(
      [
        statement(`${JOIN} WHERE o.amount > 10`, { loginHash: 'login-a', at: day(5) }),
        // The same but for a value, the case and the spaces
        statement(`select o.order_id  from orders o join customers c on c.customer_id = o.customer_id where o.amount > 99`, { loginHash: 'login-b', at: day(2) }),
        statement(JOIN, { loginHash: 'login-a', at: day(9) }),
        statement(JOIN),
      ],
      vocabulary,
    );

    expect(only(claims, 'join')[0]).toMatchObject({ statements: 4, fingerprints: 2, logins: 2, firstSeen: day(2), lastSeen: day(9) });
    expect(summary).toMatchObject({ read: 4, parsed: 4, failed: {}, claimsLeftOut: 0 });
  });

  it('keeps the two spellings of one join apart from a join on other columns', () => {
    const { claims } = aggregateClaims(
      [statement(JOIN), statement('SELECT c.region FROM customers c, orders o WHERE o.customer_id = c.customer_id'), statement('SELECT 1 FROM orders o JOIN customers c ON c.customer_id = o.order_id')],
      vocabulary,
    );

    expect(only(claims, 'join').map((c) => c.statements)).toEqual([2, 1]);
  });

  it('keeps claims of different sources apart', () => {
    const { claims } = aggregateClaims([statement(JOIN, { sourceKind: 'view', sourceRef: 'v_orders' }), statement(JOIN, { sourceKind: 'sql_file', sourceRef: 'part-1' })], vocabulary);

    expect(only(claims, 'join').map((c) => [c.sourceKind, c.sourceRef, c.statements]).sort()).toEqual([
      ['sql_file', 'part-1', 1],
      ['view', 'v_orders', 1],
    ]);
  });

  it('counts the filters beside an expression', () => {
    const { claims } = aggregateClaims(
      [
        statement("SELECT SUM(amount) AS sales FROM orders WHERE status = 'open'"),
        statement("SELECT SUM(amount) AS sales FROM orders WHERE status = 'open' AND channel = 'web'"),
        statement('SELECT SUM(amount) AS sales FROM orders'),
      ],
      vocabulary,
    );

    const [expression] = only(claims, 'expression');
    expect(expression.statements).toBe(3);
    expect(expression.filters.map((f) => [f.column, f.expression, f.statements])).toEqual([
      ['status', "= 'open'", 2],
      ['channel', "= 'web'", 1],
    ]);
  });
});

describe('statements that fail', () => {
  const SECRET = 'zzsecreto';
  const failing = [
    statement(`SELECT ${SECRET} FROM (((`),
    statement(`UPDATE orders SET status = '${SECRET}'`),
    statement(`SELECT amount FROM ${SECRET}_table`),
    statement(`SELECT '${SECRET}' FROM orders WHERE amount > ${'1'.repeat(MAX_STATEMENT_LENGTH)}`),
    statement(`SELECT '${SECRET}`),
    statement(''),
    statement(`CREATE FUNCTION ${SECRET}() RETURNS int AS $$ SELECT 1 $$ LANGUAGE sql`),
  ];
  const spies: jest.SpyInstance[] = [];

  beforeEach(() => {
    for (const method of ['log', 'info', 'warn', 'error', 'debug', 'trace'] as const) spies.push(jest.spyOn(console, method));
    for (const method of ['log', 'warn', 'error', 'debug', 'verbose'] as const) spies.push(jest.spyOn(Logger.prototype, method));
    spies.push(jest.spyOn(process.stdout, 'write'), jest.spyOn(process.stderr, 'write'));
  });
  afterEach(() => spies.splice(0).forEach((s) => s.mockRestore()));

  it('are counted by reason, and no text of them is returned or logged', async () => {
    const reasons = failing.map((s) => {
      const result = claimsOfStatement(s, vocabulary);
      return result.parsed ? 'parsed' : result.reason;
    });
    const { claims, summary } = await collectClaims(failing, vocabulary);

    expect(reasons).toEqual(['parse_failed', 'not_a_query', 'no_known_table', 'too_long', 'parse_failed', 'not_a_query', 'not_a_query']);
    expect(claims).toEqual([]);
    expect(summary).toEqual({ read: 7, parsed: 0, failed: { parse_failed: 2, not_a_query: 3, no_known_table: 1, too_long: 1 }, claims: {}, claimsLeftOut: 0 });
    expect(JSON.stringify(summary)).not.toContain(SECRET);
    expect(spies.flatMap((s) => s.mock.calls)).toEqual([]);
  });

  it('refuses one character over the length limit and takes one at it', () => {
    const at = (length: number) => 'SELECT amount FROM orders'.padEnd(length, ' ');

    expect(claimsOfStatement(statement(at(MAX_STATEMENT_LENGTH)), vocabulary).parsed).toBe(true);
    expect(claimsOfStatement(statement(at(MAX_STATEMENT_LENGTH + 1)), vocabulary)).toEqual({ parsed: false, reason: 'too_long' });
  });
});

describe('collectClaims', () => {
  it('gives the same as aggregateClaims, a repeated text counted each time', async () => {
    const list = [statement(JOIN, { at: day(1) }), statement(JOIN, { at: day(3) }), statement(JOIN, { dialect: 'snowflake' })];
    async function* pages() {
      yield* list;
    }

    expect(await collectClaims(pages(), vocabulary)).toEqual(aggregateClaims(list, vocabulary));
  });

  it('lets other work run between statements and reports how far it is', async () => {
    let clock = 0;
    const now = jest.spyOn(performance, 'now').mockImplementation(() => (clock += 30));
    const progress: number[] = [];
    let other = 0;
    setImmediate(() => other++);

    await collectClaims([statement(JOIN), statement(JOIN)], vocabulary, { onProgress: (n) => progress.push(n) });
    now.mockRestore();

    expect(other).toBe(1);
    expect(progress).toEqual([1, 2, 2]);
  });

  it('stops with the reason of its signal', async () => {
    const stop = new AbortController();
    const reason = new Error('cancelled');
    stop.abort(reason);

    await expect(collectClaims([statement(JOIN)], vocabulary, { signal: stop.signal })).rejects.toBe(reason);
    await expect(collectClaims([], vocabulary, { signal: stop.signal })).rejects.toBe(reason);
  });
});

describe('mergeClaim and limitClaims', () => {
  const join = (list: Parameters<typeof aggregateClaims>[0]) => only(aggregateClaims(list, vocabulary).claims, 'join')[0];

  it('adds counts and merges distinct ones by their hashes', () => {
    const first = join([statement(JOIN, { loginHash: 'login-a', at: day(3) })]);
    const second = join([statement(JOIN, { loginHash: 'login-a', at: day(1) }), statement(`${JOIN} WHERE o.amount > 1`, { loginHash: 'login-b', at: day(7) })]);

    expect(mergeClaim(first, second)).toMatchObject({ statements: 3, fingerprints: 2, logins: 2, firstSeen: day(1), lastSeen: day(7) });
  });

  it('never counts fewer distinct statements than it was told, beyond the hashes it keeps', () => {
    const claim = join([statement(JOIN)]);
    const stored = { ...claim, fingerprints: 900, fingerprintHashes: Array.from({ length: MAX_FINGERPRINT_HASHES }, (_, i) => `h${i}`) };
    const merged = mergeClaim(stored, { ...claim, fingerprintHashes: ['new'] });

    expect(merged.fingerprints).toBe(900);
    expect(merged.fingerprintHashes).toHaveLength(MAX_FINGERPRINT_HASHES);
  });

  it('keeps the most used claims of a kind and says how many it left out', () => {
    const claim = join([statement(JOIN)]);
    const many = Array.from({ length: MAX_CLAIMS_PER_KIND + 3 }, (_, i) => ({ ...claim, subjectHash: String(i).padStart(6, '0'), fingerprints: i < 3 ? 1 : 2 }));

    const { claims, leftOut } = limitClaims(many);

    expect(leftOut).toBe(3);
    expect(claims.every((c) => c.fingerprints === 2)).toBe(true);
  });
});
