/**
 * What the Adventure Works sample is, beside its data (#1007): its facts, the
 * semantic model and the verified questions. The two files are the published
 * ones of `examples/adventure-works/` (`__tests__/same-as-example.spec.ts`).
 */
import { readFileSync } from 'fs';
import * as yaml from 'js-yaml';
import { join } from 'path';
import { z } from 'zod';
import { DATABASE, DOWNLOAD_BYTES, SCHEMA, SOURCE_URL, TABLES } from './tables';

export const SAMPLE_KEY = 'adventure-works';
/** Of the connection, the semantic model and the ontology. */
export const SAMPLE_NAME = 'Adventure Works (sample)';
export const SAMPLE_DATABASE = 'knecta_sample_adventureworks';
/** The key the quota query of the model gives its source. */
export const SOURCE_KEY = 'adventure-works';

export const SAMPLE = {
  key: SAMPLE_KEY,
  title: 'Adventure Works',
  description: 'A fictitious bicycle maker: its products, orders, sales people, territories and currency rates.',
  tables: TABLES.length,
  datasets: 14,
  questions: 40,
  downloadBytes: DOWNLOAD_BYTES,
  downloadHost: new URL(SOURCE_URL).host,
  sourceUrl: 'https://github.com/microsoft/sql-server-samples',
  licence: 'MIT',
};

const read = (name: string) => readFileSync(join(__dirname, name), 'utf8');

/**
 * The published model with the sample's database in place of the one it names,
 * in the table sources and in the query of the quota dataset. An import moves
 * the tables of a file but never rewrites a query, so for this file, which
 * Knecta ships, it is done here.
 */
export function modelDocument(): string {
  return read('semantic-model.yaml').replaceAll(`${DATABASE}.${SCHEMA}.`, `${SAMPLE_DATABASE}.${SCHEMA}.`);
}

const questionsSchema = z.object({
  queries: z.array(z.object({ id: z.string(), question: z.string().min(3), sql: z.string().min(1), notes: z.string().optional() }).strict()),
});
export type SampleQuestion = z.infer<typeof questionsSchema>['queries'][number];

let loaded: SampleQuestion[] | undefined;
/** The verified questions, read once. */
export function sampleQuestions(): readonly SampleQuestion[] {
  loaded ??= questionsSchema.parse(yaml.load(read('verified-queries.yaml'))).queries.map((q) => ({ ...q, sql: q.sql.trimEnd() }));
  return loaded;
}

const normal = (question: string) => question.trim().toLowerCase();

/** The questions of the sample that are not among these. */
export function missingQuestions(present: readonly { question: string }[]): SampleQuestion[] {
  const known = new Set(present.map(({ question }) => normal(question)));
  return sampleQuestions().filter(({ question }) => !known.has(normal(question)));
}
