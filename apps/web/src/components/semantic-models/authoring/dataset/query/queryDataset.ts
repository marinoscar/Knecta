/**
 * A dataset whose `source` is a query (#672): how the web tells one, the
 * draft of the dataset step from a passed test, and the tables a query
 * names. Pure.
 *
 * The API decides what a query is and what it reads; the tables read here
 * from the text are for display, when no test answer is at hand.
 */
import type { ColumnInfo } from '../../../../../types';
import type { Fragment } from '../../../../../services/semanticModelAuthoring';
import type { QueryColumn, QueryRead } from '../../../../../services/semanticModelDatasetQueries';
import { sqlTokens } from '../../../../../ui/sql/sqlTokens';
import { knectaValue, setKnectaValue } from '../../../review/datasetDocument';
import { fieldFromColumn, fieldsOf, nameOf, withKnecta, withPrimaryKey } from '../datasetDraft';

type Obj = Record<string, unknown>;

/** The text starts as a query: after comments, white space and opening brackets comes SELECT or WITH. */
export function startsAsQuery(text: string): boolean {
  const first = sqlTokens(text).find((t) => t.kind !== 'space' && t.kind !== 'comment' && t.text !== '(');
  return first !== undefined && /^(select|with)$/i.test(first.text);
}

export function isQueryDataset(dataset: unknown): boolean {
  if (typeof dataset !== 'object' || dataset === null) return false;
  const source = (dataset as Obj).source;
  if (typeof source !== 'string') return false;
  return knectaValue(dataset, 'source_kind') === 'query' || startsAsQuery(source);
}

/** `database.schema.table` of a table a test or a draft says the query reads. */
export const readName = (r: QueryRead): string => [r.database, r.schema, r.table].filter(Boolean).join('.');

/**
 * The same for a query over several connections (#676), as such a query
 * writes its tables: the source first. The database is left out where the
 * source has one of its own (`fixed`), since the source then says it.
 */
export function readNameOf(r: QueryRead, several: boolean, fixed: (sourceKey: string) => boolean = () => true): string {
  if (!several || !r.sourceKey) return readName(r);
  return [r.sourceKey.replace(/-/g, '_'), fixed(r.sourceKey) ? null : r.database, r.schema, r.table].filter(Boolean).join('.');
}

/** The table names after FROM and JOIN, as written, without the names the query gives its own parts (WITH). */
export function tablesNamedIn(sql: string): string[] {
  const tokens = sqlTokens(sql).filter((t) => t.kind !== 'space' && t.kind !== 'comment');
  const own = new Set<string>();
  tokens.forEach((t, i) => {
    // `WITH x AS (` and `, x AS (`
    if (t.kind === 'word' && /^as$/i.test(tokens[i + 1]?.text ?? '') && tokens[i + 2]?.text === '(' && /^(with|recursive|,)$/i.test(tokens[i - 1]?.text ?? '')) own.add(t.text.toLowerCase());
  });
  const out: string[] = [];
  tokens.forEach((t, i) => {
    if (t.kind !== 'keyword' || !/^(from|join)$/i.test(t.text)) return;
    let name = '';
    let at = i + 1;
    while (tokens[at]?.kind === 'word') {
      name += tokens[at].text;
      if (tokens[at + 1]?.text !== '.' || tokens[at + 2]?.kind !== 'word') break;
      name += '.';
      at += 2;
    }
    // A name followed by a bracket is a function that returns rows
    if (!name || tokens[at + 1]?.text === '(' || own.has(name.toLowerCase())) return;
    if (!out.some((n) => n.toLowerCase() === name.toLowerCase())) out.push(name);
  });
  return out;
}

/** The last part of `database.schema.table`. */
export const shortTable = (name: string): string => name.split('.').pop() ?? name;

/** "customers and customer_details", "a, b and c". */
export function listOf(names: string[]): string {
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** What the dataset step knows from the test of the query. */
export interface QueryOrigin {
  /** `database.schema.table` of every table the query reads. */
  reads: string[];
  /** Per result column, the table it comes from, when the engine says. */
  from: Record<string, string>;
}

export function originOf(columns: QueryColumn[], reads: QueryRead[], several = false): QueryOrigin {
  const from: Record<string, string> = {};
  for (const c of columns) if (c.fromTable) from[c.name] = c.fromTable;
  return { reads: reads.map((r) => readNameOf(r, several)), from };
}

function fieldOfColumn(column: QueryColumn, taken: string[]): Fragment {
  const known = column.dataType && column.dataType !== 'unknown';
  const field = fieldFromColumn({ name: column.name, dataType: known ? column.dataType : '' } as ColumnInfo, taken);
  return known ? field : withKnecta(field, 'data_type', '');
}

/**
 * The dataset of the dataset step: one field per result column (its name, its
 * data type, the column as its expression) and the query as the source. What
 * a person already wrote for an earlier version of the query (`carry`) stays:
 * the name and texts of the dataset, the fields whose column is still there,
 * and the key when all its fields are.
 *
 * `sourceKeys` holds the connections the query reads in a model with several
 * (one, or with #676 two or more): the dataset then says so the way the API
 * stores it (`source_kind`, `source_keys`), which is how its check knows where
 * to run.
 */
export function datasetFromQuery(sql: string, columns: QueryColumn[], carry: Fragment | null = null, sourceKeys?: string | string[]): Fragment {
  const keys = (Array.isArray(sourceKeys) ? sourceKeys : sourceKeys ? [sourceKeys] : []).filter(Boolean);
  const before = new Map((carry ? fieldsOf(carry) : []).map((f) => [nameOf(f).toLowerCase(), f]));
  const fields: Fragment[] = [];
  for (const column of columns) {
    const kept = before.get(column.name.toLowerCase());
    const made = fieldOfColumn(column, fields.map(nameOf));
    const type = knectaValue(made, 'data_type');
    fields.push(kept ? withKnecta(kept, 'data_type', typeof type === 'string' ? type : '') : made);
  }
  const { fields: _fields, source: _source, primary_key: _key, unique_keys: _unique, ...texts } = (carry ?? {}) as Obj;
  const names = new Set(fields.map(nameOf));
  const key = carry && Array.isArray(carry.primary_key) ? carry.primary_key.filter((k): k is string => typeof k === 'string') : [];
  const dataset: Fragment = { name: '', ...texts, source: sql, primary_key: [], fields };
  // The list of what was carried is not written to
  if (Array.isArray(dataset.custom_extensions)) dataset.custom_extensions = [...dataset.custom_extensions];
  if (keys.length > 0) {
    setKnectaValue(dataset, 'source_kind', 'query');
    setKnectaValue(dataset, 'source_keys', keys);
  } else if (knectaValue(dataset, 'source_keys') !== undefined) {
    // #1324: the query read a source of the model before, and now a connection that has no key yet
    setKnectaValue(dataset, 'source_kind', undefined);
    setKnectaValue(dataset, 'source_keys', undefined);
  }
  return withPrimaryKey(dataset, key.length > 0 && key.every((k) => names.has(k)) ? key : []);
}

/** A changed query in a stored dataset: the new text, a field per column it gained, and the fields whose column it lost. */
export function withQuery(dataset: Fragment, sql: string, columns: QueryColumn[]): { fragment: Fragment; added: string[]; lost: string[] } {
  const fields = fieldsOf(dataset);
  const has = new Set(fields.map((f) => nameOf(f).toLowerCase()));
  const result = new Set(columns.map((c) => c.name.toLowerCase()));
  const added: Fragment[] = [];
  for (const c of columns) if (!has.has(c.name.toLowerCase())) added.push(fieldOfColumn(c, [...fields, ...added].map(nameOf)));
  const next: Obj = { ...(JSON.parse(JSON.stringify(dataset)) as Obj), source: sql };
  next.fields = [...(Array.isArray(next.fields) ? next.fields : []), ...added];
  return { fragment: next, added: added.map(nameOf), lost: fields.map(nameOf).filter((n) => n && !result.has(n.toLowerCase())) };
}

/**
 * Why the stored check of a query dataset has no result any more: the API
 * resets it to `not_checked` when the query or the primary key changes, and
 * says which in the evidence. Null for any other state.
 */
export function uncheckedSince(element: { checkStatus: string; evidence?: unknown } | null | undefined): string | null {
  if (!element || element.checkStatus !== 'not_checked') return null;
  const ev = typeof element.evidence === 'object' && element.evidence !== null ? (element.evidence as Record<string, unknown>) : {};
  if (ev.queryEdited === true) return 'Not checked since the query changed.';
  if (ev.primaryKeyEdited === true) return 'Not checked since the primary key changed.';
  return null;
}
