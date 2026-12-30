/**
 * Relationship candidates from the joins in SQL that people wrote (#1348). A
 * warehouse often declares no key, and `shipments.booked_by = employees.badge`
 * cannot be found by a name: a view or a query says it.
 *
 * Pure, and only a candidate, as those of `naming-heuristics.ts`: the model may
 * leave it out, and `prove_relationships` checks it against the data. How often
 * a join was seen orders the candidates and changes no check.
 */
import { datasetsByTable, type ObservedUsage, type TableDataset } from '../../evidence/observed-usage';
import { TableKeys, byDataset, datasetTable } from '../../sources/dataset-source';
import type { RunSource } from '../../sources/run-sources';
import type { OSIDataset } from '../osi/types';
import type { TableProfile } from '../profile/table-profile';
import { declaredUnique } from '../relationships/prove-relationship';
import { candidateEnds, type RelationshipCandidate } from '../types/relationship-candidate';

/** Most candidates of this kind from one table: the most used joins first. */
export const MAX_QUERY_JOIN_CANDIDATES_PER_TABLE = 20;

interface Side {
  at: TableDataset;
  columns: string[];
  fields: string[];
  profile: TableProfile | undefined;
}

const lc = (s: string) => s.toLowerCase();

/** How sure it is that the columns identify a row: declared, proven over the whole table, unique in the sample, not at all. */
function uniqueness({ at, columns, fields, profile }: Side): number {
  const { dataset } = at;
  const isKey = (key: unknown): boolean => Array.isArray(key) && key.length > 0 && key.every((k) => fields.some((f) => lc(f) === lc(String(k))));
  if (declaredUnique(profile, columns, dataset)) return 3;
  // A key among the columns is enough: with more columns a row is still one
  if (columns.some((c) => profile?.provenUniqueColumns?.includes(c)) || (dataset.unique_keys ?? []).some(isKey) || isKey(dataset.primary_key)) return 2;
  return columns.some((c) => profile?.columns.some((p) => p.name === c && p.isUnique)) ? 1 : 0;
}

/**
 * Whether `b` is the side that is referred to. With both sides unique, or
 * neither, the larger table: the smaller one can be a part of it.
 */
function isReferredTo(a: Side, b: Side): boolean {
  const [ua, ub] = [uniqueness(a), uniqueness(b)];
  return ua === ub ? (b.profile?.rowCountEstimate ?? 0) >= (a.profile?.rowCountEstimate ?? 0) : ub > ua;
}

/** The tables and pairs of columns of a join, the same for both directions and any order of the columns. */
const joinText = (a: string, aColumns: readonly string[], b: string, bColumns: readonly string[]): string =>
  JSON.stringify(aColumns.map((c, i) => [JSON.stringify([a, lc(c)]), JSON.stringify([b, lc(bColumns[i])])].sort()).sort());

/**
 * `found` with the use of each join beside it, and a candidate for each join
 * that is not among them. `joins` are those worth a try (`joinsToTry`), the
 * most used first; one between two sources is left to the step for those.
 */
export function withQueryJoins(
  found: readonly RelationshipCandidate[],
  joins: readonly ObservedUsage[],
  { datasets, tableProfiles, sources }: { datasets: OSIDataset[]; tableProfiles: readonly TableProfile[]; sources: readonly RunSource[] },
): RelationshipCandidate[] {
  if (joins.length === 0) return [...found];
  const keys = new TableKeys(datasets);
  const profileOf = byDataset(datasets, tableProfiles, keys);
  const datasetOf = datasetsByTable(datasets, sources);

  const out = found.map((c) => ({ ...c }));
  const byJoin = new Map<string, RelationshipCandidate[]>();
  for (const c of out) {
    const [from, to] = candidateEnds(c).map((end) => keys.of(end));
    const key = joinText(from, c.fromColumns, to, c.toColumns);
    byJoin.set(key, [...(byJoin.get(key) ?? []), c]);
  }

  const perTable = new Map<OSIDataset, number>();
  for (const { subject, statements, fingerprints } of joins) {
    const [a, b] = subject.tables.map((table): Side | null => {
      const at = datasetOf(table);
      const fields = at?.fieldsOf(table.columns);
      return at && fields ? { at, columns: table.columns, fields, profile: profileOf(at.dataset) } : null;
    });
    if (!a || !b || subject.tables[0].sourceKey !== subject.tables[1].sourceKey) continue;
    const usage = { statements, fingerprints };
    const known = byJoin.get(joinText(keys.ofDataset(a.at.dataset), a.fields, keys.ofDataset(b.at.dataset), b.fields));
    if (known) {
      for (const c of known) c.usage = usage;
      continue;
    }
    const [from, to] = isReferredTo(a, b) ? [a, b] : [b, a];
    const own = perTable.get(from.at.dataset) ?? 0;
    if (own >= MAX_QUERY_JOIN_CANDIDATES_PER_TABLE) continue;
    perTable.set(from.at.dataset, own + 1);
    const [fromTable, toTable] = [from, to].map((side) => datasetTable(side.at.dataset, sources)!);
    const [fromSource, toSource] = [from, to].map((side) => keys.labelOf(side.at.dataset));
    out.push({
      ...(fromSource ? { fromSource } : {}),
      ...(toSource ? { toSource } : {}),
      fromSchema: fromTable.schema,
      fromTable: fromTable.table,
      fromColumns: from.fields,
      toSchema: toTable.schema,
      toTable: toTable.table,
      toColumns: to.fields,
      source: 'query_join',
      confidence: 'medium',
      usage,
    });
  }
  return out;
}
