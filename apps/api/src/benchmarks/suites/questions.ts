/**
 * Benchmark questions: the question shape, its Zod schema and helpers.
 *
 * Shared by the built-in suite packs (`../packs/`), the `SuiteRegistry` and
 * the command-line runner (`test/benchmark/run.ts`). Moved from
 * `test/benchmark/lib/questions.ts` (BM.3, #240) so the product carries it.
 */
import * as fs from 'fs';
import * as yaml from 'js-yaml';
import { z } from 'zod';

export const CATEGORIES = [
  'single_table',
  'join_2',
  'join_3_4',
  /** BM.22 (#259): five tables joined (four hops); the scale pack. */
  'join_5',
  /** BM.22 (#259): a many-to-many walk through a bridge table; the scale pack. */
  'bridge',
  'metric',
  'filter_literal',
  'time',
  'fan_out',
  'ambiguous_join',
  'follow_up',
  'cannot_answer',
  /** DA3.2 (#169): the first query returns no rows; a wrong literal or a genuinely empty slice. */
  'empty_result',
  /** DA3.6: questions about the data itself, answered from the ontology's definitions without SQL. */
  'information',
  /** BM.21 (#258): public packs group their questions by the publisher's difficulty. */
  'difficulty_simple',
  'difficulty_moderate',
  'difficulty_challenging',
] as const;
export type Category = (typeof CATEGORIES)[number];

export type Expectation = 'cannot_answer' | 'clarification' | 'information';

export interface BenchmarkQuestion {
  id: string;
  question: string;
  category: Category;
  referenceSql?: string;
  orderMatters?: boolean;
  followUpOf?: string;
  expect?: Expectation;
  tolerance?: number;
  /**
   * BM.21 (#258): the pack's per-question hint (BIRD evidence, LiveSQLBench
   * knowledge). Given to every arm or to none, by the benchmark's `hints` setting.
   */
  hint?: string;
}

export const questionSchema = z
  .object({
    id: z.string().regex(/^[a-z0-9_]+$/, 'id must use lowercase letters, digits and underscores'),
    question: z.string().min(3),
    category: z.enum(CATEGORIES),
    referenceSql: z.string().min(10).optional(),
    orderMatters: z.boolean().optional(),
    followUpOf: z.string().optional(),
    expect: z.enum(['cannot_answer', 'clarification', 'information']).optional(),
    tolerance: z.number().positive().optional(),
    hint: z.string().min(1).optional(),
  })
  .strict();

export const questionsFileSchema = z.object({ questions: z.array(questionSchema).min(1) }).strict();

/**
 * Validate a parsed question file. Returns the questions or throws an Error
 * listing every problem found.
 */
export function validateQuestions(raw: unknown): BenchmarkQuestion[] {
  const parsed = questionsFileSchema.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
    throw new Error(`Invalid questions file:\n  ${issues.join('\n  ')}`);
  }

  const problems: string[] = [];
  const seen = new Set<string>();
  const questions = parsed.data.questions as BenchmarkQuestion[];

  for (const q of questions) {
    if (seen.has(q.id)) problems.push(`${q.id}: duplicate id`);

    if (q.expect) {
      if (q.referenceSql) problems.push(`${q.id}: a question with expect must not have referenceSql`);
      if (q.orderMatters) problems.push(`${q.id}: orderMatters makes no sense with expect`);
    } else if (!q.referenceSql) {
      problems.push(`${q.id}: referenceSql is required unless expect is set`);
    }

    if (q.category === 'cannot_answer' && q.expect !== 'cannot_answer') {
      problems.push(`${q.id}: category cannot_answer requires expect: cannot_answer`);
    }
    if (q.expect === 'cannot_answer' && q.category !== 'cannot_answer') {
      problems.push(`${q.id}: expect: cannot_answer belongs in category cannot_answer`);
    }
    if (q.category === 'information' && q.expect !== 'information') {
      problems.push(`${q.id}: category information requires expect: information`);
    }
    if (q.expect === 'information' && q.category !== 'information') {
      problems.push(`${q.id}: expect: information belongs in category information`);
    }
    if (q.category === 'follow_up' && !q.followUpOf) {
      problems.push(`${q.id}: category follow_up requires followUpOf`);
    }
    if (q.followUpOf) {
      if (!seen.has(q.followUpOf)) problems.push(`${q.id}: followUpOf ${q.followUpOf} must be an earlier question`);
    }
    seen.add(q.id);
  }

  if (problems.length > 0) throw new Error(`Invalid questions file:\n  ${problems.join('\n  ')}`);
  return questions;
}

export function parseQuestionsYaml(text: string): BenchmarkQuestion[] {
  return validateQuestions(yaml.load(text));
}

export function loadQuestions(file: string): BenchmarkQuestion[] {
  return parseQuestionsYaml(fs.readFileSync(file, 'utf8'));
}

/** Questions to run for a filter, plus any ancestors that follow-ups need. */
export function selectQuestions(
  all: BenchmarkQuestion[],
  filter: { category?: string; ids?: string[]; limit?: number },
): BenchmarkQuestion[] {
  const byId = new Map(all.map((q) => [q.id, q]));
  const wanted = new Set<string>();
  const matches = all.filter(
    (q) =>
      (!filter.category || q.category === filter.category) &&
      (!filter.ids || filter.ids.length === 0 || filter.ids.includes(q.id)),
  );
  const limited = filter.limit ? matches.slice(0, filter.limit) : matches;
  for (const q of limited) {
    let cur: BenchmarkQuestion | undefined = q;
    while (cur) {
      wanted.add(cur.id);
      cur = cur.followUpOf ? byId.get(cur.followUpOf) : undefined;
    }
  }
  return all.filter((q) => wanted.has(q.id));
}

/**
 * Table names a reference query reads, as found after `FROM` and `JOIN`
 * (schema-qualified `knecta_bench.table` only). Good enough to check that a
 * query only touches fixture tables; real parsing is done by running it.
 */
export function referencedTables(sql: string, schema: string): string[] {
  const names = new Set<string>();
  const re = new RegExp(`\\b${schema}\\.([a-z_][a-z0-9_]*)`, 'gi');
  let m: RegExpExecArray | null;
  while ((m = re.exec(sql)) !== null) names.add(m[1].toLowerCase());
  return [...names].sort();
}

/** Number of questions per category, every category listed (zero when none). */
export function countByCategory(questions: BenchmarkQuestion[]): Record<Category, number> {
  const counts = Object.fromEntries(CATEGORIES.map((c) => [c, 0])) as Record<Category, number>;
  for (const q of questions) counts[q.category] += 1;
  return counts;
}
