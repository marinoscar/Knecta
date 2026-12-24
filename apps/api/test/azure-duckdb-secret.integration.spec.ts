/**
 * #741: the credentials of an Azure connection are a DuckDB secret that the
 * real `azure` extension accepts and signs its requests with, for a SAS token
 * and for an account key. The store is a small HTTP server in this file that
 * answers what a Parquet read asks for; it is not Azure and does not check the
 * signature of an account key, only that there is one.
 *
 * Opt-in: runs only with AZURE_IT=1. It needs the `duckdb` native module and
 * extensions.duckdb.org (or the extension already installed for this DuckDB
 * version).
 *
 *   AZURE_IT=1 npx jest --config ./test/jest.config.js azure-duckdb-secret -w 1
 */
import { execFileSync } from 'child_process';
import { mkdtempSync, readFileSync, rmSync } from 'fs';
import { createServer, IncomingMessage, Server } from 'http';
import { AddressInfo } from 'net';
import { tmpdir } from 'os';
import { join } from 'path';
import { AzureBlobDriver } from '../src/connections/drivers/azure-blob.driver';
import { ConnectionParams } from '../src/connections/drivers/driver.interface';
import { DuckDBSession, sqlString } from '../src/connections/drivers/duckdb.util';

const describeAzure = process.env.AZURE_IT === '1' ? describe : describe.skip;

jest.setTimeout(120_000);

const SIGNATURE = 'PLANTED/sig+nature=';
const SAS = `?sv=2024-11-04&ss=b&srt=co&sp=rl&sig=${encodeURIComponent(SIGNATURE)}`;
const ACCOUNT_KEY = Buffer.from('PLANTED-ACCOUNT-KEY').toString('base64');

const AZURE_SETTINGS_IN_AN_API_WITH_KEYS = `
  const { DuckDBSession } = require('./src/connections/drivers/duckdb.util.ts');
  (async () => {
    const session = await DuckDBSession.createInMemory();
    await session.exec('INSTALL azure;');
    await session.exec('LOAD azure;');
    process.stdout.write(JSON.stringify((await session.query('SELECT name, value FROM duckdb_settings()')).rows));
    await session.close();
  })().catch((error) => { console.error(error); process.exit(1); });
`;

describeAzure('Azure credentials as a DuckDB secret (#741)', () => {
  const driver = new AzureBlobDriver();
  let server: Server;
  let endpoint: string;
  let parquet: Buffer;
  let requests: Array<{ url: URL; agent: string; authorization?: string }>;
  /** Whether the store lets a request in. */
  let allowed: (req: IncomingMessage, url: URL) => boolean;

  const sas = (): ConnectionParams => ({ host: endpoint, port: 443, databaseName: 'lake', username: 'account', password: SAS, useSsl: true, options: { authMethod: 'sas' } }) as unknown as ConnectionParams;
  const key = (): ConnectionParams => ({ ...sas(), password: ACCOUNT_KEY, options: { authMethod: 'key' } }) as unknown as ConnectionParams;
  const withSas = (_req: IncomingMessage, url: URL) => url.searchParams.get('sig') === SIGNATURE;
  const withKey = (req: IncomingMessage) => /^SharedKey account:[A-Za-z0-9+/]{43}=$/.test(req.headers.authorization ?? '');

  beforeAll(async () => {
    const dir = mkdtempSync(join(tmpdir(), 'knecta-azure-it-'));
    const session = await DuckDBSession.createInMemory();
    try {
      const file = join(dir, 'orders.parquet');
      await session.exec(`COPY (SELECT * FROM (VALUES (1, 'north'), (2, 'south'), (3, 'north')) t(id, region)) TO ${sqlString(file)} (FORMAT PARQUET);`);
      parquet = readFileSync(file);
    } finally {
      await session.close();
      rmSync(dir, { recursive: true, force: true });
    }

    server = createServer((req, res) => {
      const url = new URL(req.url!, 'http://store');
      requests.push({ url, agent: String(req.headers['user-agent']), authorization: req.headers.authorization });
      if (!allowed(req, url)) {
        res.writeHead(403, { 'x-ms-error-code': 'AuthenticationFailed' }).end();
      } else if (url.searchParams.get('comp') === 'list') {
        res.writeHead(200, { 'content-type': 'application/xml' });
        const blob = `<Blob><Name>sales/orders.parquet</Name><Properties><Last-Modified>Tue, 01 Dec 2026 00:00:00 GMT</Last-Modified><Etag>0x1</Etag><Content-Length>${parquet.length}</Content-Length><BlobType>BlockBlob</BlobType></Properties></Blob>`;
        const blobs = 'sales/orders.parquet'.startsWith(url.searchParams.get('prefix') ?? '') ? blob : '';
        res.end(`<?xml version="1.0" encoding="utf-8"?><EnumerationResults ContainerName="lake"><Blobs>${blobs}</Blobs><NextMarker /></EnumerationResults>`);
      } else if (url.pathname !== '/account/lake/sales/orders.parquet') {
        res.writeHead(404, { 'x-ms-error-code': 'BlobNotFound' }).end();
      } else {
        const range = /^bytes=(\d+)-(\d*)$/.exec(String(req.headers['x-ms-range'] ?? req.headers.range ?? ''));
        const from = range ? Number(range[1]) : 0;
        const to = Math.min(range?.[2] ? Number(range[2]) : Infinity, parquet.length - 1);
        res.writeHead(range ? 206 : 200, {
          'content-length': to - from + 1,
          'content-type': 'application/octet-stream',
          'last-modified': 'Tue, 01 Dec 2026 00:00:00 GMT',
          'x-ms-creation-time': 'Tue, 01 Dec 2026 00:00:00 GMT',
          'x-ms-blob-type': 'BlockBlob',
          'x-ms-server-encrypted': 'true',
          'accept-ranges': 'bytes',
          etag: '"0x1"',
          ...(range ? { 'content-range': `bytes ${from}-${to}/${parquet.length}` } : {}),
        });
        res.end(req.method === 'HEAD' ? undefined : parquet.subarray(from, to + 1));
      }
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}/account`;
  });

  beforeEach(() => {
    requests = [];
  });

  afterAll(async () => {
    server?.closeAllConnections();
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  });

  /** The requests of DuckDB, not those of the listing client. */
  const ofDuckDB = () => requests.filter((r) => !r.agent.includes('azsdk-js'));

  it.each([
    ['a SAS token', sas, withSas],
    ['an account key', key, withKey],
  ])('reads a table with %s, at the account URL of the connection', async (_title, params, check) => {
    allowed = check;
    const result = await driver.executeReadOnlyQuery(params(), 'SELECT region, count(*)::int AS n FROM "sales"."orders" GROUP BY region ORDER BY region', 10);
    expect(result.rows).toEqual([['north', 2], ['south', 1]]);
    expect(ofDuckDB().length).toBeGreaterThan(0);
    // A SAS connection sends no key signature, and a key connection no SAS
    expect(new Set(ofDuckDB().map((r) => [r.url.searchParams.has('sig'), !!r.authorization].join()))).toEqual(new Set([check === withSas ? 'true,false' : 'false,true']));
  });

  it.each([
    ['a SAS token', sas],
    ['an account key', key],
  ])('a refused request with %s does not show the credential', async (_title, params) => {
    allowed = (req) => String(req.headers['user-agent']).includes('azsdk-js');
    const error = await driver.executeReadOnlyQuery(params(), 'SELECT * FROM "sales"."orders"', 10).then(() => null, (e) => e);
    expect(ofDuckDB().length).toBeGreaterThan(0);
    expect(error).toBeInstanceOf(Error);
    expect([error.message, error.stack, String(error.cause ?? ''), JSON.stringify(error)].join('\n')).not.toMatch(/PLANTED|UExBTlRFR/);
  });

  it('shows the secret redacted, and no credential in the settings', async () => {
    for (const credentials of [
      { accountName: 'account', accountUrl: endpoint, sasToken: SAS.slice(1) },
      { accountName: 'account', accountUrl: endpoint, accountKey: ACCOUNT_KEY },
    ]) {
      const session = await DuckDBSession.create({ storageType: 'azure_blob', credentials });
      try {
        await session.lockDown();
        const secrets = await session.query('SELECT name, secret_string FROM duckdb_secrets()');
        expect(secrets.rows).toEqual([['azure_secret', expect.stringContaining('connection_string=redacted')]]);
        const settings = await session.query('SELECT name, value FROM duckdb_settings()');
        expect(JSON.stringify([secrets.rows, settings.rows])).not.toMatch(/PLANTED|UExBTlRFR/);
      } finally {
        await session.close();
      }
    }
  });

  // As httpfs does with AWS_*. If this fails after an upgrade, reset the settings as `S3_KEY_SETTINGS` does
  it('the extension copies no AZURE_* key of the API environment into its settings', () => {
    const names = ['STORAGE_CONNECTION_STRING', 'STORAGE_ACCOUNT', 'STORAGE_KEY', 'STORAGE_SAS_TOKEN', 'ACCOUNT_NAME', 'TENANT_ID', 'CLIENT_ID', 'CLIENT_SECRET'];
    const out = execFileSync(process.execPath, ['-r', 'ts-node/register/transpile-only', '-e', AZURE_SETTINGS_IN_AN_API_WITH_KEYS], {
      cwd: join(__dirname, '..'),
      env: { ...process.env, ...Object.fromEntries(names.map((n) => [`AZURE_${n}`, `PLANTED-${n}`])) },
      encoding: 'utf8',
    });
    const settings = JSON.parse(out) as unknown[][];
    expect(settings.map((r) => r[0])).toContain('azure_storage_connection_string');
    expect(settings.filter((r) => String(r[1]).includes('PLANTED'))).toEqual([]);
  });
});
