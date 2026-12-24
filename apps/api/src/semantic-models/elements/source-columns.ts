/**
 * The source column behind a field name (OD.16, #584). Pure.
 *
 * In a document, the keys of a dataset and the columns of a relationship name
 * *fields* (the structural validator requires it). In SQL the same names are
 * read as warehouse columns. The two are equal in a generated model, and
 * differ once a field is remapped to a renamed column, so whatever turns a
 * document into SQL goes through these functions. A model whose fields are
 * named like their columns comes back unchanged.
 *
 * The columns of a query dataset are those of its query's result (#673). They
 * are read by a run of zero rows and remembered per model version
 * (`QueryColumnsCache`): only a change of the model can change the query.
 */
import { createHash } from 'crypto';
import type { OSIDataset, OSIField } from '../agent/osi/types';

type Obj = Record<string, any>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const lc = (s: string) => s.trim().toLowerCase();

const PLAIN_COLUMN = /^(?:"((?:[^"]|"")+)"|`([^`]+)`|\[([^\]]+)\]|([A-Za-z_][A-Za-z0-9_$]*))$/;

/** The column (unquoted, in its letter case) an expression is, or null when it computes something. */
export function plainColumn(expression: unknown, fieldName: string): string | null {
  const text = typeof expression === 'string' ? expression.trim() : '';
  // The generator writes a name as it is, also one that would need quotes
  if (text === '' || text === fieldName) return fieldName;
  const m = PLAIN_COLUMN.exec(text);
  if (!m) return null;
  return m[1] !== undefined ? m[1].replace(/""/g, '"') : (m[2] ?? m[3] ?? m[4]);
}

/** The source column of a field (its ANSI SQL expression, else the first), or null for a computed one. */
export function sourceColumnOf(field: unknown): string | null {
  if (!isObj(field) || typeof field.name !== 'string') return null;
  const dialects: unknown[] = Array.isArray(field.expression?.dialects) ? field.expression.dialects : [];
  const chosen = dialects.find((d) => isObj(d) && d.dialect === 'ANSI_SQL') ?? dialects[0];
  return plainColumn(isObj(chosen) ? chosen.expression : '', field.name);
}

/** The columns behind field names. A name of no field, or of a computed one, stays as it is. */
export function sourceColumnsOf(dataset: Pick<OSIDataset, 'fields'> | undefined, names: readonly string[]): string[] {
  const fields = Array.isArray(dataset?.fields) ? dataset!.fields.filter((f) => typeof f?.name === 'string') : [];
  return names.map((name) => {
    const field = fields.find((f) => f.name === name) ?? fields.find((f) => lc(f.name) === lc(name));
    const column = field && sourceColumnOf(field);
    return column && lc(column) !== lc(name) ? column : name;
  });
}

/** The dataset as SQL sees it: each plain field and each key under its column's name. The same object when nothing differs. */
export function withSourceColumns(dataset: OSIDataset): OSIDataset {
  const fields = Array.isArray(dataset?.fields) ? dataset.fields : [];
  const renamed = fields.map((f): OSIField => {
    const column = sourceColumnOf(f);
    return column && lc(column) !== lc(f.name) ? { ...f, name: column } : f;
  });
  if (renamed.every((f, i) => f === fields[i])) return dataset;
  return {
    ...dataset,
    fields: renamed,
    ...(Array.isArray(dataset.primary_key) ? { primary_key: sourceColumnsOf(dataset, dataset.primary_key) } : {}),
    ...(Array.isArray(dataset.unique_keys)
      ? { unique_keys: dataset.unique_keys.map((k) => (Array.isArray(k) ? sourceColumnsOf(dataset, k) : k)) }
      : {}),
  };
}

// ─── The columns of a query dataset ──────────────────────────────────────────

/** Most entries the cache keeps, over all models. */
export const QUERY_COLUMNS_CACHE_SIZE = 200;
/** How long an entry is used: the tables under a query can change while the model does not. */
export const QUERY_COLUMNS_CACHE_TTL_MS = 10 * 60_000;

/**
 * The result columns of query datasets, per model version (#673). Bounded and
 * in memory: an entry is the answer of one zero-row run. The key holds the
 * model, its version and a digest of the query and its sources, never the
 * query text. A newer version of a model drops the entries of its older ones;
 * over the size limit the entry read longest ago goes first. Names and types
 * only: no value is ever stored here.
 */
export class QueryColumnsCache<T> {
  private readonly entries = new Map<string, { modelId: string; modelVersion: number; at: number; columns: T }>();

  constructor(
    private readonly maxEntries = QUERY_COLUMNS_CACHE_SIZE,
    private readonly ttlMs = QUERY_COLUMNS_CACHE_TTL_MS,
    private readonly now: () => number = Date.now,
  ) {}

  get size(): number {
    return this.entries.size;
  }

  private keyOf(modelId: string, modelVersion: number, dataset: unknown): string {
    const d = isObj(dataset) ? dataset : {};
    const extension = Array.isArray(d.custom_extensions) ? d.custom_extensions : [];
    const digest = createHash('sha256').update(JSON.stringify([d.source ?? null, extension])).digest('hex');
    return `${modelId}:${modelVersion}:${digest}`;
  }

  get(modelId: string, modelVersion: number, dataset: unknown): T | undefined {
    const key = this.keyOf(modelId, modelVersion, dataset);
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (this.now() - entry.at > this.ttlMs) {
      this.entries.delete(key);
      return undefined;
    }
    // Read last, dropped last
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.columns;
  }

  set(modelId: string, modelVersion: number, dataset: unknown, columns: T): void {
    for (const [key, entry] of this.entries) {
      if (entry.modelId === modelId && entry.modelVersion < modelVersion) this.entries.delete(key);
    }
    const key = this.keyOf(modelId, modelVersion, dataset);
    this.entries.delete(key);
    this.entries.set(key, { modelId, modelVersion, at: this.now(), columns });
    while (this.entries.size > this.maxEntries) this.entries.delete(this.entries.keys().next().value as string);
  }

  /** Forgets a model: it was deleted, or its columns must be read again. */
  forget(modelId: string): void {
    for (const [key, entry] of this.entries) if (entry.modelId === modelId) this.entries.delete(key);
  }
}
