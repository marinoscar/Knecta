import { DuckFixture } from '../fixture/duckdb-fixture';
import { FIXTURE_SCHEMA } from '../../../src/benchmarks/packs/knecta-fixture/data';
import { loadQuestions } from '../../../src/benchmarks/suites/questions';
import { QUESTIONS_PATH, VERIFIED_QUERIES_PATH } from '../lib/pack';
import { loadVerifiedQueries, normalizeQuestion, syncVerifiedQueries } from '../../../src/benchmarks/suites/verified-queries';
import { parseArgs } from '../lib/cli';
import { validateReadOnly } from '../../../src/connections/drivers/read-only-sql';
import { normalizeSql } from '../../../src/ontologies/verified-queries/verified-query-match';

/** The benchmark's verified queries (DA2.15). */
describe('benchmark verified-queries.yaml', () => {
  const verified = loadVerifiedQueries(VERIFIED_QUERIES_PATH);
  const questions = loadQuestions(QUESTIONS_PATH);

  it('has several pairs, all read-only and on the fixture schema', () => {
    expect(verified.length).toBeGreaterThanOrEqual(6);
    for (const v of verified) {
      expect(() => validateReadOnly(v.sql, { dialect: 'postgresql' })).not.toThrow();
      expect(v.sql).toContain(`${FIXTURE_SCHEMA}.`);
    }
  });

  it('never repeats a benchmark question (paraphrases only, so the run measures generalisation)', () => {
    const benchmark = new Set(questions.map((q) => normalizeQuestion(q.question)));
    for (const v of verified) {
      expect({ question: v.question, isBenchmarkQuestion: benchmark.has(normalizeQuestion(v.question)) }).toEqual({
        question: v.question,
        isBenchmarkQuestion: false,
      });
    }
  });

  it('never copies a benchmark reference query', () => {
    const references = new Set(questions.filter((q) => q.referenceSql).map((q) => normalizeSql(q.referenceSql!)));
    for (const v of verified) {
      expect({ question: v.question, copiesReference: references.has(normalizeSql(v.sql)) }).toEqual({
        question: v.question,
        copiesReference: false,
      });
    }
  });

  describe('on the fixture (DuckDB)', () => {
    let db: DuckFixture;
    beforeAll(async () => {
      db = await DuckFixture.create();
    }, 60000);
    afterAll(() => db.close());

    it('every verified SQL statement runs and returns rows', async () => {
      for (const v of verified) {
        const res = await db.query(v.sql);
        expect({ question: v.question, rows: res.rows.length > 0 }).toEqual({ question: v.question, rows: true });
      }
    });
  });
});

describe('syncVerifiedQueries', () => {
  it('replaces the ontology\'s verified queries through the controller methods', async () => {
    const writer = {
      list: jest.fn().mockResolvedValue({ items: [{ id: 'old-1' }, { id: 'old-2' }] }),
      create: jest.fn().mockResolvedValue({ id: 'new' }),
      delete: jest.fn().mockResolvedValue(undefined),
    };
    const n = await syncVerifiedQueries(writer, 'ont', 'user', [{ question: 'Q one', sql: 'SELECT 1 FROM t' }], () => undefined);
    expect(n).toBe(1);
    expect(writer.delete.mock.calls).toEqual([
      ['ont', 'old-1', 'user'],
      ['ont', 'old-2', 'user'],
    ]);
    expect(writer.create).toHaveBeenCalledWith('ont', { question: 'Q one', sql: 'SELECT 1 FROM t', notes: null }, 'user');
  });

  it('removes them all for a run without verified queries', async () => {
    const writer = { list: jest.fn().mockResolvedValue({ items: [{ id: 'a' }] }), create: jest.fn(), delete: jest.fn() };
    expect(await syncVerifiedQueries(writer, 'ont', 'user', [], () => undefined)).toBe(0);
    expect(writer.delete).toHaveBeenCalledTimes(1);
    expect(writer.create).not.toHaveBeenCalled();
  });
});

describe('--verified-queries', () => {
  it('is off by default, takes an optional file', () => {
    expect(parseArgs([]).verifiedQueries).toBeNull();
    expect(parseArgs(['--verified-queries']).verifiedQueries).toBe('default');
    expect(parseArgs(['--verified-queries', '--runs', '1']).verifiedQueries).toBe('default');
    expect(parseArgs(['--verified-queries', 'my.yaml']).verifiedQueries).toBe('my.yaml');
    expect(parseArgs(['--verified-queries=my.yaml']).verifiedQueries).toBe('my.yaml');
  });
});
