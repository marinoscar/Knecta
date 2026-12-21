/** Pack grading rules, gold SQL renaming, sampling and COPY decoding (BM.21, #258). */
import { compareWithRule, gradingRuleInfo } from '../../grading/pack-rules';
import { gradeTrial } from '../../grading/trial-grade';
import { renameObjectsInSql } from '../gold-sql-rewrite';
import { stratumShares, stratifiedSample } from '../sample';
import { decodeCopyField, rewriteDdl } from '../pg-dump';
import { questionText } from '../../trials/trial-executor.service';

const rs = (rows: unknown[][], columns = rows[0]?.map((_, i) => `c${i}`) ?? ['c0']) => ({ columns, rows });

describe('grading rules', () => {
  it('bird_ex compares sets of rows: order and duplicates ignored, column order counts, no tolerance', () => {
    expect(compareWithRule('bird_ex', rs([[1, 'a'], [2, 'b']]), rs([[2, 'b'], [1, 'a'], [1, 'a']])).equal).toBe(true);
    expect(compareWithRule('bird_ex', rs([[1, 'a']]), rs([['a', 1]])).equal).toBe(false);
    expect(compareWithRule('bird_ex', rs([[0.5]]), rs([['0.5']])).equal).toBe(true);
    expect(compareWithRule('bird_ex', rs([[0.5]]), rs([[0.5000001]])).equal).toBe(false);
    expect(compareWithRule('bird_ex', rs([[1]]), rs([[1, 2]])).reason).toMatch(/column count differs/);
    // Knecta's own rule accepts the extra column
    expect(compareWithRule('knecta', rs([[1]]), rs([[1, 2]])).equal).toBe(true);
  });

  it('livesqlbench_soft_ex rounds to 2 decimals and compares as a list only when order matters', () => {
    expect(compareWithRule('livesqlbench_soft_ex', rs([[1.234], [2]]), rs([[2], [1.2349]])).equal).toBe(true);
    const ordered = compareWithRule('livesqlbench_soft_ex', rs([[1], [2]]), rs([[2], [1]]), { orderMatters: true });
    expect(ordered).toEqual({ equal: false, reason: 'rows differ in order (order matters)' });
    expect(compareWithRule('livesqlbench_soft_ex', rs([[1.231]]), rs([[1.239]])).equal).toBe(false);
  });

  it('names each rule, and the grader uses the rule it is given', () => {
    expect(gradingRuleInfo(undefined).name).toBe('knecta');
    expect(gradingRuleInfo('bird_ex').title).toMatch(/BIRD execution accuracy/);
    const base = {
      question: { id: 'q', referenceSql: 'SELECT 1 AS a' },
      armMode: 'ontology' as const,
      outcome: 'answer' as const,
      finalSql: 'SELECT 1 AS a, 2 AS b',
      queryCalls: 1,
      reference: rs([[1]]),
      actual: rs([[1, 2]]),
      joinViolations: [],
    };
    expect(gradeTrial(base).verdict).toBe('pass');
    const strict = gradeTrial({ ...base, rule: 'bird_ex' });
    expect(strict.verdict).toBe('fail');
    expect(strict.resultSummary.mismatchKind).toBe('column_count');
  });
});

describe('hints', () => {
  it('are added to the question only when the benchmark gives them', () => {
    const q = { question: 'How many?', hint: "EUR refers to currency = 'EUR'" };
    expect(questionText(q, true)).toBe("How many?\n\nHint: EUR refers to currency = 'EUR'");
    expect(questionText(q, false)).toBe('How many?');
    expect(questionText({ question: 'How many?' }, true)).toBe('How many?');
  });
});

describe('renameObjectsInSql', () => {
  const renames = new Map([
    ['users', 'news__users'],
    ['articles', 'news__articles'],
    ['status_enum', 'news__status_enum'],
  ]);
  it('renames tables in FROM, JOIN, comma lists and as qualifiers, and types after ::', () => {
    expect(renameObjectsInSql('SELECT users.name, a.title FROM users, articles a JOIN users u2 ON u2.id = a.uid WHERE a.s = \'x\'::status_enum', renames)).toBe(
      'SELECT "news__users".name, a.title FROM "news__users", "news__articles" a JOIN "news__users" u2 ON u2.id = a.uid WHERE a.s = \'x\'::"news__status_enum"',
    );
  });
  it('leaves columns, strings, comments, schema-qualified names and CTE names alone', () => {
    const sql = "WITH users AS (SELECT id FROM articles) SELECT users, 'users' FROM users -- from users\nWHERE x.users = 1";
    expect(renameObjectsInSql(sql, renames)).toBe(
      "WITH users AS (SELECT id FROM \"news__articles\") SELECT users, 'users' FROM users -- from users\nWHERE x.users = 1",
    );
  });
});

describe('stratified sample', () => {
  it('shares a sample by stratum size with largest remainders', () => {
    expect(stratumShares({ simple: 148, moderate: 250, challenging: 102 }, 150)).toEqual({ simple: 44, moderate: 75, challenging: 31 });
    expect(stratumShares({ a: 3 }, 10)).toEqual({ a: 3 });
  });
  it('is deterministic for a seed and keeps the input order', () => {
    const items = Array.from({ length: 40 }, (_, i) => ({ i, s: i % 4 === 0 ? 'x' : 'y' }));
    const a = stratifiedSample(items, (t) => t.s, 10, 7);
    expect(a).toEqual(stratifiedSample(items, (t) => t.s, 10, 7));
    expect(a.map((t) => t.i)).toEqual([...a.map((t) => t.i)].sort((p, q) => p - q));
    expect(a.filter((t) => t.s === 'x')).toHaveLength(3);
  });
});

describe('pg_dump text', () => {
  it('decodes COPY text fields', () => {
    expect(decodeCopyField('\\N')).toBeNull();
    expect(decodeCopyField('a\\tb\\\\c\\nd')).toBe('a\tb\\c\nd');
    expect(decodeCopyField('\\101\\x42')).toBe('AB');
  });
  it('rewrites public names into the pack schema, sequences in setval too', () => {
    expect(rewriteDdl("SELECT pg_catalog.setval('public.users_id_seq', 5, true);", { schema: 's', prefix: 'db__' })).toBe(
      'SELECT pg_catalog.setval(\'"s"."db__users_id_seq"\', 5, true);',
    );
  });
});
