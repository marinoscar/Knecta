/**
 * Which elements the SQL that was read shows nowhere (#1350). "Not used" is
 * said only when it is known: the run that wrote the row read statements on
 * the source of the element, and the claims it looks for could have named it.
 */
import type { SemanticModelElement } from '@prisma/client';
import type { PrismaService } from '../../prisma/prisma.service';
import { sourcesReadByRuns } from '../evidence/run-reads';
import { isQueryDataset, sourceOfDataset } from '../sources/dataset-source';
import { MODEL_SOURCES_INCLUDE, toModelSources, type ModelSource } from '../sources/source-rows';
import { definitionOf } from './element-document';
import { MAX_PROVENANCE_ENTRIES } from './provenance';
import { usesOf } from './review-score';

type Row = Pick<SemanticModelElement, 'id' | 'kind' | 'key' | 'runId' | 'editedByUser' | 'evidence' | 'provenance'>;
type Obj = Record<string, any>;

const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const evidenceOf = (row: Row): Obj => (isObj(row.evidence) ? row.evidence : {}) as Obj;

/**
 * Whether the provenance of the row is of the element as it is, and whole. Of
 * a field only filters and groupings are claimed, so nothing is said of one.
 */
function canTell(row: Row): boolean {
  if (row.kind === 'field' || !row.runId || row.editedByUser || usesOf(row) !== null) return false;
  if (evidenceOf(row).regeneration) return false;
  return !Array.isArray(row.provenance) || row.provenance.length < MAX_PROVENANCE_ENTRIES;
}

/** PostgreSQL prints a CASE in a view with casts, so a view with the same formula matches no metric (#1348). */
const canMatch = (row: Row, fragment: Obj | null): boolean =>
  row.kind !== 'metric' || !/\bcase\b/i.test(String(fragment?.expression?.dialects?.[0]?.expression ?? ''));

/** The datasets an element is about; empty when that is not known. */
function datasetNamesOf(row: Row, fragment: Obj | null): unknown[] {
  if (row.kind === 'dataset') return [row.key];
  if (row.kind === 'relationship') return [fragment?.from, fragment?.to];
  const { datasetsUsed } = evidenceOf(row);
  return Array.isArray(datasetsUsed) ? datasetsUsed : [];
}

/** The one source whose statements could show the element; null for a query dataset, or datasets of two sources. */
function sourceKeyOf(names: unknown[], datasets: ReadonlyMap<unknown, Obj>, sources: readonly ModelSource[]): string | null {
  const keys = names.map((name) => {
    const dataset = datasets.get(name);
    return dataset && !isQueryDataset(dataset, sources) ? (sourceOfDataset(dataset, sources)?.key ?? null) : null;
  });
  return keys.length > 0 && keys.every((k) => k === keys[0]) ? keys[0] : null;
}

/** The ids of the rows that are known not to be used. Reads the database only when a row can be one. */
export async function unusedElements(
  prisma: PrismaService,
  semanticModelId: string,
  document: unknown,
  rows: readonly Row[],
  fragmentOf: (row: Row) => Obj | null,
): Promise<Set<string>> {
  const candidates = rows.filter(canTell);
  if (candidates.length === 0) return new Set();
  const [reads, model] = await Promise.all([
    sourcesReadByRuns(prisma, semanticModelId, [...new Set(candidates.map((r) => r.runId as string))]),
    prisma.semanticModel.findUnique({ where: { id: semanticModelId }, select: { sources: MODEL_SOURCES_INCLUDE } }),
  ]);
  if (reads.length === 0) return new Set();
  const sources = toModelSources(model?.sources);
  const datasets = new Map<unknown, Obj>((definitionOf(document)?.datasets ?? []).filter(isObj).map((d: Obj) => [d.name, d]));
  // A SQL file does not say which of several connections it is about
  const only = sources.length === 1 ? sources[0].key : null;
  const readKeys = new Set(reads.map((r) => `${r.runId}:${r.sourceKey ?? only}`));
  return new Set(
    candidates
      .filter((row) => {
        const fragment = fragmentOf(row);
        const key = canMatch(row, fragment) ? sourceKeyOf(datasetNamesOf(row, fragment), datasets, sources) : null;
        return key !== null && readKeys.has(`${row.runId}:${key}`);
      })
      .map((row) => row.id),
  );
}
