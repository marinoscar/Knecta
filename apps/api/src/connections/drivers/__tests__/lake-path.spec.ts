/** The addresses of a data lake connection (#1378): a name is only a name, with a `pathPrefix` and without. */
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { GENERATORS } from '../../../semantic-models/sources/datasets-only';
import type { ConnectionParams } from '../driver.interface';
import { azureSecretSql, s3SecretSql } from '../duckdb.util';
import {
  assertInLakeFolder,
  hasLakeFolder,
  LAKE_ROW_FUNCTIONS,
  lakeRootKey,
  lakeSchemaKey,
  lakeSecretScope,
  lakeTableKey,
  lakeTableUri,
  type LakeScheme,
  OutsideLakeFolderError,
} from '../lake-path';

const withOptions = (options?: Record<string, unknown>): ConnectionParams => ({ host: 'h', port: 443, useSsl: true, options });
const MINE = 'data-imports/mine/tables/run';
const mine = withOptions({ bucket: 'lake', pathPrefix: MINE });
const uri = (params: ConnectionParams, database: string, schema: string, table: string) => lakeTableUri('s3', params, database, schema, table, false);

describe('a connection with a pathPrefix', () => {
  it('reads tables below its folder', () => {
    expect(uri(mine, 'lake', '_root', 'orders')).toBe(`s3://lake/${MINE}/orders.parquet`);
    expect(uri(mine, 'lake', 'sales', 'orders')).toBe(`s3://lake/${MINE}/sales/orders.parquet`);
    expect(lakeTableUri('az', mine, 'lake', 'sales', 'orders', true)).toBe(`az://lake/${MINE}/sales/orders/**/*.parquet`);
    // A folder below a folder, spaces and other letters are names like any other
    expect(uri(mine, 'lake', 'a/b', 'My órders + more #1')).toBe(`s3://lake/${MINE}/a/b/My órders + more #1.parquet`);
    expect(lakeRootKey('s3', mine, 'lake')).toBe(`${MINE}/`);
    expect(lakeSchemaKey('s3', mine, 'lake', '_root')).toBe(`${MINE}/`);
  });

  it.each(['..', '.', '../theirs', 'a/../../theirs', '/etc', 'a//b', 'a/', '', 'a\u0000b', 'a\nb'])('refuses the schema %j before a listing', (schema) => {
    expect(() => lakeSchemaKey('s3', mine, 'lake', schema)).toThrow(OutsideLakeFolderError);
    expect(() => uri(mine, 'lake', schema, 'orders')).toThrow(OutsideLakeFolderError);
  });

  it.each(['..', '../../theirs/tables/run/orders', '/orders', ''])('refuses the table %j before a listing', (table) => {
    expect(() => lakeTableKey('s3', mine, 'lake', '_root', table)).toThrow(OutsideLakeFolderError);
  });

  it.each(['*', '**', 'a?b=c', '[a-z]rders', 'a\\..\\b', '%2e%2e', 'a%2Fb', 'a%5Cb'])('refuses %j in an address', (name) => {
    expect(() => uri(mine, 'lake', '_root', name)).toThrow(OutsideLakeFolderError);
    expect(() => uri(mine, 'lake', name, 'orders')).toThrow(OutsideLakeFolderError);
    expect(() => lakeTableUri('az', mine, 'lake', name, 'orders', true)).toThrow(OutsideLakeFolderError);
  });

  it.each(['other', 'LAKE', '', 'lake/', 'lake/f/orders.parquet?b=c', '*', 'lake?b=c'])('refuses the bucket %j', (database) => {
    for (const read of [() => lakeRootKey('s3', mine, database), () => lakeSchemaKey('s3', mine, database, 'sales'), () => uri(mine, database, 'sales', 'orders')]) {
      expect(read).toThrow(OutsideLakeFolderError);
    }
  });

  it('without a configured bucket takes a plain bucket name only', () => {
    const any = withOptions({ pathPrefix: 'exports' });
    for (const name of ['lake', 'my-lake.2024']) expect(lakeRootKey('s3', any, name)).toBe('exports/');
    for (const name of ['lake/x', 'lake?a=b', 'l*', '..', 'a@b:1', 'lake#', '']) expect(() => lakeRootKey('s3', any, name)).toThrow(OutsideLakeFolderError);
    expect(lakeRootKey('s3', withOptions({ containerName: 'c', pathPrefix: 'exports' }), 'c')).toBe('exports/');
    expect(() => lakeRootKey('s3', withOptions({ containerName: 'c', pathPrefix: 'exports' }), 'd')).toThrow(OutsideLakeFolderError);
  });

  it('takes the stored folder without slashes around it, and refuses one that is no plain path', () => {
    expect(lakeRootKey('s3', withOptions({ bucket: 'lake', pathPrefix: '/data/raw/' }), 'lake')).toBe('data/raw/');
    for (const pathPrefix of ['data/../..', '..', '/', 'data//raw', 'data/*', 'a?b', 7, ['data'], {}]) {
      expect(() => lakeRootKey('s3', withOptions({ bucket: 'lake', pathPrefix }), 'lake')).toThrow(OutsideLakeFolderError);
    }
  });

  it('refuses a stored table manifest that points outside', () => {
    for (const good of [`s3://lake/${MINE}/a.parquet`, `s3://lake/${MINE}/a/**/*.parquet`]) expect(() => assertInLakeFolder('s3', mine, good)).not.toThrow();
    for (const bad of ['s3://lake/data-imports/theirs/a.parquet', `s3://other/${MINE}/a.parquet`, `s3://lake/${MINE}/../a.parquet`, `s3://lake/${MINE}-2/a.parquet`, `s3://lake/${MINE}/a?b=c`, `az://lake/${MINE}/a.parquet`, '/etc/passwd', undefined]) {
      expect(() => assertInLakeFolder('s3', mine, bad)).toThrow(OutsideLakeFolderError);
    }
  });

  it('keeps the name out of the message, which reaches logs', () => {
    expect(() => uri(mine, 'lake', '../secret-folder', 'orders')).toThrow('This connection does not read that schema: it leads somewhere else');
  });

  it('limits the key given to DuckDB to its folder', () => {
    expect(lakeSecretScope('s3', mine)).toBe(`s3://lake/${MINE}/`);
    expect(lakeSecretScope('s3', withOptions({ pathPrefix: 'a' }))).toBeUndefined();
    const s3 = { region: 'r', accessKeyId: 'k', secretAccessKey: 's' };
    expect(s3SecretSql(s3, `s3://lake/it's/`)).toContain(`, SCOPE 's3://lake/it''s/');`);
    expect(s3SecretSql(s3)).not.toContain('SCOPE');
    const azure = { accountName: 'a', accountKey: 'k', accountUrl: 'https://a' };
    expect(azureSecretSql(azure, 'az://c/x/')).toContain(`(TYPE AZURE, SCOPE 'az://c/x/', CONNECTION_STRING`);
    expect(azureSecretSql(azure)).not.toContain('SCOPE');
  });
});

describe.each([undefined, {}, { bucket: 'lake', containerName: 'lake' }, { bucket: 'lake', pathPrefix: '' }, { pathPrefix: null }])('a connection without a pathPrefix: %j', (options) => {
  const params = withOptions(options as Record<string, unknown> | undefined);

  it('reads every bucket of its login, and folders and tables of any name, as before', () => {
    expect(hasLakeFolder(params)).toBe(false);
    expect(uri(params, 'other', '_root', 'orders')).toBe('s3://other/orders.parquet');
    for (const name of ['a/../b', 'or*ders', '[a]', 'a b', 'órders', '50%', 'a%3Fb', '%2e', 'a#b@c:1', 'a=1&b=2', "it's"]) {
      expect(uri(params, 'other', name, name)).toBe(`s3://other/${name}/${name}.parquet`);
      expect(lakeTableUri('az', params, 'other', name, name, false)).toBe(`az://other/${name}/${name}.parquet`);
    }
    expect(lakeTableUri('az', params, 'c', 'sales', 'orders', true)).toBe('az://c/sales/orders/**/*.parquet');
    expect(lakeRootKey('s3', params, 'other')).toBe('');
    expect(lakeSchemaKey('s3', params, 'other', '_root')).toBe('');
    expect(lakeSecretScope('s3', params)).toBeUndefined();
    expect(() => assertInLakeFolder('s3', params, 's3://anything/x')).not.toThrow();
  });

  it.each(['s3', 'az'] as const)('%s: makes no address of a name with a parameter', (scheme) => {
    for (const partitioned of [false, true]) {
      expect(() => lakeTableUri(scheme, params, 'lake', '_root', 'a?b=c', partitioned)).toThrow('does not read that table');
      expect(() => lakeTableUri(scheme, params, 'lake', 'a?b=c', 'orders', partitioned)).toThrow('does not read that schema');
      expect(() => lakeTableUri(scheme, params, 'lake?b=c', '_root', 'orders', partitioned)).toThrow('does not read that database');
    }
  });
});

describe('a database is one bucket or container, with a pathPrefix and without', () => {
  const connections = [withOptions(), withOptions({ pathPrefix: 'exports' })];
  const all = (scheme: LakeScheme, database: string) =>
    connections.flatMap((params) => [
      () => lakeRootKey(scheme, params, database),
      () => lakeSchemaKey(scheme, params, database, 'sales'),
      () => lakeTableKey(scheme, params, database, 'sales', 'orders'),
      () => lakeTableUri(scheme, params, database, 'sales', 'orders', false),
    ]);

  it.each([
    ['s3', ['lake', 'my-lake', 'my.lake.2024', 'Old_Lake', 'lake_', '-lake', '0']],
    ['az', ['lake', 'my-lake', '$root', '$web', '$logs']],
  ] as const)('%s takes the names a store gives', (scheme, names) => {
    for (const name of names) for (const read of all(scheme, name)) expect(read).not.toThrow();
  });

  it.each([
    ['s3', ['.', '..', '.lake', '$web']],
    // DuckDB reads a container with a dot as an account
    ['az', ['.', '..', 'account.example', 'my.lake', '$']],
  ] as const)('%s refuses a path, a port, a parameter and another address', (scheme, names) => {
    for (const name of ['', 'lake/x', '/lake', 'lake?b=c', 'l*', 'lake:81', 'a@lake', 'lake#', 'lake%2Fx', 'la ke', 'lake\n', 'arn:aws:s3:us-east-1:1:accesspoint/x', 's3://lake', 'läke', ...names]) {
      for (const read of all(scheme, name)) expect(read).toThrow(OutsideLakeFolderError);
    }
  });
});

describe('one place builds the addresses', () => {
  it('no other driver code reads the path prefix or writes an address', () => {
    const dir = join(__dirname, '..');
    for (const file of readdirSync(dir).filter((f) => f.endsWith('.ts') && f !== 'lake-path.ts')) {
      const code = readFileSync(join(dir, file), 'utf8').replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '');
      expect({ file, reads: /pathPrefix/.test(code), builds: /`(?:s3|az):\/\//.test(code) }).toEqual({ file, reads: false, builds: false });
    }
  });

  it('allows the row functions that a statement over datasets may call', () => {
    expect([...LAKE_ROW_FUNCTIONS].sort()).toEqual([...GENERATORS.duckdb].sort());
  });
});
