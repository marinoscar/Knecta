/**
 * Relationship candidates onto columns the profile proved unique (#1345).
 *
 * The name rules of `naming-heuristics.ts` look for a primary key. A warehouse
 * often declares none, and then nothing points to its tables. Here the target
 * is a column that is unique over its whole table (`provenUniqueColumns`), and
 * a column refers to it when their names say the same: the same words
 * (`account_no` and `AccountNo`), the words with the name of the table in front
 * (`region_code` and `regions.code`), or either of them behind a role
 * (`origin_location_id` and `location_id`).
 *
 * Pure, and only a candidate: the model may leave it out, and
 * `prove_relationships` checks it against the data like any other.
 */
import type { OSIDataset } from '../osi/types';
import type { RelationshipCandidate } from '../types/relationship-candidate';
import type { TableProfile } from '../profile/table-profile';
import { TableKeys, byDataset, datasetTable, type SourceScope } from '../../sources/dataset-source';
import { ABBREVIATIONS, areTypesCompatible, getFieldDataType } from './naming-heuristics';
import { isKeyLikeName, nameWords } from './name-words';

/** Most candidates of this kind from one table: the best names first. */
export const MAX_PROVEN_UNIQUE_CANDIDATES_PER_TABLE = 20;

/** Words that say "key" and not of what: alone they name nothing. */
const BARE_KEY_WORDS = new Set(['id', 'key', 'code', 'uuid', 'guid', 'sk', 'pk', 'fk', 'seq', 'sequence', 'ref', 'no']);
/** Spellings of one word. */
const SAME_WORD: Record<string, string> = { number: 'no', num: 'no', nr: 'no', nbr: 'no', identifier: 'id', ids: 'id' };
/** What is put behind the name of a table to keep an older copy of it. Not `history`: that is often a table of its own. */
const COPY_SUFFIX = /[_\-\s.]?(?:old|bak|bkp|backup|archive|archived|arch|copy|prev|previous|orig|original|tmp|temp|\d{4}(?:[_-]?\d{2}){0,2})$/i;
/** Share of the columns a copy has in common with its original. */
const COPY_COLUMN_SHARE = 0.8;

const singular = (word: string): string => {
  if (/ies$/.test(word) && word.length > 4) return `${word.slice(0, -3)}y`;
  if (/(?:ss|x|z|sh|ch)es$/.test(word)) return word.slice(0, -2);
  return /s$/.test(word) && !/(?:ss|us|is)$/.test(word) && word.length > 3 ? word.slice(0, -1) : word;
};
const canonical = (word: string): string => SAME_WORD[word] ?? ABBREVIATIONS[word]?.[0] ?? singular(word);
const wordsOf = (name: string): string[] => nameWords(name).map(canonical);

const endsWith = (words: readonly string[], end: readonly string[]): boolean =>
  end.length > 0 && words.length >= end.length && end.every((w, i) => words[words.length - end.length + i] === w);
const equal = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && endsWith(a, b);

/** The words of a key column without the one that says "key": what it identifies. */
const subjectOf = (words: readonly string[]): string[] => (BARE_KEY_WORDS.has(words[words.length - 1]) ? words.slice(0, -1) : [...words]);

/**
 * How well a column names a key of another table, from 0 to 1; 0 when it does
 * not. What the table is called decides between two tables with the same key.
 */
export function provenKeyNameScore(fromColumn: string, toTable: string, toColumn: string): number {
  const from = wordsOf(fromColumn);
  const target = wordsOf(toColumn);
  const table = wordsOf(toTable);
  const specific = isKeyLikeName(toColumn) && !(target.length === 1 && BARE_KEY_WORDS.has(target[0]));
  const qualified = isKeyLikeName(toColumn) ? [...table, ...target] : [];

  let score = 0;
  if ((specific && equal(from, target)) || equal(from, qualified)) score = 0.7;
  else if ((specific && target.length > 1 && endsWith(from, target)) || endsWith(from, qualified)) score = 0.5;
  if (score === 0) return 0;

  const subject = subjectOf(from);
  if (endsWith(subject, table)) return score + 0.2;
  return subject.some((w) => table.includes(w)) ? score + 0.1 : score;
}

interface TableInfo {
  scope: string;
  schema: string;
  table: string;
  source: SourceScope | undefined;
  fields: { name: string; dataType: string }[];
  /** Columns proven unique, as the profile names them. */
  proven: Set<string>;
  hasDeclaredKey: boolean;
  isCopy: boolean;
}

/** Whether a table is an older copy of another one: its name with a suffix, and mostly the same columns. */
function isCopyOf(copy: Pick<TableInfo, 'table' | 'fields'>, original: Pick<TableInfo, 'table' | 'fields'>): boolean {
  if (copy === original || copy.table.replace(COPY_SUFFIX, '').toLowerCase() !== original.table.toLowerCase()) return false;
  if (copy.table.toLowerCase() === original.table.toLowerCase() || copy.fields.length === 0) return false;
  const columns = new Set(original.fields.map((f) => f.name.toLowerCase()));
  return copy.fields.filter((f) => columns.has(f.name.toLowerCase())).length / copy.fields.length >= COPY_COLUMN_SHARE;
}

/**
 * Candidates from the columns of each dataset onto proven unique columns of
 * the tables that declare no key, within one source. An older copy of a table
 * (`orders_old`, `orders_2024`) takes no part: its keys are those of the
 * original. Of several targets for one column only the best named are kept.
 */
export function provenUniqueCandidates(datasets: OSIDataset[], profiles: readonly TableProfile[]): RelationshipCandidate[] {
  const keys = new TableKeys(datasets);
  const profileOf = byDataset(datasets, profiles, keys);
  const tables: TableInfo[] = [];
  for (const dataset of datasets) {
    const ref = datasetTable(dataset);
    const scope = ref && keys.scopeOf(ref);
    const profile = profileOf(dataset);
    if (!ref || scope === null || !profile) continue;
    tables.push({
      scope: scope ?? '',
      schema: ref.schema,
      table: ref.table,
      source: keys.labelOf(dataset),
      fields: (dataset.fields ?? []).flatMap((f) => {
        const dataType = getFieldDataType(f);
        return dataType ? [{ name: f.name, dataType }] : [];
      }),
      proven: new Set(profile.provenUniqueColumns ?? []),
      hasDeclaredKey: profile.columns.some((c) => c.isPrimaryKey) || profile.declaredUniqueKeys.length > 0,
      isCopy: false,
    });
  }
  for (const t of tables) t.isCopy = tables.some((other) => other.scope === t.scope && other.schema === t.schema && isCopyOf(t, other));

  const out: RelationshipCandidate[] = [];
  for (const from of tables.filter((t) => !t.isCopy)) {
    const ofTable: RelationshipCandidate[] = [];
    for (const field of from.fields) {
      const ownKey = from.proven.has(field.name);
      const matches = tables
        .filter((to) => to !== from && to.scope === from.scope && !to.isCopy && !to.hasDeclaredKey)
        .flatMap((to) =>
          to.fields
            .filter((f) => to.proven.has(f.name) && areTypesCompatible(field.dataType, f.dataType))
            .map((f) => ({ to, column: f.name, score: provenKeyNameScore(field.name, to.table, f.name) })),
        )
        // The key of its own table refers to another one only when it is named after that one
        .filter((m) => m.score > 0 && (!ownKey || namesTable(field.name, m.to.table, from.table)));
      const best = Math.max(0, ...matches.map((m) => m.score));
      for (const { to, column, score } of matches.filter((m) => m.score === best)) {
        ofTable.push({
          ...(from.source ? { fromSource: from.source } : {}),
          ...(to.source ? { toSource: to.source } : {}),
          fromSchema: from.schema,
          fromTable: from.table,
          fromColumns: [field.name],
          toSchema: to.schema,
          toTable: to.table,
          toColumns: [column],
          source: 'proven_unique_column',
          confidence: 'medium',
          namingScore: score,
        });
      }
    }
    out.push(...ofTable.sort((a, b) => b.namingScore! - a.namingScore!).slice(0, MAX_PROVEN_UNIQUE_CANDIDATES_PER_TABLE));
  }
  return out;
}

/** The column is named after the target table and not after its own (`customer_id` in `customer_profiles`, not in `customers`). */
function namesTable(column: string, target: string, own: string): boolean {
  const subject = subjectOf(wordsOf(column));
  return endsWith(subject, wordsOf(target)) && !endsWith(subject, wordsOf(own));
}
