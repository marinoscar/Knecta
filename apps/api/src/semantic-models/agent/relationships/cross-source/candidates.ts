/**
 * Candidates for a relationship between two sources that code finds from the
 * profiles (#645, design record section 12.1): a field and a key of another
 * source whose names, types and value shapes agree. Pure.
 *
 * The lowest and highest value and the sample values of a profile are
 * warehouse values. They decide a score here and go no further.
 */
import { sourceColumnOf, sourceColumnsOf } from '../../../elements/source-columns';
import { byDataset, datasetTable } from '../../../sources/dataset-source';
import { RunSource, connectionOfDataset } from '../../../sources/run-sources';
import type { OSIDataset } from '../../osi/types';
import type { ColumnProfile, TableProfile } from '../../profile/table-profile';
import type { CandidateSource } from '../../types/relationship-candidate';
import { extractFKSuffix, matchTableName, singularize } from '../../utils/naming-heuristics';
import { columnTypeOf, declaredUnique } from '../prove-relationship';
import { ProposedRelationship, RelationshipOrigin, hasNameEvidence, relationshipName, tableOfDataset } from '../relationship-proposals';
import { byUsage, datasetsByTable, type JoinUsage, type ObservedUsage } from '../../../evidence/observed-usage';
import { isNumberKind, keyColumnKind } from './key-columns';
import type { KeyColumnKind } from '../../../../discovery/key-read-sql';

/** The two ends of a relationship, in dataset and field names. */
export interface RelationshipEnds {
  from: string;
  fromColumns: string[];
  to: string;
  toColumns: string[];
}

export interface CrossSourceCandidate extends RelationshipEnds {
  origin: RelationshipOrigin;
  source?: CandidateSource;
  score: number;
  /** #1348: how often SQL that people wrote joins it so. */
  usage?: JoinUsage;
}

/** A field that can be one side of such a relationship. */
export interface KeyField {
  name: string;
  /** Its column in the source. */
  column: string;
  dataType: string;
  kind: KeyColumnKind;
  /** It identifies a row, alone. */
  isKey: boolean;
  isDeclaredKey: boolean;
  profile?: ColumnProfile;
}

export interface SourceDataset {
  dataset: OSIDataset;
  name: string;
  sourceKey: string;
  table: string;
  rows: number | null;
  /** False for a dataset of the model that this run only looks at. */
  inRun: boolean;
  fields: KeyField[];
}

const lc = (s: string) => s.trim().toLowerCase();

/** The datasets whose source is known, with the fields that can be keys. */
export function sourceDatasets(datasets: OSIDataset[], profiles: TableProfile[], sources: readonly RunSource[]): SourceDataset[] {
  const profileOf = byDataset(datasets, profiles);
  return datasets.flatMap((dataset): SourceDataset[] => {
    const at = connectionOfDataset(dataset, sources);
    const ref = datasetTable(dataset, sources);
    if (!at || !ref) return [];
    const profile = profileOf(dataset);
    const isUniqueKey = (name: string) =>
      Array.isArray(dataset.unique_keys) && dataset.unique_keys.some((k) => Array.isArray(k) && k.length === 1 && lc(String(k[0])) === lc(name));
    const fields = (dataset.fields ?? []).flatMap((f): KeyField[] => {
      const column = sourceColumnOf(f);
      const dataType = column && (columnTypeOf(profile, undefined, column) ?? columnTypeOf(undefined, dataset, f.name));
      const kind = keyColumnKind(dataType);
      const own = profile?.columns.find((c) => lc(c.name) === lc(column ?? ''));
      if (!column || !dataType || !kind || own?.allEmpty) return [];
      // `primary_key` of the document names fields; the profile names columns
      const isDeclaredKey = profile ? declaredUnique(profile, [column]) : declaredUnique(undefined, [f.name], dataset);
      return [
        { name: f.name, column, dataType, kind, isDeclaredKey, isKey: isDeclaredKey || own?.isUnique === true || isUniqueKey(f.name), profile: own },
      ];
    });
    return [
      { dataset, name: dataset.name, sourceKey: at.sourceKey, table: ref.table, rows: profile?.rowCountEstimate ?? null, inRun: profile !== undefined, fields },
    ];
  });
}

// ─── Names ───────────────────────────────────────────────────────────────────

const plain = (name: string) => name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const KEY_WORDS = new Set(['id', 'code', 'key', 'ref', 'num', 'no', 'number', 'uuid', 'guid']);
/** Names that say nothing about what a column identifies. */
const GENERIC = new Set(['name', 'description', 'title', 'label', 'status', 'type', 'value', 'amount', 'total', 'quantity', 'price', 'order', 'position', 'notes', 'comment']);

/** What a key column identifies, and the word it says so with: `customer_id` of any table and `id` of `customers` are both `customer`, `id`. */
function entityOf(column: string, table: string): { entity: string; word: string } | null {
  if (KEY_WORDS.has(plain(column))) return { entity: singularize(table.toLowerCase()), word: plain(column) };
  const key = extractFKSuffix(column);
  return key && key.prefix ? { entity: singularize(key.prefix.toLowerCase().replace(/[_\s-]+$/, '')), word: key.suffix.replace('_', '') } : null;
}

/** How well the names of two columns say that they hold the same key, 0 to 1. */
export function nameScore(a: { column: string; table: string }, b: { column: string; table: string }): number {
  const [pa, pb] = [plain(a.column), plain(b.column)];
  if (pa === pb && !KEY_WORDS.has(pa)) return GENERIC.has(pa) ? 0 : 1;
  const [ea, eb] = [entityOf(a.column, a.table), entityOf(b.column, b.table)];
  if (!ea || !eb) return 0;
  const same = plain(ea.entity) === plain(eb.entity) || matchTableName(ea.entity, [eb.entity]) !== null || matchTableName(eb.entity, [ea.entity]) !== null;
  if (!same) return 0;
  return ea.word === eb.word ? 0.9 : 0.6;
}

// ─── Value shapes ────────────────────────────────────────────────────────────

/** Digits by which two ranges may differ: a profile sees the first rows of a table only. */
const MAX_MAGNITUDE_GAP = 3;

const magnitude = (n: number) => Math.floor(Math.log10(Math.max(1, Math.abs(n))));
const isDigits = (v: string) => /^\d+$/.test(v.trim());

/** How far the values of two profiles look alike: 0 when they cannot be the same key, 1 when they agree, in between when it is not known. */
export function shapeScore(a: KeyField, b: KeyField): number {
  const unknown = 0.9;
  const [pa, pb] = [a.profile, b.profile];
  if (!pa || !pb) return unknown;
  if (isNumberKind(a.kind) && isNumberKind(b.kind)) {
    const [la, ha, lb, hb] = [pa.min, pa.max, pb.min, pb.max].map((v) => (v === null ? NaN : Number(v)));
    if ([la, ha, lb, hb].some((n) => !Number.isFinite(n))) return unknown;
    if (la <= hb && lb <= ha) return 1;
    return Math.abs(magnitude(ha) - magnitude(hb)) > MAX_MAGNITUDE_GAP ? 0 : 0.7;
  }
  const texts = [a, b].filter((f) => !isNumberKind(f.kind)).map((f) => f.profile!.sampleValues ?? []);
  if (texts.some((v) => v.length === 0)) return unknown;
  if (texts.length === 1) return texts[0].some(isDigits) ? 1 : 0;
  const [ta, tb] = texts;
  if (ta.every(isDigits) !== tb.every(isDigits)) return ta.some(isDigits) || tb.some(isDigits) ? 0.7 : 0;
  const longest = (v: string[]) => Math.max(...v.map((x) => x.trim().length));
  return Math.abs(longest(ta) - longest(tb)) > Math.max(longest(ta), longest(tb)) / 2 ? 0.7 : 1;
}

// ─── Candidates ──────────────────────────────────────────────────────────────

/**
 * Which end is the key (`to`). With a key on both sides: a declared one, then
 * the larger table, since the smaller one can be a part of it.
 */
export function isTargetSide(a: { dataset: SourceDataset; keys: KeyField[] }, b: typeof a): boolean {
  const all = (s: typeof a, has: (k: KeyField) => boolean) => s.keys.length > 0 && s.keys.every(has);
  for (const has of [(k: KeyField) => k.isKey, (k: KeyField) => k.isDeclaredKey]) {
    if (all(a, has) !== all(b, has)) return all(b, has);
  }
  return (b.dataset.rows ?? 0) >= (a.dataset.rows ?? 0);
}

/** The candidates of joins in SQL that people wrote between tables of two sources (#1348). */
function queryJoinCandidates(datasets: SourceDataset[], joins: readonly ObservedUsage[], sources: readonly RunSource[]): CrossSourceCandidate[] {
  const datasetOf = datasetsByTable(datasets.map((d) => d.dataset), sources);
  return joins.flatMap(({ subject, statements, fingerprints }): CrossSourceCandidate[] => {
    const [a, b] = subject.tables.map((table) => {
      const at = datasetOf(table)?.dataset;
      const dataset = at && datasets.find((d) => d.dataset === at);
      // A column that cannot be a key has no field here
      const keys = table.columns.map((c) => dataset?.fields.find((f) => f.column === c));
      return dataset && keys.every((k) => k !== undefined) ? { dataset, keys: keys as KeyField[] } : null;
    });
    if (!a || !b || a.dataset.sourceKey === b.dataset.sourceKey || (!a.dataset.inRun && !b.dataset.inRun)) return [];
    const [from, to] = isTargetSide(a, b) ? [a, b] : [b, a];
    return [
      {
        from: from.dataset.name,
        fromColumns: from.keys.map((k) => k.name),
        to: to.dataset.name,
        toColumns: to.keys.map((k) => k.name),
        origin: 'inferred',
        source: 'query_join',
        score: 0,
        usage: { statements, fingerprints },
      },
    ];
  });
}

/** What code finds: by names, types and value shapes, and, with `joins`, in SQL that people wrote. The most used first, then the best names. */
export function codeCandidates(datasets: SourceDataset[], joins: readonly ObservedUsage[] = [], sources: readonly RunSource[] = []): CrossSourceCandidate[] {
  const out: CrossSourceCandidate[] = [];
  datasets.forEach((a, i) => {
    for (const b of datasets.slice(i + 1)) {
      if (a.sourceKey === b.sourceKey || (!a.inRun && !b.inRun)) continue;
      for (const fa of a.fields) {
        for (const fb of b.fields) {
          if (!fa.isKey && !fb.isKey) continue;
          const name = nameScore({ column: fa.column, table: a.table }, { column: fb.column, table: b.table });
          const score = name && name * shapeScore(fa, fb);
          if (score <= 0) continue;
          const forward = isTargetSide({ dataset: a, keys: [fa] }, { dataset: b, keys: [fb] });
          const [from, to] = forward ? [a, b] : [b, a];
          const [fromField, toField] = forward ? [fa, fb] : [fb, fa];
          out.push({
            from: from.name,
            fromColumns: [fromField.name],
            to: to.name,
            toColumns: [toField.name],
            origin: 'inferred',
            source: 'naming_pattern',
            score: Math.round((score + (toField.isDeclaredKey ? 0.05 : 0)) * 1000) / 1000,
          });
        }
      }
    }
  });
  const byEnds = new Map(out.map((c) => [endsKey(c), c]));
  for (const c of queryJoinCandidates(datasets, joins, sources)) {
    const known = byEnds.get(endsKey(c));
    if (known) known.usage = c.usage;
    else out.push(c);
  }
  return out.sort((x, y) => byUsage(x.usage, y.usage) || y.score - x.score || endsText(x).localeCompare(endsText(y)));
}

const endsText = (e: RelationshipEnds) => JSON.stringify([e.from, e.fromColumns, e.to, e.toColumns]);

/** The same for both directions, any column order and letter case. */
export function endsKey(e: RelationshipEnds): string {
  const pairs = e.fromColumns.map((c, i) =>
    [[e.from, c], [e.to, e.toColumns[i]]].map(([d, f]) => JSON.stringify([lc(d), lc(f)])).sort().join('='),
  );
  return pairs.sort().join('&');
}

/** A candidate as a relationship to prove (source columns) and to store (field names). */
export function proposalOf(c: CrossSourceCandidate, id: string, datasets: OSIDataset[], usedNames: Set<string>): ProposedRelationship {
  const [from, to] = [c.from, c.to].map((name) => datasets.find((d) => d.name === name)!);
  const [f, t] = [from, to].map((d) => tableOfDataset(d));
  const [fromColumns, toColumns] = [sourceColumnsOf(from, c.fromColumns), sourceColumnsOf(to, c.toColumns)];
  return {
    id,
    name: relationshipName(c.from, c.to, c.fromColumns, usedNames),
    from: c.from,
    to: c.to,
    fromColumns,
    toColumns,
    fromSchema: f.schema,
    fromTable: f.table,
    toSchema: t.schema,
    toTable: t.table,
    origin: c.origin,
    ...(c.source ? { candidateSource: c.source } : {}),
    // As a recheck will see it
    nameEvidence: hasNameEvidence({ origin: c.origin, fromColumns, toColumns, toTable: t.table }),
  };
}
