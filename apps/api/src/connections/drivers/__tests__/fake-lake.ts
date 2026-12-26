/**
 * A data lake on the local disk (#650): Parquet files under
 * `<root>/<bucket or container>/<folder>/...`, the S3 and Azure SDK calls the
 * drivers list them with, and a real DuckDB whose `s3://` and `az://`
 * addresses are read from that directory. No network and no cloud extension:
 * credentials are not set, and of the lock-down only the block of the local
 * file system is left out, because the "store" is the local file system.
 */
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join, relative } from 'path';
import { DuckDBSession } from '../duckdb.util';

let root = '';

/** Creates the lake: path below the root → the SELECT whose rows the file holds. */
export async function createLake(files: Record<string, string>): Promise<void> {
  root = mkdtempSync(join(tmpdir(), 'knecta-lake-'));
  const session = await DuckDBSession.createInMemory();
  try {
    for (const [path, select] of Object.entries(files)) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      await session.exec(`COPY (${select}) TO '${join(root, path)}' (FORMAT PARQUET);`);
    }
  } finally {
    await session.close();
  }
}

/** Where a file of the lake is on the disk, for a test that damages one. */
export function lakeFile(path: string): string {
  return join(root, path);
}

export function removeLake(): void {
  if (root) rmSync(root, { recursive: true, force: true });
}

/** Reads the store's addresses from the lake. Returns the statements DuckDB was given, addresses as written. */
export function useLakeInDuckDb(): string[] {
  const statements: string[] = [];
  const prototype = DuckDBSession.prototype as unknown as {
    exec(sql: string): Promise<void>;
    configureCredentials(): Promise<void>;
    query(sql: string): Promise<unknown>;
  };
  const exec = prototype.exec;
  const query = prototype.query;
  const local = (sql: string) => sql.replace(/'(?:s3|az):\/\//g, `'${root}/`);
  jest.spyOn(prototype, 'configureCredentials').mockResolvedValue(undefined);
  jest.spyOn(prototype, 'exec').mockImplementation(function (this: unknown, sql: string) {
    statements.push(sql);
    if (sql.includes('disabled_filesystems')) return Promise.resolve();
    return exec.call(this, local(sql));
  });
  // `describeParquet` names the files in a query. Only that one is rewritten: other queries can quote SQL.
  jest.spyOn(prototype, 'query').mockImplementation(function (this: unknown, sql: string) {
    if (!sql.startsWith('DESCRIBE SELECT * FROM read_parquet(')) return query.call(this, sql);
    statements.push(sql);
    return query.call(this, local(sql));
  });
  return statements;
}

function keysOf(bucket: string, prefix = ''): string[] {
  const base = join(root, bucket);
  return readdirSync(base, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => relative(base, join(e.parentPath, e.name)))
    .filter((key) => key.startsWith(prefix))
    .sort();
}

/** Keys directly under the prefix, and the "folders" below it. */
function level(bucket: string, prefix = ''): { files: string[]; folders: string[] } {
  const files: string[] = [];
  const folders = new Set<string>();
  for (const key of keysOf(bucket, prefix)) {
    const slash = key.indexOf('/', prefix.length);
    if (slash < 0) files.push(key);
    else folders.add(key.slice(0, slash + 1));
  }
  return { files, folders: [...folders] };
}

/** Stands in for `@aws-sdk/client-s3`. */
export function fakeS3Sdk() {
  class Command {
    constructor(readonly input: { Bucket: string; Prefix?: string; Delimiter?: string; MaxKeys?: number }) {}
  }
  class ListObjectsV2Command extends Command {}
  class ListBucketsCommand extends Command {}
  class HeadBucketCommand extends Command {}
  class S3Client {
    async send(command: Command) {
      if (command instanceof ListBucketsCommand) return { Buckets: readdirSync(root).map((Name) => ({ Name })) };
      const { Bucket, Prefix, Delimiter, MaxKeys } = command.input;
      if (!Delimiter) return { Contents: keysOf(Bucket, Prefix).slice(0, MaxKeys).map((Key) => ({ Key })) };
      const { files, folders } = level(Bucket, Prefix);
      return { Contents: files.map((Key) => ({ Key })), CommonPrefixes: folders.map((p) => ({ Prefix: p })) };
    }
  }
  return { S3Client, ListObjectsV2Command, ListBucketsCommand, HeadBucketCommand };
}

/** Stands in for `@azure/storage-blob`. */
export function fakeAzureSdk() {
  class BlobServiceClient {
    getContainerClient(container: string) {
      return {
        async *listBlobsFlat({ prefix }: { prefix?: string }) {
          for (const name of keysOf(container, prefix)) yield { name };
        },
        async *listBlobsByHierarchy(_delimiter: string, { prefix }: { prefix?: string }) {
          const { files, folders } = level(container, prefix);
          for (const name of folders) yield { kind: 'prefix', name };
          for (const name of files) yield { kind: 'blob', name };
        },
      };
    }
  }
  return { BlobServiceClient, StorageSharedKeyCredential: class {} };
}
