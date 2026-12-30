import type { ConnectionParams } from './driver.interface';
import type { ParseTree } from './reserved-lake-names';

/**
 * Where a data lake connection may read (#1378): the only place that turns a
 * bucket or container, a folder and a table into an address in the store, for
 * both drivers. No driver reads `options.pathPrefix` by itself.
 *
 * A name is only a name. In every connection a database is one bucket or
 * container, and no name carries a parameter: the host and the account are
 * those of the connection. With a `pathPrefix` names stay in that folder too.
 * Another name is refused before an address is made of it. Apart from that a
 * connection without a `pathPrefix` reads what its login may, other buckets
 * included.
 */

/** A name that is no name of something this connection reads. The message does not hold it: it reaches logs. */
export class OutsideLakeFolderError extends Error {
  constructor(what: 'database' | 'schema' | 'table' | 'file' | 'path prefix') {
    super(`This connection does not read that ${what}: it leads somewhere else`);
    this.name = 'OutsideLakeFolderError';
  }
}

export type LakeScheme = 's3' | 'az';

/**
 * A bucket or container and nothing more. Old buckets have capital letters and
 * `_`. A container has no dot (DuckDB reads a name with one as an account), and
 * `$root` and `$web` are containers.
 */
const PLAIN_BUCKET: Record<LakeScheme, RegExp> = { s3: /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/, az: /^\$?[A-Za-z0-9_-]+$/ };
/** What DuckDB does not read as part of a name, in any connection. */
const PARAMETERS = '?';
/** What DuckDB reads as a pattern, and what a server may turn into `/` or `.`. */
const NOT_IN_AN_ADDRESS = /[*?[\]\\]|%(?:2e|2f|5c)/i;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;

const text = (value: unknown): string | undefined => (typeof value === 'string' && value !== '' ? value : undefined);

/** Whether each part between slashes is a name: none is empty, `.` or `..`. */
const staysInside = (path: string): boolean => !CONTROL.test(path) && path.split('/').every((part) => part !== '' && part !== '.' && part !== '..');

/** The folder of the connection without slashes around it; '' when it has none. A stored value that is no plain path is refused, never read as "no folder". */
function lakeFolder(params: ConnectionParams): string {
  const stored = params.options?.pathPrefix;
  if (stored === undefined || stored === null || stored === '') return '';
  if (typeof stored !== 'string') throw new OutsideLakeFolderError('path prefix');
  const folder = stored.replace(/^\/+|\/+$/g, '');
  // Only slashes: the whole bucket, which nobody means by it
  if (!staysInside(folder) || NOT_IN_AN_ADDRESS.test(folder)) throw new OutsideLakeFolderError('path prefix');
  return folder;
}

/** Whether the connection may read one folder only. */
export const hasLakeFolder = (params: ConnectionParams): boolean => lakeFolder(params) !== '';

const configuredBucket = (params: ConnectionParams): string | undefined => text(params.options?.bucket) ?? text(params.options?.containerName);

/** The key prefix of the connection itself, with its trailing slash; '' without a folder. Every listing and every address comes through here, so the database is checked here. */
export function lakeRootKey(scheme: LakeScheme, params: ConnectionParams, database: string): string {
  const folder = lakeFolder(params);
  if (!PLAIN_BUCKET[scheme].test(database)) throw new OutsideLakeFolderError('database');
  if (!folder) return '';
  const bucket = configuredBucket(params);
  if (bucket && database !== bucket) throw new OutsideLakeFolderError('database');
  return `${folder}/`;
}

/** The key prefix of a schema, with its trailing slash; `_root` is the bucket (or the folder of the connection) itself. */
export function lakeSchemaKey(scheme: LakeScheme, params: ConnectionParams, database: string, schema: string): string {
  const root = lakeRootKey(scheme, params, database);
  if (schema === '_root') return root;
  if (root && !staysInside(schema)) throw new OutsideLakeFolderError('schema');
  return `${root}${schema}/`;
}

/** The key of a table without its ending: the file is `<key>.parquet`, a partitioned one the folder `<key>/`. */
export function lakeTableKey(scheme: LakeScheme, params: ConnectionParams, database: string, schema: string, table: string): string {
  const folder = lakeSchemaKey(scheme, params, database, schema);
  if (hasLakeFolder(params) && !staysInside(table)) throw new OutsideLakeFolderError('table');
  return `${folder}${table}`;
}

/** The address DuckDB reads a table from. */
export function lakeTableUri(scheme: LakeScheme, params: ConnectionParams, database: string, schema: string, table: string, partitioned: boolean): string {
  const key = lakeTableKey(scheme, params, database, schema, table);
  if (key.includes(PARAMETERS)) throw new OutsideLakeFolderError(schema.includes(PARAMETERS) ? 'schema' : 'table');
  if (hasLakeFolder(params) && NOT_IN_AN_ADDRESS.test(key)) throw new OutsideLakeFolderError(NOT_IN_AN_ADDRESS.test(schema) ? 'schema' : 'table');
  return `${scheme}://${database}/${key}${partitioned ? '/**/*' : ''}.parquet`;
}

/** What the key of the connection is good for in DuckDB (`SCOPE` of its secret); undefined without a folder or a bucket. */
export function lakeSecretScope(scheme: LakeScheme, params: ConnectionParams): string | undefined {
  const bucket = configuredBucket(params);
  return hasLakeFolder(params) && bucket ? `${scheme}://${bucket}/${lakeRootKey(scheme, params, bucket)}` : undefined;
}

/** Refuses an address of `options.tableManifest` outside the folder; its `*` stay, below the folder. */
export function assertInLakeFolder(scheme: LakeScheme, params: ConnectionParams, uri: unknown): void {
  if (!hasLakeFolder(params)) return;
  const [, bucket, key] = /^[a-z0-9]+:\/\/([^/]+)\/(.*)$/s.exec(String(uri)) ?? [];
  if (bucket === undefined || !String(uri).startsWith(`${scheme}://`)) throw new OutsideLakeFolderError('file');
  const root = lakeRootKey(scheme, params, bucket);
  if (!key.startsWith(root) || !staysInside(key) || NOT_IN_AN_ADDRESS.test(key.replace(/\*/g, ''))) throw new OutsideLakeFolderError('file');
}

/** The table functions of DuckDB that make rows from their arguments; `GENERATORS.duckdb` of `datasets-only.ts` (a test compares them). */
export const LAKE_ROW_FUNCTIONS: ReadonlySet<string> = new Set(['generate_series', 'unnest', 'range', 'generate_subscripts']);

/**
 * A statement reads tables by name: one that names a file, or calls a function
 * that may read one, is refused. `tree` is DuckDB's own parse of it, because
 * DuckDB decides what is a file.
 */
export function assertReadsNoFile(tree: ParseTree): void {
  if (tree.error === true) {
    // DuckDB cannot run what it cannot parse, and says where the error is
    if (tree.error_type === 'parser') return;
    throw new Error('The statement could not be checked for files, so it was not sent. Write it as a plain SELECT');
  }
  const visit = (value: unknown): void => {
    if (value === null || typeof value !== 'object') return;
    if (Array.isArray(value)) return value.forEach(visit);
    const node = value as ParseTree;
    if (node.type === 'TABLE_FUNCTION') {
      const name = String((node.function as ParseTree | undefined)?.function_name ?? '').toLowerCase();
      if (!LAKE_ROW_FUNCTIONS.has(name)) throw new OutsideLakeFolderError('file');
    }
    // The parts together, as DuckDB takes them
    if ('table_name' in node) {
      const name = [node.catalog_name, node.schema_name, node.table_name].filter(Boolean).join('.');
      if (/:\/\/|^file:/i.test(name)) throw new OutsideLakeFolderError('file');
    }
    Object.values(node).forEach(visit);
  };
  visit(tree);
}
