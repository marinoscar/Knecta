/**
 * Verified queries for the benchmark ontology (DA2.15).
 *
 * `--verified-queries [file]` loads the file's pairs into the benchmark
 * ontology before the run; without the flag every verified query of the
 * benchmark ontology is removed, so the two runs compare the agent with and
 * without verified examples. Writes call `VerifiedQueriesController`'s
 * methods directly as the benchmark user (a measurement harness, so the HTTP
 * guards are not in the path), which runs the same validation, embedding and
 * audit as a signed-in person's request: no other code path creates a
 * verified query.
 *
 * Moved from `test/benchmark/lib/verified-queries.ts` (BM.3, #240); the file
 * itself lives in each suite pack (`verified-queries.yaml`).
 */
import * as fs from 'fs';
import * as yaml from 'js-yaml';
import { z } from 'zod';

const entrySchema = z
  .object({
    question: z.string().min(3),
    sql: z.string().min(10),
    notes: z.string().optional(),
  })
  .strict();
export const verifiedQueriesFileSchema = z.object({ verifiedQueries: z.array(entrySchema).min(1) }).strict();

export type BenchmarkVerifiedQuery = z.infer<typeof entrySchema>;

export function parseVerifiedQueriesYaml(text: string, source = 'verified-queries.yaml'): BenchmarkVerifiedQuery[] {
  const parsed = verifiedQueriesFileSchema.safeParse(yaml.load(text));
  if (!parsed.success) {
    throw new Error(`${source}: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
  }
  return parsed.data.verifiedQueries.map((q) => ({ ...q, sql: q.sql.trim() }));
}

export function loadVerifiedQueries(file: string): BenchmarkVerifiedQuery[] {
  return parseVerifiedQueriesYaml(fs.readFileSync(file, 'utf8'), file);
}

/** Lower-case words only, to compare questions regardless of punctuation and case. */
export function normalizeQuestion(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** The part of VerifiedQueriesController the benchmark uses. */
export interface VerifiedQueriesWriter {
  list(ontologyId: string, query: { status?: 'active' | 'disabled' }): Promise<{ items: Array<{ id: string }> }>;
  create(ontologyId: string, dto: { question: string; sql: string; notes?: string | null }, userId: string): Promise<{ id: string }>;
  delete(ontologyId: string, queryId: string, userId: string): Promise<void>;
}

/**
 * Make the benchmark ontology hold exactly `entries` as active verified
 * queries (none for an empty list). Returns how many were loaded.
 */
export async function syncVerifiedQueries(
  writer: VerifiedQueriesWriter,
  ontologyId: string,
  userId: string,
  entries: BenchmarkVerifiedQuery[],
  log: (msg: string) => void,
): Promise<number> {
  const existing = await writer.list(ontologyId, {});
  for (const item of existing.items) await writer.delete(ontologyId, item.id, userId);
  for (const e of entries) {
    await writer.create(ontologyId, { question: e.question, sql: e.sql, notes: e.notes ?? null }, userId);
  }
  log(
    entries.length > 0
      ? `loaded ${entries.length} verified queries (removed ${existing.items.length})`
      : `no verified queries (removed ${existing.items.length})`,
  );
  return entries.length;
}
