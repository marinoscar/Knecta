/** What the processes of `long-running/` work on: the databases, a signed-in administrator and ready-made objects. */
import { createHash, randomUUID } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { JwtService } from '@nestjs/jwt';
import { PrismaClient } from '@prisma/client';
import neo4j from 'neo4j-driver';
import { Client } from 'pg';
import * as XLSX from 'xlsx';
import { PERMISSIONS, ROLES } from '../../src/common/constants/roles.constants';
import { DEFAULT_SYSTEM_SETTINGS } from '../../src/common/types/settings.types';
import { buildBirdStandIn } from '../../src/benchmarks/public-packs/__tests__/stand-in';
import { SuiteRegistry } from '../../src/benchmarks/suites/suite-registry';
import { ApiProcess } from './harness';

export const SUITE = 'knecta-fixture';

export class World {
  readonly database: string;
  readonly benchmarkDb = process.env.BENCHMARK_DB_NAME || 'knecta_benchmark_long_running_it';
  private readonly pg = {
    host: process.env.POSTGRES_HOST || '127.0.0.1',
    port: process.env.POSTGRES_PORT || '5432',
    user: process.env.POSTGRES_USER || 'postgres',
    password: process.env.POSTGRES_PASSWORD || 'postgres',
  };
  readonly dir = fs.mkdtempSync(path.join(os.tmpdir(), 'knecta-long-running-'));
  readonly db: PrismaClient;
  env!: NodeJS.ProcessEnv;

  constructor(database = process.env.LONG_RUNNING_IT_DATABASE!) {
    this.database = database;
    this.db = new PrismaClient({
      datasourceUrl: `postgresql://${this.pg.user}:${encodeURIComponent(this.pg.password)}@${this.pg.host}:${this.pg.port}/${database}`,
    });
  }
  private token!: string;
  private readonly processes: ApiProcess[] = [];
  userId!: string;
  /** Of the installed fixture suite. */
  fixture!: {
    ontologyId: string;
    semanticModelId: string;
    connectionId: string;
    database: string;
    schema: string;
  };

  async open(): Promise<void> {
    await this.dropWarehouses();
    // What an earlier run left in this database would answer for this one. The database is this spec's own.
    // (the test's own users, and the one a benchmark run signs in as)
    const others = ['@example.com', '@knecta.local'].map((domain) => ({
      NOT: { email: { endsWith: domain } },
    }));
    if ((await this.db.user.count({ where: { AND: others } })) > 0) {
      throw new Error(
        `${this.database} holds users of a real installation: LONG_RUNNING_IT_DATABASE must be a throwaway database`
      );
    }
    const tables = await this.db.$queryRaw<Array<{ tablename: string }>>`
      SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
    await this.db.$executeRawUnsafe(
      `TRUNCATE ${tables.map((t) => `"${t.tablename}"`).join(', ')} CASCADE`
    );
    fs.mkdirSync(path.join(this.dir, 'storage'));
    const zip = buildBirdStandIn(fs.mkdtempSync(path.join(this.dir, 'zip-')));
    const secret = `long-running-${randomUUID()}-${randomUUID()}`;
    this.env = {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      NODE_ENV: 'test',
      OTEL_ENABLED: 'false',
      POSTGRES_HOST: this.pg.host,
      POSTGRES_PORT: this.pg.port,
      POSTGRES_USER: this.pg.user,
      POSTGRES_PASSWORD: this.pg.password,
      POSTGRES_DB: this.database,
      NEO4J_HOST: process.env.NEO4J_HOST || '127.0.0.1',
      NEO4J_PORT: process.env.NEO4J_PORT || '7687',
      NEO4J_USER: process.env.NEO4J_USER || 'neo4j',
      NEO4J_PASSWORD: process.env.NEO4J_PASSWORD || 'neo4j',
      JWT_SECRET: secret,
      COOKIE_SECRET: secret,
      ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
      APP_URL: 'http://localhost:3000',
      BENCHMARK_DB_NAME: this.benchmarkDb,
      BENCHMARK_PACKS_DIR: path.join(this.dir, 'packs'),
      BENCHMARK_PACK_SHA256_BIRD_MINIDEV_ARCHIVE: createHash('sha256')
        .update(fs.readFileSync(zip))
        .digest('hex'),
      LR_STORAGE: path.join(this.dir, 'storage'),
      LR_BIRD_ZIP: zip,
    };

    const permissions = [];
    for (const name of Object.values(PERMISSIONS)) {
      permissions.push(
        await this.db.permission.upsert({ where: { name }, update: {}, create: { name } })
      );
    }
    // An administrator, as in the product: only one can run benchmarks, and only one reaches
    // the items of the installed suite, which the benchmarks' system user owns
    const role = await this.db.role.upsert({
      where: { name: ROLES.ADMIN },
      update: {},
      create: { name: ROLES.ADMIN },
    });
    await this.db.rolePermission.createMany({
      data: permissions.map((p) => ({ roleId: role.id, permissionId: p.id })),
      skipDuplicates: true,
    });
    const user = await this.db.user.create({
      data: {
        email: `lucia.ramirez-${randomUUID()}@example.com`,
        isActive: true,
        userRoles: { create: { roleId: role.id } },
      },
    });
    this.userId = user.id;

    // No scheduled Doctor check-up (every 15 minutes): one that starts by itself on a case's ontology refuses the case's own (#1019)
    await this.db.systemSettings.create({
      data: {
        key: 'global',
        value: {
          ...DEFAULT_SYSTEM_SETTINGS,
          ontologyDoctor: { schedule: { enabled: false } },
        } as object,
      },
    });
    this.token = new JwtService({ secret }).sign(
      { sub: user.id, email: user.email, roles: [role.name] },
      { expiresIn: '1h' }
    );
  }

  async start(name: string, env: NodeJS.ProcessEnv = {}): Promise<ApiProcess> {
    const api = await ApiProcess.start({
      env: { ...this.env, ...env },
      token: this.token,
      logFile: path.join(this.dir, `api-${name}.log`),
    });
    this.processes.push(api);
    return api;
  }

  /** Moves every sign of life past the stale limit, as three minutes of silence would. */
  async age(): Promise<void> {
    const tables = await this.db.$queryRawUnsafe<{ table_name: string }[]>(
      `SELECT table_name FROM information_schema.columns WHERE table_schema = 'public' AND column_name = 'heartbeat_at'`
    );
    for (const { table_name } of tables) {
      await this.db.$executeRawUnsafe(
        `UPDATE "${table_name}" SET heartbeat_at = heartbeat_at - interval '3 minutes' WHERE heartbeat_at IS NOT NULL`
      );
    }
  }

  /** An MCP access token of a new client of the signed-in administrator, as the token endpoint would issue it. */
  async mcpToken(): Promise<string> {
    const scopes = ['ontologies:read', 'data_agent:write'];
    const client = await this.db.oAuthClient.create({
      data: {
        clientId: `long-running-${randomUUID()}`,
        name: 'Long-running',
        type: 'public',
        source: 'admin',
        redirectUris: ['https://example.com/callback'],
      },
    });
    const grant = await this.db.oAuthGrant.create({
      data: { userId: this.userId, oauthClientId: client.id, scopes },
    });
    const appUrl = this.env.APP_URL!;
    return new JwtService({ secret: this.env.JWT_SECRET! }).sign(
      { sub: this.userId, gid: grant.id, client_id: client.clientId, token_use: 'mcp', scope: scopes.join(' ') },
      { expiresIn: '1h', issuer: appUrl, audience: `${appUrl}/api/data-agent/mcp` }
    );
  }

  /** Takes the fixture suite's objects for the work of the other processes. */
  async readFixture(api: ApiProcess): Promise<void> {
    const row = await this.db.benchmarkSuiteInstall.findUniqueOrThrow({
      where: { suiteKey: SUITE },
    });
    // A semantic model run reads only a connection that was tested
    await api.ok({ method: 'POST', url: `/connections/${row.connectionId}/test` });
    this.fixture = {
      ontologyId: row.ontologyId!,
      semanticModelId: row.semanticModelId!,
      connectionId: row.connectionId!,
      database: row.databaseName!,
      schema: new SuiteRegistry().load(SUITE).manifest.schemaName,
    };
  }

  /** Installs the fixture suite on `api`, waits until it and its ontology are ready, and reads it. */
  async installFixture(api: ApiProcess): Promise<void> {
    await api.ok({ method: 'POST', url: `/benchmarks/suites/${SUITE}/install` });
    await api.until(
      'the suite to be installed',
      async () =>
        (await this.db.benchmarkSuiteInstall.findUnique({ where: { suiteKey: SUITE } }))?.status ===
        'ready',
      3 * 60_000
    );
    await this.readFixture(api);
    await this.built(api, this.fixture.ontologyId);
  }

  /** Waits until no build of the ontology runs, and answers it. */
  async built(api: ApiProcess, ontologyId: string): Promise<any> {
    let ontology: any;
    await api.until(
      'the build to end',
      async () => {
        ontology = await api.ok({ method: 'GET', url: `/ontologies/${ontologyId}` });
        return ontology.status !== 'creating' && ontology.build?.status !== 'running';
      },
      3 * 60_000
    );
    return ontology;
  }

  /** Changes the Ossie model of the fixture's semantic model in place, and saves it. */
  async changeModel(api: ApiProcess, change: (osi: any) => void): Promise<void> {
    const url = `/semantic-models/${this.fixture.semanticModelId}`;
    const { model } = await api.ok({ method: 'GET', url });
    change(model.semantic_model[0]);
    await api.ok({ method: 'PATCH', url, body: { model } });
  }

  /** A workbook of three sheets, as the multipart body of an upload. */
  async upload(api: ApiProcess): Promise<string> {
    const book = XLSX.utils.book_new();
    for (const sheet of ['Ventas', 'Costos', 'Clientes']) {
      XLSX.utils.book_append_sheet(
        book,
        XLSX.utils.aoa_to_sheet([
          ['id', 'nombre'],
          [1, 'Sofía'],
          [2, 'Mateo'],
        ]),
        sheet
      );
    }
    const boundary = 'long-running';
    const body = Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="libro-${randomUUID()}.xlsx"\r\n` +
          'Content-Type: application/octet-stream\r\n\r\n'
      ),
      XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }),
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    const res = await api.ok(
      { method: 'POST', url: '/data-imports/upload', body },
      { 'content-type': `multipart/form-data; boundary=${boundary}` }
    );
    return res.id;
  }

  private async dropWarehouses(): Promise<void> {
    const client = new Client({ ...this.pg, port: Number(this.pg.port), database: 'postgres' });
    await client.connect();
    try {
      for (const suffix of ['', '_two_sources', '_two_sources_support', '_bird']) {
        const name = `${this.benchmarkDb}${suffix}`;
        await client.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
        await client.query(`DROP ROLE IF EXISTS "${name}_ro"`);
      }
    } finally {
      await client.end();
    }
  }

  /** Stops the processes, and removes the graphs, the warehouses and the files. The database is the caller's to drop. */
  async close(): Promise<void> {
    await Promise.all(this.processes.map((api) => api.kill()));
    const ids = (await this.db.ontology.findMany({ select: { id: true } })).map(({ id }) => id);
    const driver = neo4j.driver(
      `bolt://${this.env.NEO4J_HOST}:${this.env.NEO4J_PORT}`,
      neo4j.auth.basic(this.env.NEO4J_USER!, this.env.NEO4J_PASSWORD!)
    );
    const session = driver.session();
    await session.run('MATCH (n) WHERE n.ontologyId IN $ids DETACH DELETE n', { ids });
    await session.close();
    await driver.close();
    await this.db.$disconnect();
    await this.dropWarehouses();
  }
}
