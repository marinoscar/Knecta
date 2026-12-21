/**
 * Labelled value phrases of a suite pack (BM.3, #240): a phrase as a person
 * types it in a question, and the stored field value the value index should
 * return for it (`ValueIndexService.matchQuestion`). Used by the value-index
 * component check (docs/specs/BENCHMARKS.md §7).
 */
import * as fs from 'fs';
import * as yaml from 'js-yaml';
import { z } from 'zod';

const entrySchema = z
  .object({
    id: z.string().regex(/^[a-z0-9_]+$/, 'id must use lowercase letters, digits and underscores'),
    question: z.string().min(3),
    /** The words of `question` that name the value. */
    phrase: z.string().min(2),
    /** Dataset (semantic model name) and field holding the value. */
    dataset: z.string().min(1),
    field: z.string().min(1),
    /** The stored value, exactly as in the warehouse. */
    value: z.string().min(1),
  })
  .strict();
export const valuePhrasesFileSchema = z.object({ valuePhrases: z.array(entrySchema).min(1) }).strict();

export type BenchmarkValuePhrase = z.infer<typeof entrySchema>;

export function parseValuePhrasesYaml(text: string, source = 'value-phrases.yaml'): BenchmarkValuePhrase[] {
  const parsed = valuePhrasesFileSchema.safeParse(yaml.load(text));
  if (!parsed.success) {
    throw new Error(`${source}: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
  }
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const p of parsed.data.valuePhrases) {
    if (seen.has(p.id)) problems.push(`${p.id}: duplicate id`);
    seen.add(p.id);
    if (!p.question.toLowerCase().includes(p.phrase.toLowerCase())) {
      problems.push(`${p.id}: phrase "${p.phrase}" does not appear in the question`);
    }
  }
  if (problems.length > 0) throw new Error(`${source}:\n  ${problems.join('\n  ')}`);
  return parsed.data.valuePhrases;
}

export function loadValuePhrases(file: string): BenchmarkValuePhrase[] {
  return parseValuePhrasesYaml(fs.readFileSync(file, 'utf8'), file);
}
