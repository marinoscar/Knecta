/**
 * The vocabulary of evidence (#1346): the selected tables and their columns.
 * A claim names nothing else. It also answers which columns may show a filter
 * value. Pure.
 */
import { compileDenyPatterns } from '../../ontologies/value-index/deny-patterns';
import { familyOf } from './table-families';

export interface EvidenceColumnInput {
  name: string;
  isText: boolean;
  /** From the profile; null when it is not known, and then no value is kept. */
  distinctCount: number | null;
}

export interface EvidenceTableInput {
  sourceKey: string;
  database: string | null;
  schema: string;
  name: string;
  columns: EvidenceColumnInput[];
}

export interface EvidenceVocabularyInput {
  /** The tables of the connection the statements run on; of several for a file that may join them. */
  tables: EvidenceTableInput[];
  /** `dataAgent.valueIndex.denyPatterns`. */
  denyPatterns: string[];
  /** `dataAgent.valueIndex.maxValuesPerField`. */
  maxValuesPerField: number;
  /**
   * False for what other people queried (#1349): no value of a statement is
   * kept, also not one that the literal rule would show. True by default.
   */
  keepsValues?: boolean;
  /** A longer text is always replaced; 64 by default. */
  maxLiteralLength?: number;
}

export interface VocabularyColumn {
  name: string;
  isText: boolean;
  /** Whether a claim may show a value of it: a text column with few values that no deny pattern names. */
  keepsValues: boolean;
}

export interface VocabularyTable {
  sourceKey: string;
  database: string | null;
  schema: string;
  name: string;
  column(name: string): VocabularyColumn | null;
}

/** A table as a statement names it. */
export interface TableName {
  database: string | null;
  schema: string | null;
  name: string;
}

export interface EvidenceVocabulary {
  readonly tables: readonly VocabularyTable[];
  readonly maxLiteralLength: number;
  /** Whether a claim may show any value: then the literal rule decides which. */
  readonly keepsValues: boolean;
  /**
   * The one table a name means, or null. Case does not count, except between
   * two tables that differ only in it. A name without a schema means the table
   * of the default schema, else the only table of that name. A name that is no
   * table of the vocabulary means the table of its family, when the vocabulary
   * lists exactly one.
   */
  resolve(name: TableName, defaults?: { database?: string | null; schema?: string | null }): VocabularyTable | null;
}

export const MAX_LITERAL_LENGTH = 64;

const lower = (s: string) => s.toLowerCase();

/** The only item, or the only one that `exact` also accepts. */
function onlyOne<T>(items: readonly T[], exact: (item: T) => boolean): T | null {
  if (items.length === 1) return items[0];
  const same = items.filter(exact);
  return same.length === 1 ? same[0] : null;
}

function columnLookup(columns: VocabularyColumn[]): (name: string) => VocabularyColumn | null {
  const byName = new Map<string, VocabularyColumn[]>();
  for (const c of columns) byName.set(lower(c.name), [...(byName.get(lower(c.name)) ?? []), c]);
  return (name) => onlyOne(byName.get(lower(name)) ?? [], (c) => c.name === name);
}

export function compileVocabulary(input: EvidenceVocabularyInput): EvidenceVocabulary {
  const keepsValues = input.keepsValues ?? true;
  const deny = compileDenyPatterns(input.denyPatterns);
  // The same column names come back in table after table
  const denied = new Map<string, boolean>();
  const isDenied = (name: string): boolean => {
    let known = denied.get(name);
    if (known === undefined) denied.set(name, (known = deny.name(name)));
    return known;
  };
  const tables = input.tables.map((t): VocabularyTable => ({
    sourceKey: t.sourceKey,
    database: t.database,
    schema: t.schema,
    name: t.name,
    column: columnLookup(
      t.columns.map((c) => ({
        name: c.name,
        isText: c.isText,
        keepsValues: keepsValues && c.isText && c.distinctCount !== null && c.distinctCount <= input.maxValuesPerField && !isDenied(c.name),
      })),
    ),
  }));

  const byName = new Map<string, VocabularyTable[]>();
  const byFamily = new Map<string, VocabularyTable[]>();
  const add = (map: Map<string, VocabularyTable[]>, key: string, t: VocabularyTable): void => {
    map.set(key, [...(map.get(key) ?? []), t]);
  };
  for (const t of tables) {
    add(byName, lower(t.name), t);
    add(byFamily, familyOf(t.name) ?? lower(t.name), t);
  }

  const inPlace = (found: readonly VocabularyTable[], name: TableName, defaults: { database?: string | null; schema?: string | null }): VocabularyTable | null => {
    const pick = (schema: string | null, database: string | null) =>
      found.filter((t) => (!schema || lower(t.schema) === lower(schema)) && (!database || !t.database || lower(t.database) === lower(database)));
    const one = (items: VocabularyTable[]) => onlyOne(items, (t) => t.name === name.name && (!name.schema || t.schema === name.schema));
    if (name.database) return one(pick(name.schema, name.database));
    if (name.schema) return one(defaults.database ? pick(name.schema, defaults.database) : pick(name.schema, null));
    const own = defaults.schema ? pick(defaults.schema, defaults.database ?? null) : [];
    return own.length > 0 ? one(own) : one([...found]);
  };

  return {
    tables,
    maxLiteralLength: input.maxLiteralLength ?? MAX_LITERAL_LENGTH,
    keepsValues,
    resolve: (name, defaults = {}) => {
      const listed = byName.get(lower(name.name)) ?? [];
      const exact = inPlace(listed, name, defaults);
      if (exact || inPlaceExists(listed, name)) return exact;
      const family = byFamily.get(familyOf(name.name) ?? lower(name.name)) ?? [];
      // Two members in one schema: the vocabulary lists them apart, and neither stands for the others
      return family.length > 0 ? inPlace(family, name, defaults) : null;
    },
  };
}

/** Whether the vocabulary has a table of that name where the statement says: then it is ambiguous, not a member of a family. */
const inPlaceExists = (listed: readonly VocabularyTable[], name: TableName): boolean =>
  listed.some((t) => !name.schema || lower(t.schema) === lower(name.schema));
