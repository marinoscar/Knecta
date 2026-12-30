/**
 * The size of the generation context of a run (#646, design record section
 * 8.7a): counts for a screen that does not need the text.
 */
import { Prisma } from '@prisma/client';
import type { ContextPartContent } from './context-parts';

export type RunPartCounts = {
  parts: number;
  /** Those that are files. */
  files: number;
};

/**
 * `parts` and `files` are null when the run read a text but did not record how
 * it was put together: a regeneration, and a run from before #642.
 */
export interface RunContextSummary {
  parts: number | null;
  files: number | null;
  /** The length of the text the AI read, as `characters` of the context measure. */
  characters: number;
}

export function countParts(parts: readonly ContextPartContent[]): RunPartCounts {
  return { parts: parts.length, files: parts.filter((p) => p.kind !== 'text').length };
}

/** `text`: the joined context of the run. A run without one read nothing, whatever was recorded. */
export function runContextSummary(text: string | null, counts: RunPartCounts | null): RunContextSummary {
  if (!text) return { parts: 0, files: 0, characters: 0 };
  return { parts: counts?.parts ?? null, files: counts?.files ?? null, characters: text.length };
}

/**
 * The counts of the runs from before #1340 that recorded their parts, by run id; a later one has them in its plan. Counted in the
 * database: the parts can be megabytes, and a list never reads them.
 */
export async function countRunParts(
  db: Pick<Prisma.TransactionClient, '$queryRaw'>,
  runs: readonly { id: string; instructions: string | null }[],
): Promise<Map<string, RunPartCounts>> {
  const ids = runs.filter((r) => r.instructions).map((r) => r.id);
  if (ids.length === 0) return new Map();
  const rows = await db.$queryRaw<({ id: string } & RunPartCounts)[]>(Prisma.sql`
    SELECT id,
           jsonb_array_length(context_parts) AS parts,
           jsonb_array_length(jsonb_path_query_array(context_parts, '$[*] ? (@.kind != "text")')) AS files
    FROM semantic_model_runs
    WHERE id = ANY(${ids}::uuid[]) AND jsonb_typeof(context_parts) = 'array'`);
  return new Map(rows.map(({ id, parts, files }) => [id, { parts, files }]));
}
