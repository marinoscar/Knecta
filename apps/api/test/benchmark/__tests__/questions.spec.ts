import { CATEGORIES } from '../lib/types';
import { loadQuestions, parseQuestionsYaml, referencedTables, selectQuestions, validateQuestions } from '../../../src/benchmarks/suites/questions';
import { QUESTIONS_PATH } from '../lib/pack';
import { FIXTURE_SCHEMA, TABLE_ORDER } from '../../../src/benchmarks/packs/knecta-fixture/data';

describe('questions.yaml', () => {
  const questions = loadQuestions(QUESTIONS_PATH);

  it('has at least 60 questions', () => {
    expect(questions.length).toBeGreaterThanOrEqual(60);
  });

  // Categories added by epic #166 start smaller (empty_result: 3, DA3.2; information: 4, DA3.6).
  // join_5 and bridge (BM.22) belong to the generated scale pack, and the
  // difficulty_* categories (BM.21) to public packs; the fixture has none.
  const MIN_QUESTIONS: Partial<Record<string, number>> = {
    empty_result: 3,
    information: 4,
    join_5: 0,
    bridge: 0,
    difficulty_simple: 0,
    difficulty_moderate: 0,
    difficulty_challenging: 0,
  };
  it.each(CATEGORIES)('has enough questions in category %s', (category) => {
    expect(questions.filter((q) => q.category === category).length).toBeGreaterThanOrEqual(MIN_QUESTIONS[category] ?? 6);
  });

  it('grades every information question on its route (DA3.6)', () => {
    const info = questions.filter((q) => q.category === 'information');
    expect(info.map((q) => q.id)).toEqual([
      'info_net_revenue_meaning',
      'info_customer_datasets',
      'info_orders_stores_link',
      'info_aov_definition',
    ]);
    for (const q of info) expect({ id: q.id, expect: q.expect, sql: q.referenceSql }).toEqual({ id: q.id, expect: 'information', sql: undefined });
  });

  it('has unique ids', () => {
    expect(new Set(questions.map((q) => q.id)).size).toBe(questions.length);
  });

  it('has at least two clarification expectations and uses both expectation kinds', () => {
    expect(questions.filter((q) => q.expect === 'clarification').length).toBeGreaterThanOrEqual(2);
    expect(questions.filter((q) => q.expect === 'cannot_answer').length).toBeGreaterThanOrEqual(6);
  });

  it('chains every follow-up to an earlier question', () => {
    const followUps = questions.filter((q) => q.category === 'follow_up');
    expect(followUps.length).toBeGreaterThanOrEqual(6);
    const ids = questions.map((q) => q.id);
    for (const q of followUps) {
      expect(ids.indexOf(q.followUpOf!)).toBeGreaterThanOrEqual(0);
      expect(ids.indexOf(q.followUpOf!)).toBeLessThan(ids.indexOf(q.id));
    }
  });

  it('only references fixture tables, schema-qualified, in every reference query', () => {
    const tables = new Set<string>(TABLE_ORDER);
    for (const q of questions.filter((x) => x.referenceSql)) {
      const used = referencedTables(q.referenceSql!, FIXTURE_SCHEMA);
      expect(used.length).toBeGreaterThan(0);
      for (const t of used) expect({ id: q.id, table: t, known: tables.has(t) }).toEqual({ id: q.id, table: t, known: true });
      // no unqualified FROM/JOIN targets
      const bare = [...q.referenceSql!.matchAll(/\b(?:FROM|JOIN)\s+([a-z_][a-z0-9_.]*)/gi)]
        .map((m) => m[1])
        .filter((name) => !name.startsWith(`${FIXTURE_SCHEMA}.`));
      const ctes = [...q.referenceSql!.matchAll(/\b([a-z_][a-z0-9_]*)\s+AS\s*\(/gi)].map((m) => m[1]);
      for (const name of bare) expect({ id: q.id, name, isCte: ctes.includes(name) }).toEqual({ id: q.id, name, isCte: true });
    }
  });

  it('uses only read-only reference SQL', () => {
    for (const q of questions.filter((x) => x.referenceSql)) {
      expect(q.referenceSql).not.toMatch(/\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|TRUNCATE)\b/i);
    }
  });
});

describe('validateQuestions', () => {
  const ok = { id: 'a', question: 'How many?', category: 'single_table', referenceSql: 'SELECT 1 FROM knecta_bench.orders' };

  it('accepts a valid file', () => {
    expect(validateQuestions({ questions: [ok] })).toHaveLength(1);
  });

  it.each([
    ['unknown category', { ...ok, category: 'nope' }],
    ['bad id', { ...ok, id: 'Has Space' }],
    ['unknown field', { ...ok, extra: 1 }],
    ['missing referenceSql', { id: 'a', question: 'How many?', category: 'metric' }],
    ['referenceSql with expect', { ...ok, expect: 'clarification' }],
    ['cannot_answer category without expect', { id: 'a', question: 'Why?', category: 'cannot_answer' }],
    ['expect cannot_answer in another category', { id: 'a', question: 'Why?', category: 'metric', expect: 'cannot_answer' }],
    ['follow_up without followUpOf', { ...ok, category: 'follow_up' }],
    ['information category without expect', { id: 'a', question: 'What is it?', category: 'information' }],
    ['expect information in another category', { id: 'a', question: 'What is it?', category: 'metric', expect: 'information' }],
    ['information with referenceSql', { ...ok, category: 'information', expect: 'information' }],
    ['followUpOf unknown', { ...ok, followUpOf: 'missing' }],
    // DA4.17: research questions
    ['research without concepts', { ...ok, category: 'research', expectFindings: 2 }],
    ['research without expectFindings', { ...ok, category: 'research', concepts: ['Order'] }],
    ['expectFindings outside research', { ...ok, expectFindings: 2 }],
    ['concepts outside research', { ...ok, concepts: ['Order'] }],
    ['partial outside research', { ...ok, expect: 'partial', unansweredConcepts: ['X'] }],
    ['partial without unansweredConcepts', { ...ok, category: 'research', concepts: ['Order'], expectFindings: 1, expect: 'partial' }],
    ['partial without referenceSql', { id: 'a', question: 'Why?', category: 'research', concepts: ['Order'], expectFindings: 1, expect: 'partial', unansweredConcepts: ['X'] }],
    ['unansweredConcepts without partial', { ...ok, category: 'research', concepts: ['Order'], expectFindings: 1, unansweredConcepts: ['X'] }],
  ])('rejects %s', (_label, bad) => {
    expect(() => validateQuestions({ questions: [bad] })).toThrow(/Invalid questions file/);
  });

  it('rejects duplicate ids', () => {
    expect(() => validateQuestions({ questions: [ok, ok] })).toThrow(/duplicate id/);
  });

  it('rejects a follow-up that comes before its parent', () => {
    const child = { ...ok, id: 'child', category: 'follow_up', followUpOf: 'parent' };
    const parent = { ...ok, id: 'parent' };
    expect(() => validateQuestions({ questions: [child, parent] })).toThrow(/earlier question/);
  });

  it('accepts an information question (DA3.6)', () => {
    const q = { id: 'i', question: 'What does net revenue mean?', category: 'information', expect: 'information' };
    expect(validateQuestions({ questions: [q] })[0].expect).toBe('information');
  });

  it('accepts research, partial and unanswerable research questions (DA4.17)', () => {
    const research = { ...ok, id: 'r', category: 'research', concepts: ['Order'], expectFindings: 2 };
    const partial = { ...research, id: 'p', expect: 'partial', expectFindings: 1, unansweredConcepts: ['CustomerSatisfaction'] };
    const none = { id: 'n', question: 'Why?', category: 'research', concepts: ['CustomerSatisfaction'], expect: 'cannot_answer' };
    const parsed = validateQuestions({ questions: [research, partial, none] });
    expect(parsed.map((q) => q.expect ?? 'answer')).toEqual(['answer', 'partial', 'cannot_answer']);
  });

  it('parses YAML text', () => {
    const text = `questions:\n  - id: q1\n    question: What is it?\n    category: cannot_answer\n    expect: cannot_answer\n`;
    expect(parseQuestionsYaml(text)[0].expect).toBe('cannot_answer');
  });
});

describe('selectQuestions', () => {
  const all = loadQuestions(QUESTIONS_PATH);

  it('returns everything without a filter', () => {
    expect(selectQuestions(all, {})).toHaveLength(all.length);
  });

  it('filters by category and pulls in follow-up parents', () => {
    const selected = selectQuestions(all, { category: 'follow_up' });
    const ids = selected.map((q) => q.id);
    for (const q of selected.filter((x) => x.category === 'follow_up')) expect(ids).toContain(q.followUpOf);
    expect(selected.filter((q) => q.category === 'follow_up').length).toBe(all.filter((q) => q.category === 'follow_up').length);
  });

  it('keeps file order and honours ids and limit', () => {
    const selected = selectQuestions(all, { ids: ['st_total_shipping', 'st_customer_count'] });
    expect(selected.map((q) => q.id)).toEqual(['st_customer_count', 'st_total_shipping']);
    expect(selectQuestions(all, { limit: 3 })).toHaveLength(3);
  });
});
