/**
 * What the model answered about relationships between sources (#645), checked
 * in code and put together with the candidates code found. Pure.
 *
 * Order of the proofs: what a person linked in the generation context, the
 * candidates of code by score, the proposals of the model. What the context
 * says differs is taken out and reported with that reason.
 */
import { z } from 'zod';
import { nullAsDefault } from '../../../../common/schemas/null-as-default';
import { CrossSourceCandidate, RelationshipEnds, SourceDataset, endsKey } from './candidates';

/**
 * A new schema per list, never one shared object: the OpenAI client moves a
 * repeated schema into definitions, where a field that may be missing becomes
 * `not: {}` and a reference to itself.
 */
const pairSchema = () =>
  z.object({
    from: z.string(),
    from_columns: nullAsDefault(z.array(z.string()), (): string[] => []),
    to: z.string(),
    to_columns: nullAsDefault(z.array(z.string()), (): string[] => []),
  });

type Pair = z.infer<ReturnType<typeof pairSchema>>;

export const CrossSourceSelectionSchema = z.object({
  context_links: nullAsDefault(z.array(pairSchema()), (): Pair[] => []),
  context_exclusions: nullAsDefault(z.array(pairSchema()), (): Pair[] => []),
  proposed_relationships: nullAsDefault(z.array(pairSchema()), (): Pair[] => []),
});

export type CrossSourceSelection = z.infer<typeof CrossSourceSelectionSchema>;

export const EXCLUDED_BY_CONTEXT = 'excluded_by_context';

export interface ExcludedCandidate extends RelationshipEnds {
  reasonCode: typeof EXCLUDED_BY_CONTEXT;
}

export interface SelectedCandidates {
  /** In the order they are proven, at most `max`. */
  candidates: CrossSourceCandidate[];
  excluded: ExcludedCandidate[];
  /** Pairs of the model with a dataset or field that does not exist or cannot be a key, or inside one source. */
  dropped: number;
  /** Candidates over the limit, which nothing checked. */
  overLimit: number;
}

const lc = (s: string) => s.trim().toLowerCase();
const plain = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/** The pair with the names of the document; null when a name does not exist, or both ends are in one source. */
function resolvePair(pair: Pair, datasets: SourceDataset[]): (RelationshipEnds & { sides: [SourceDataset, SourceDataset] }) | null {
  const [from, to] = [pair.from, pair.to].map((name) => datasets.find((d) => lc(d.name) === lc(name)));
  if (!from || !to || from.sourceKey === to.sourceKey) return null;
  const fieldsOf = (d: SourceDataset, names: string[]) => names.map((n) => d.fields.find((f) => lc(f.name) === lc(n))?.name);
  const [fromColumns, toColumns] = [fieldsOf(from, pair.from_columns), fieldsOf(to, pair.to_columns)];
  if (fromColumns.length !== toColumns.length || [...fromColumns, ...toColumns].includes(undefined)) return null;
  return { from: from.name, fromColumns: fromColumns as string[], to: to.name, toColumns: toColumns as string[], sides: [from, to] };
}

/** The same ends, with the side that identifies a row as `to` when only the other one does. */
function oriented({ sides, ...ends }: NonNullable<ReturnType<typeof resolvePair>>): RelationshipEnds {
  const isKey = (d: SourceDataset, columns: string[]) => columns.length === 1 && d.fields.find((f) => f.name === columns[0])?.isKey === true;
  if (!isKey(sides[0], ends.fromColumns) || isKey(sides[1], ends.toColumns)) return ends;
  return { from: ends.to, fromColumns: ends.toColumns, to: ends.from, toColumns: ends.fromColumns };
}

/** The context names each side, by its dataset, its table or one of the fields. */
function isInContext(context: string, sides: readonly SourceDataset[], columns: readonly string[][]): boolean {
  const text = plain(context);
  return sides.every((d, i) => [d.name, d.table, ...columns[i]].map(plain).some((n) => n !== '' && text.includes(n)));
}

/** Every column pair of the exclusion is one of the candidate's. Without columns: any join of the two datasets. */
function excludes(exclusion: RelationshipEnds, c: RelationshipEnds): boolean {
  if (exclusion.fromColumns.length === 0) {
    return [exclusion.from, exclusion.to].sort().join('\n') === [c.from, c.to].sort().join('\n');
  }
  const joined = new Set(c.fromColumns.map((f, i) => endsKey({ ...c, fromColumns: [f], toColumns: [c.toColumns[i]] })));
  return exclusion.fromColumns.every((f, i) => joined.has(endsKey({ ...exclusion, fromColumns: [f], toColumns: [exclusion.toColumns[i]] })));
}

export function selectCandidates(
  answer: CrossSourceSelection | null,
  found: readonly CrossSourceCandidate[],
  input: { datasets: SourceDataset[]; context: string | null; max: number },
): SelectedCandidates {
  const { datasets, context, max } = input;
  let dropped = 0;
  const resolve = (pair: Pair) => {
    const resolved = resolvePair(pair, datasets);
    if (!resolved) dropped += 1;
    return resolved ? [resolved] : [];
  };
  const links = context ? (answer?.context_links ?? []).flatMap(resolve) : [];
  const exclusions = context ? (answer?.context_exclusions ?? []).flatMap(resolve) : [];
  const proposed = (answer?.proposed_relationships ?? []).flatMap(resolve);
  // Statements about two datasets as a whole name no pair to prove
  const usable = (r: RelationshipEnds) => r.fromColumns.length > 0 && datasets.some((d) => d.inRun && (d.name === r.from || d.name === r.to));
  const stated = (r: (typeof links)[number]) => isInContext(context!, r.sides, [r.fromColumns, r.toColumns]);

  const linked = links.filter((r) => usable(r) && stated(r)).map((r): CrossSourceCandidate => ({ ...oriented(r), origin: 'inferred', source: 'context_link', score: 1 }));
  // A link that the context does not name is the model's own idea
  const suggested = [...links.filter((r) => usable(r) && !stated(r)), ...proposed.filter(usable)].map(
    (r): CrossSourceCandidate => ({ ...oriented(r), origin: 'model_suggested', score: 0 }),
  );

  const seen = new Set<string>();
  const excluded: ExcludedCandidate[] = [];
  const kept = [...linked, ...found, ...suggested].filter((c) => {
    const key = endsKey(c);
    if (seen.has(key)) return false;
    seen.add(key);
    if (!exclusions.some((e) => excludes(e, c))) return true;
    excluded.push({ from: c.from, fromColumns: c.fromColumns, to: c.to, toColumns: c.toColumns, reasonCode: EXCLUDED_BY_CONTEXT });
    return false;
  });
  return { candidates: kept.slice(0, max), excluded, dropped, overLimit: Math.max(0, kept.length - max) };
}
