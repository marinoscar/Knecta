/**
 * #1349 end to end on a real PostgreSQL: the switch of a connection, the usage
 * of the catalog and generation runs that learn from a query history, through
 * the real application, run service, agent service, merge and evidence store.
 * The history comes through the Snowflake driver over a fake SDK
 * (`helpers/fake-query-history.ts`): nothing here was run on a Snowflake
 * account. The run reads its tables from PostgreSQL. The chat model is a stub.
 *
 * Opt-in like the other component checks (SEMANTIC_CHECKS_IT_DATABASE). It
 * creates, migrates and drops two databases of its own, named after that
 * variable, on the server of the AUTH_E2E_PG_* variables (default
 * postgres/postgres on 127.0.0.1:5432); the user needs CREATEDB.
 */
import { randomBytes, randomUUID } from 'crypto';
import type { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { encrypt, getEncryptionKey } from '../../src/common/utils/encryption.util';
import {
  bootRealApp,
  createFreshDatabase,
  dropDatabase,
  migrateDatabase,
  pgSettings,
  seedDatabase,
  useEnvironment,
  type RealApp,
} from '../helpers/auth-pg.helper';
import { textReads, warehouse, type Past } from '../helpers/fake-query-history';
import { openClient, prismaFor } from '../helpers/semantic-sources-pg.helper';
import { database, describeIfDb } from './hard-schema.harness';

jest.mock('snowflake-sdk', () => require('../helpers/fake-query-history').fakeSnowflakeSdk);

const DB = `${database}_history`;
const WDB = `${database}_history_wh`;
const DAY = 86_400_000;
const MIN = 60_000;
/** Texts, logins and values that are in the history and may be nowhere else. */
const MARK = /zzTextMark|MARA_QUIROS|TOMAS_SOLIS|MARK_ERROR_TEXT/i;
/** A login a person leaves out: stored in the settings of the connection, and only there. */
const LEFT_OUT = 'ETL_NOCHE';
/** Left out later, by another server. */
const LEFT_OUT_LATER = 'ANA_BRENES';

describeIfDb('Query history (#1349)', () => {
  jest.setTimeout(240_000);

  type Who = { id: string; token: string; roles: string[] };
  let real: RealApp;
  let db: PrismaClient;
  let admin: Who;
  let viewer: Who;
  let snowflake: string;
  let postgres: string;
  const environment = { ...process.env };

  const api = (who: Who, method: 'get' | 'post' | 'put' | 'patch', path: string, body?: object) => {
    const call = request(real.app.getHttpServer())[method](`/api${path}`).set('Authorization', `Bearer ${who.token}`);
    return body ? call.send(body) : call;
  };
  const system = async (queryHistory: object) => {
    await api(admin, 'patch', '/system-settings', { semanticModel: { evidence: { queryHistory } } }).expect(200);
  };
  const userWith = async (role: string, email: string): Promise<Who> => {
    const { id: roleId } = await db.role.findUniqueOrThrow({ where: { name: role } });
    const { id } = await db.user.create({ data: { email, displayName: email, userRoles: { create: { roleId } } } });
    const { JwtService } = require('@nestjs/jwt') as typeof import('@nestjs/jwt');
    return { id, roles: [role], token: real.module.get(JwtService, { strict: false }).sign({ sub: id, email, roles: [role] }) };
  };
  const past = (ago: number, user: string, text: string, more: Partial<Past> = {}): Past => ({
    endedAt: Date.now() - ago,
    user,
    db: WDB,
    schema: 'public',
    tag: null,
    status: 'SUCCESS',
    text,
    ...more,
  });
  /** Every row of every table, as text. */
  const dump = async () => {
    const out: Record<string, string> = {};
    const tables = await db.$queryRawUnsafe<Array<{ tablename: string }>>(`SELECT tablename FROM pg_tables WHERE schemaname='public'`);
    for (const { tablename } of tables) {
      const rows = await db.$queryRawUnsafe<Array<{ row: string }>>(`SELECT to_jsonb(t)::text AS row FROM public."${tablename}" t ORDER BY 1`);
      out[tablename] = rows.map((r) => r.row).join('\n');
    }
    return out;
  };

  beforeAll(async () => {
    useEnvironment(DB, {});
    process.env.ENCRYPTION_KEY = randomBytes(32).toString('base64');
    await createFreshDatabase(DB);
    await createFreshDatabase(WDB);
    migrateDatabase(DB);
    seedDatabase(DB);
    const tables = await openClient(WDB);
    await tables.query(`
      CREATE TABLE pedidos (id int primary key, cliente int, canal text, monto numeric, urgente boolean);
      CREATE TABLE clientes (codigo int primary key, email text);
      CREATE TABLE pagos (id int primary key, pedido int);
      CREATE TABLE envios (id int primary key, pedido int);
      INSERT INTO clientes SELECT g, 'c' || g FROM generate_series(1,20) g;
      INSERT INTO pedidos SELECT g, 1+g%20, CASE WHEN g%2=0 THEN 'web' ELSE 'tienda' END, g, g%3=0 FROM generate_series(1,200) g;
      INSERT INTO pagos SELECT g, g FROM generate_series(1,100) g;
      INSERT INTO envios SELECT g, g FROM generate_series(1,100) g;`);
    await tables.end();
    real = await bootRealApp();
    db = prismaFor(DB);
    admin = await userWith('admin', 'lucia.ortega@example.com');
    viewer = await userWith('viewer', 'eva.rojas@example.com');
    const credential = (secret: string) => encrypt(secret, getEncryptionKey());
    snowflake = (
      await db.dataConnection.create({
        data: {
          name: 'Nieve', dbType: 'snowflake', host: 'x', port: 443, databaseName: 'SALES', username: 'knecta_reader',
          encryptedCredential: credential(randomBytes(16).toString('base64')), options: { account: 'acme', warehouse: 'WH', role: 'knecta_role' }, lastTestResult: true,
        },
      })
    ).id;
    postgres = (
      await db.dataConnection.create({
        data: {
          name: 'Ventas', dbType: 'postgresql', host: pgSettings.host, port: pgSettings.port, databaseName: WDB,
          username: pgSettings.user, encryptedCredential: credential(pgSettings.password), lastTestResult: true,
        },
      })
    ).id;
  });

  beforeAll(async () => {
    // Everybody may use the connections: who may what is in test/access-query-history.pg.integration.spec.ts
    await db.accessGrant.createMany({ data: [snowflake, postgres].map((connectionId) => ({ subject: 'everyone', level: 'use', connectionId })) });
  });

  afterAll(async () => {
    await real?.close();
    await db?.$disconnect();
    await dropDatabase(DB);
    await dropDatabase(WDB);
    process.env = environment;
  });

  beforeEach(() => warehouse.reset());

  describe('the switch of a connection and the usage of its tables', () => {
    const settings = () => `/connections/${snowflake}/query-history`;
    const usage = () => `/catalog/usage?connectionId=${snowflake}`;
    const ON = { enabled: true, days: 30, excludeLogins: [] as string[] };
    const S = { db: 'SALES', schema: 'PUBLIC' };

    it('is off by default and asks no data source', async () => {
      expect((await api(admin, 'get', settings()).expect(200)).body.data).toEqual({
        supported: true, access: 'unknown', windowDays: null, available: false, enabled: false, days: 90, excludeLogins: [], grantSql: null, summary: null,
      });
      expect((await api(admin, 'get', usage()).expect(200)).body.data).toEqual({ status: 'off', days: 90, tables: [], truncated: false });
      expect((await api(admin, 'put', settings(), ON).expect(409)).body.code).toBe('QUERY_HISTORY_DISABLED');
      expect(warehouse.sent).toEqual([]);
      expect(await db.connectionQueryHistory.count()).toBe(0);
    });

    it('refuses who may not, an unknown connection, another type and values out of bounds', async () => {
      await system({ enabled: true });
      await request(real.app.getHttpServer()).get(`/api${settings()}`).expect(401);
      await request(real.app.getHttpServer()).get(`/api${usage()}`).expect(401);
      await api(viewer, 'put', settings(), ON).expect(403);
      const token = (await api(admin, 'post', '/pat', { name: 'x', durationValue: 1, durationUnit: 'days' }).expect(201)).body.data.token;
      expect((await api({ token }, 'put', settings(), ON).expect(403)).body.code).toBe('WEB_SESSION_REQUIRED');

      expect((await api(admin, 'put', `/connections/${postgres}/query-history`, ON).expect(422)).body.code).toBe('QUERY_HISTORY_NOT_SUPPORTED');
      expect((await api(admin, 'get', `/connections/${postgres}/query-history`).expect(200)).body.data).toMatchObject({ supported: false, access: 'not_supported' });
      expect((await api(admin, 'get', `/catalog/usage?connectionId=${postgres}`).expect(200)).body.data.status).toBe('not_supported');
      await api(admin, 'get', `/connections/${randomUUID()}/query-history`).expect(404);
      await api(admin, 'put', `/connections/${randomUUID()}/query-history`, ON).expect(404);
      await api(admin, 'get', `/catalog/usage?connectionId=${randomUUID()}`).expect(404);

      for (const bad of [
        { ...ON, days: 6 },
        { ...ON, days: 366 },
        { ...ON, days: 7.5 },
        { ...ON, excludeLogins: Array.from({ length: 101 }, (_, i) => `login${i}`) },
        { ...ON, excludeLogins: ['x'.repeat(257)] },
        { ...ON, excludeLogins: ['  '] },
        { ...ON, excludeLogins: ['a\u0000b'] },
        { ...ON, extra: 1 },
        { enabled: true, days: 30 },
      ]) {
        await api(admin, 'put', settings(), bad).expect(400);
      }
      await api(admin, 'get', `${usage()}&days=6`).expect(400);
      await api(admin, 'get', '/catalog/usage?connectionId=nope').expect(400);
      expect(await db.connectionQueryHistory.count()).toBe(0);
      expect(warehouse.sent.filter((s) => /QUERY_TEXT/.test(s.sql))).toEqual([]);
    });

    it('says what is missing, and answers 200 when the source does not answer', async () => {
      warehouse.noGrant = true;
      expect((await api(admin, 'get', settings()).expect(200)).body.data).toMatchObject({
        access: 'needs_permission',
        grantSql: expect.stringContaining('GOVERNANCE_VIEWER TO ROLE KNECTA_ROLE'),
        summary: null,
      });

      warehouse.noGrant = false;
      warehouse.down = true;
      expect((await api(admin, 'get', settings()).expect(200)).body.data).toMatchObject({ access: 'unknown', windowDays: null, grantSql: null, summary: null });
    });

    it('is switched on with logins left out, audited without their names, and counted once', async () => {
      warehouse.past = [
        past(180 * MIN, 'MARA_QUIROS', `select o.id, 'zzTextMark' from orders o join SALES.CRM."Clients" c on c.id = o.c`, S),
        past(240 * MIN, 'TOMAS_SOLIS', 'with t as (select * from orders) select * from t', S),
        past(240 * MIN, 'KNECTA_READER', 'select * from own_login', S),
        past(240 * MIN, LEFT_OUT, 'select * from excluded', S),
        past(240 * MIN, 'TOMAS_SOLIS', 'select * from tagged', { ...S, tag: 'knecta' }),
      ];

      const on = (await api(admin, 'put', settings(), { ...ON, excludeLogins: ['etl_noche', LEFT_OUT] }).expect(200)).body.data;

      expect(on).toMatchObject({ access: 'yes', enabled: true, days: 30, windowDays: 365, summary: { queries: 2, people: 2, days: 30 }, excludeLogins: [LEFT_OUT] });
      const before = warehouse.sent.length;
      expect((await api(viewer, 'get', settings()).expect(200)).body.data).toMatchObject({ excludeLogins: null, summary: { queries: 2 } });
      // Both answers of the data source are kept in memory
      expect(warehouse.sent.length).toBe(before);
      expect((await db.auditEvent.findMany({ where: { action: 'connection.query_history_changed' } })).map((a) => [a.targetId, a.meta])).toEqual([
        [snowflake, { connectionId: snowflake, enabled: true, days: 30, excludedLogins: 1 }],
      ]);
    });

    it('lists the queried tables from one read, writes nothing and allows ten requests a minute', async () => {
      // Every table but the request counters, where a limited request is counted (#1406)
      const stored = async () => ({ ...(await dump()), rate_limit_windows: undefined });
      const rows = await stored();

      const used = (await api(viewer, 'get', usage()).expect(200)).body.data;

      expect(used).toEqual({
        status: 'ok', days: 30, truncated: false,
        tables: [
          { database: 'SALES', schema: 'PUBLIC', table: 'ORDERS', queries: 2, people: 2 },
          { database: 'SALES', schema: 'CRM', table: 'Clients', queries: 1, people: 1 },
        ],
      });
      expect(textReads().map((s) => s.binds)).toEqual([[LEFT_OUT, 'KNECTA_READER']]);
      // The viewer has asked once: nine more are allowed
      for (let i = 0; i < 9; i++) await api(viewer, 'get', usage()).expect(200);
      expect((await api(viewer, 'get', usage()).expect(429)).body).toMatchObject({ code: 'TOO_MANY_REQUESTS' });
      expect(textReads()).toHaveLength(1);
      expect(await stored()).toEqual(rows);
    });

    it('can be switched off while the system has it off, and then tells nothing', async () => {
      await system({ enabled: false });
      expect((await api(admin, 'get', usage()).expect(200)).body.data.status).toBe('off');
      expect((await api(admin, 'put', settings(), { ...ON, enabled: false }).expect(200)).body.data).toMatchObject({ enabled: false, available: false });
      await system({ enabled: true });
      expect((await api(admin, 'get', usage()).expect(200)).body.data.status).toBe('off');
      expect((await api(admin, 'get', settings()).expect(200)).body.data).toMatchObject({ enabled: false, access: 'yes', summary: null });
      expect(warehouse.sent.filter((s) => /QUERY_TEXT|COUNT\(/.test(s.sql))).toEqual([]);
      await system({ enabled: false });
    });
  });

  describe('a generation run', () => {
    const prompts: string[] = [];
    const events: object[] = [];
    let modelId: string;
    const restore: Array<() => void> = [];
    /** Runs once, at the first call of the chat model: after the history was read. */
    let onModel: null | (() => Promise<unknown>) = null;
    /** What a run gets from its server; the first one is the application. */
    type Server = { store: unknown; history: unknown };
    let second: Server & { db: PrismaClient };

    /** Describes what it is shown and finds nothing else. */
    const llm = () => ({
      invoke: async () => ({ content: 'OK' }),
      withStructuredOutput: (_: unknown, options?: { name?: string }) => ({
        invoke: async (messages: Array<{ content: unknown }>) => {
          const prompt = messages.map((m) => String(m.content)).join('\n');
          prompts.push(prompt);
          const before = onModel;
          onModel = null;
          await before?.();
          const raw = { content: '', usage_metadata: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } };
          if (options?.name === 'describe_dataset') {
            const table = /Table: (?:[\w]+\.)?"?(\w+)/.exec(prompt)![1];
            const columns = prompt.slice(prompt.indexOf('## Column evidence'), prompt.indexOf('## Rules'));
            return {
              raw,
              parsed: {
                dataset: { name: table, label: table, description: table, synonyms: [], instructions: null },
                fields: [...columns.matchAll(/^\{"name":"([^"]+)"/gm)].map(([, name]) => ({ name, label: name, description: name, is_time: false, synonyms: [] })),
              },
            };
          }
          const answers: Record<string, unknown> = {
            verify_model: { findings: [] },
            repair_model: { edits: [] },
            suggest_domains: { domains: [], unassigned: ['pedidos', 'clientes'] },
            propose_metrics: { metrics: [] },
          };
          const parsed = answers[options?.name ?? ''] ?? { selected_candidate_ids: [], proposed_relationships: [], relationships: [], model_metrics: [], model_ai_context: { instructions: 'x', synonyms: [] } };
          return { parsed, raw };
        },
      }),
    });

    async function execute(runId: string, { evidence = {}, signal, server }: { evidence?: object; signal?: AbortSignal; server?: Server } = {}) {
      const { AgentService } = require('../../src/semantic-models/agent/agent.service');
      const { NO_PROGRESS } = require('../../src/semantic-models/agent/run-progress');
      const { selectionOfRun } = require('../../src/semantic-models/sources/run-selection');
      const { loadRegenerationContext } = require('../../src/semantic-models/regeneration/load-context');
      const get = (path: string, name: string) => real.module.get(require(`../../src/${path}`)[name], { strict: false });
      const agent = new AgentService(
        get('discovery/discovery.service', 'DiscoveryService') as never,
        get('prisma/prisma.service', 'PrismaService') as never,
        { getDefaultProvider: async () => 'openai', modelFacts: async () => [], getSemanticModelPhaseModels: async () => ({ models: llm(), info: {} }) } as never,
        { getSettings: async () => ({ semanticModel: { evidence } }) } as never,
        { getSpecText: async () => '' } as never,
        undefined,
        (server?.store ?? get('semantic-models/evidence/evidence-store', 'EvidenceStore')) as never,
        get('semantic-models/context/run-context.service', 'RunContextService') as never,
        (server?.history ?? get('semantic-models/evidence/run-history.service', 'RunHistoryService')) as never,
      );
      const run = await db.semanticModelRun.findUniqueOrThrow({ where: { id: runId } });
      const regeneration = run.semanticModelId ? await loadRegenerationContext(db, run) : null;
      const { graph, initialState } = await agent.createAgentGraph(
        selectionOfRun(run), admin.id!, runId, NO_PROGRESS, (e: object) => events.push(e), undefined, run.name!, undefined, regeneration,
      );
      await graph.invoke(initialState, { signal });
      const ended = await db.semanticModelRun.findUniqueOrThrow({ where: { id: runId } });
      if (ended.status !== 'completed') throw new Error(`${ended.status} ${ended.errorMessage}`);
      return ended;
    }

    const draftOf = async (name: string, queryHistory: Record<string, boolean>) =>
      (
        await api(admin, 'post', '/semantic-models/drafts', {
          name,
          connectionIds: [postgres],
          selection: ['pedidos', 'clientes'].map((table) => ({ connectionId: postgres, database: WDB, schema: 'public', table })),
          queryHistory,
        }).expect(201)
      ).body.data;

    /** A run of a draft, as the wizard starts it, without its background job. */
    const runOf = async (draftId: string): Promise<string> => {
      const { SemanticModelsService } = require('../../src/semantic-models/semantic-models.service');
      const { storedRuns } = require('../../src/semantic-models/runs/__tests__/helpers/stored-runs');
      const { ModelDraftsService } = require('../../src/semantic-models/model-drafts/model-drafts.service');
      const models = new SemanticModelsService(db, undefined, undefined, undefined, storedRuns(db));
      (models as any).drafts = real.module.get(ModelDraftsService, { strict: false });
      return (await models.createRun({ draftId }, admin)).id;
    };
    const create = async (name: string, choice: Record<string, boolean>) => runOf((await draftOf(name, choice)).id);

    const regenerate = async (datasets: string[], body?: object): Promise<string> => {
      const { SemanticModelRegenerationService } = require('../../src/semantic-models/regeneration/regeneration.service');
      const { SemanticModelsService } = require('../../src/semantic-models/semantic-models.service');
      const { GenerationContextService } = require('../../src/semantic-models/context/generation-context.service');
      const { DiscoveryService } = require('../../src/discovery/discovery.service');
      const { createRegenerationRunSchema } = require('../../src/semantic-models/dto/create-regeneration-run.dto');
      const { storedRuns } = require('../../src/semantic-models/runs/__tests__/helpers/stored-runs');
      const service = new SemanticModelRegenerationService(db, new DiscoveryService(db), new SemanticModelsService(db), new GenerationContextService(db), storedRuns(db));
      return (await service.createRun(modelId, createRegenerationRunSchema.parse(body ?? { scope: 'datasets', datasets }), admin)).id;
    };

    const historyOf = (run: any) => run.report.evidence?.sources.find((s: any) => s.sourceKind === 'query_history');
    const watermarks = () => db.semanticModelHistoryWatermark.findMany({ where: { semanticModelId: modelId } });
    const claims = (kind?: string): Promise<any[]> =>
      db.semanticModelEvidenceClaim.findMany({ where: { semanticModelId: modelId, sourceKind: 'query_history', ...(kind ? { kind: kind as never } : {}) }, orderBy: { id: 'asc' } });
    const join = (n: number) =>
      `SELECT p.id, 'zzTextMark${n}' FROM pedidos p JOIN clientes c ON c.codigo = p.cliente WHERE p.canal = 'zzTextMarkSeguro' AND p.urgente IS TRUE AND c.email = 'zzTextMark persona'`;

    beforeAll(async () => {
      // The tables are read from PostgreSQL; the history of that connection through the Snowflake driver over the fake SDK
      const { PostgreSQLDriver } = require('../../src/connections/drivers/postgresql.driver');
      const { SnowflakeDriver } = require('../../src/connections/drivers/snowflake.driver');
      const driver = new SnowflakeDriver();
      const proto = PostgreSQLDriver.prototype as Record<string, unknown>;
      const asSnowflake = (p: object) => ({ ...p, username: 'knecta_reader', options: { account: 'acme' } });
      for (const method of ['queryHistoryAccess', 'countQueryHistory', 'readQueryHistory'] as const) {
        proto[method] = (p: object, ...rest: unknown[]) => driver[method](asSnowflake(p), ...rest);
        restore.push(() => delete proto[method]);
      }
      const { EvidenceStore } = require('../../src/semantic-models/evidence/evidence-store');
      const { RunHistoryService } = require('../../src/semantic-models/evidence/run-history.service');
      const { SystemSettingsService } = require('../../src/settings/system-settings/system-settings.service');
      const other = prismaFor(DB);
      const store = new EvidenceStore(other);
      second = { db: other, store, history: new RunHistoryService(other, store, new SystemSettingsService(other)) };
      await db.connectionQueryHistory.create({ data: { connectionId: postgres, enabled: true, days: 30, excludeLogins: [LEFT_OUT] } });
      warehouse.past = [
        past(DAY, 'MARA_QUIROS', join(1)),
        past(2 * DAY, 'TOMAS_SOLIS', join(2)),
        past(3 * DAY, 'TOMAS_SOLIS', `SELECT SUM(CASE WHEN p.urgente IS TRUE THEN p.monto END) AS ventas FROM pedidos p JOIN pagos g ON g.pedido = p.id WHERE p.canal IN ('zzTextMarkA', 'zzTextMarkB')`),
        past(30 * MIN, 'MARA_QUIROS', join(3)), // too new to be read yet
        past(DAY, LEFT_OUT, join(4)),
        past(40 * DAY, 'MARA_QUIROS', join(5)), // before the window
        past(DAY, 'KNECTA_READER', join(6)),
        past(DAY, 'MARA_QUIROS', join(7), { tag: 'knecta' }),
        past(DAY, 'MARA_QUIROS', 'SELECT zzTextMark FROM (('),
        past(DAY, 'MARA_QUIROS', join(8) + ' '.repeat(50_001)),
      ];
    });
    afterAll(async () => {
      restore.forEach((undo) => undo());
      await second?.db.$disconnect();
    });

    it('keeps the choice of a draft for the chosen connections only, and gives it to the run and its copy', async () => {
      const draft = await draftOf('Elecciones', { [postgres]: false, [randomUUID()]: true });
      expect(draft.queryHistory).toEqual({ [postgres]: false });
      expect((await api(admin, 'get', '/semantic-models/drafts').expect(200)).body.data.items[0]).not.toHaveProperty('queryHistory');
      expect((await api(admin, 'patch', `/semantic-models/drafts/${draft.id}`, { description: 'x' }).expect(200)).body.data.queryHistory).toEqual({ [postgres]: false });
      await api(admin, 'patch', `/semantic-models/drafts/${draft.id}`, { queryHistory: { [postgres]: 'no' } }).expect(400);

      const runId = await runOf(draft.id);
      expect((await db.semanticModelRun.findUniqueOrThrow({ where: { id: runId } })).queryHistory).toEqual({ [postgres]: false });
      await db.semanticModelRun.update({ where: { id: runId }, data: { status: 'cancelled' } });
      const copy = (await api(admin, 'post', '/semantic-models/drafts', { fromRunId: runId }).expect(201)).body.data;
      expect(copy.queryHistory).toEqual({ [postgres]: false });
      expect((await api(admin, 'patch', `/semantic-models/drafts/${copy.id}`, { connectionIds: [], selection: [] }).expect(200)).body.data.queryHistory).toEqual({});
    });

    it('reads nothing with the system switch off, nor for a run that leaves the connection out', async () => {
      const off = await execute(await create('Apagado', {}));
      expect(historyOf(off)).toBeUndefined();
      await system({ enabled: true });

      const out = await execute(await create('Sin historia', { [postgres]: false }));
      expect(historyOf(out)).toBeUndefined();
      expect(warehouse.sent).toEqual([]);
    });

    it('reads once, and stores the claims and the end of what was read with the model', async () => {
      const run = await execute(await create('Ventas', { [postgres]: true }));
      modelId = run.semanticModelId!;

      expect(historyOf(run)).toMatchObject({ status: 'read', code: null, read: 5, parsed: 3, failed: { parse_failed: 1, too_long: 1 }, leftOut: 0, people: 2 });
      expect((await claims('join'))[0]).toMatchObject({ statements: 2, fingerprints: 1, logins: 2 });
      // Each table says that people query it, and how often (#1348)
      const pedidos = await db.semanticModelElement.findFirstOrThrow({ where: { semanticModelId: modelId, kind: 'dataset', key: 'pedidos' } });
      expect(pedidos.provenance).toEqual(expect.arrayContaining([{ kind: 'query_history', statements: 3, fingerprints: 2, lastSeen: expect.any(String) }]));
      // No value of a statement is kept, also not one that a view or a file may show
      const filters = (await claims())
        .filter((c) => c.kind === 'filter' || c.kind === 'expression')
        .map((c) => [c.subject.tables.flatMap((t: any) => t.columns).join(), c.expression, (c.filters ?? []).map((f: any) => f.expression)]);
      expect(filters).toEqual(expect.arrayContaining([['canal', '= ?', []], ['canal', 'IN (?)', []], ['urgente', 'IS ?', []], ['email', '= ?', []]]));
      expect(filters.find((f) => /SUM/.test(f[1]))).toEqual([expect.any(String), 'SUM(CASE WHEN pedidos.urgente IS ? THEN pedidos.monto END)', ['IN (?)']]);
      // The same value in a view or a file is kept: so its absence above is the rule of the history
      const { compileVocabulary } = require('../../src/semantic-models/evidence/vocabulary');
      const { claimsOfStatement } = require('../../src/semantic-models/evidence/aggregate');
      const vocabulary = compileVocabulary({
        tables: [{ sourceKey: 'a', database: null, schema: 'public', name: 'pedidos', columns: [{ name: 'canal', isText: true, distinctCount: 2 }] }],
        denyPatterns: [],
        maxValuesPerField: 100,
      });
      const written = claimsOfStatement({ text: "SELECT 1 FROM pedidos p WHERE p.canal = 'zzTextMarkSeguro'", dialect: 'postgresql' }, vocabulary);
      expect(written.claims.find((c: any) => c.kind === 'filter').expression).toBe("= 'zzTextMarkSeguro'");

      const [watermark] = await watermarks();
      expect(Date.now() - watermark.readUntil.getTime()).toBeGreaterThan(119 * MIN);
      expect(historyOf(run).until).toBe(watermark.readUntil.toISOString());
      const summary = (await api(admin, 'get', `/semantic-models/${modelId}/evidence/summary`).expect(200)).body.data;
      expect(summary.sources.find((s: any) => s.sourceKind === 'query_history')).toMatchObject({ statementsRead: 5, connectionId: postgres, claims: { join: 1 } });
    });

    it('a second run reads only what is newer, a statement that came late included, each once', async () => {
      const [watermark] = await watermarks();
      const shift = 180 * MIN;
      // As if three hours went by since the first run
      await db.$executeRaw`UPDATE semantic_model_history_watermarks SET read_until = read_until - make_interval(hours => 3) WHERE semantic_model_id = ${modelId}::uuid`;
      warehouse.past.push(
        { ...past(0, 'MARA_QUIROS', join(9)), endedAt: watermark.readUntil.getTime() - shift + 1 },
        { ...past(0, 'MARA_QUIROS', join(10)), endedAt: watermark.readUntil.getTime() - shift - 1 },
      );

      const run = await execute(await regenerate(['pedidos']));
      expect(historyOf(run)).toMatchObject({ status: 'read', read: 1 });
      expect((await claims('join'))[0]).toMatchObject({ statements: 3, fingerprints: 1, logins: 2 });

      const again = await execute(await regenerate(['pedidos']));
      expect(historyOf(again)).toMatchObject({ read: 0 });
      expect((await claims('join'))[0].statements).toBe(3);
    });

    it('a missing permission, a source that is down and a read that breaks change nothing and fail no run', async () => {
      const [watermark] = await watermarks();
      const unchanged = async (run: any, code: string) => {
        expect(run.status).toBe('completed');
        expect(historyOf(run)).toMatchObject({ status: 'failed', code });
        expect((await watermarks())[0].readUntil).toEqual(watermark.readUntil);
        expect((await claims('join'))[0].statements).toBe(3);
      };

      for (const [change, code] of [[{ noGrant: true }, 'permission_denied'], [{ down: true }, 'connection_failed']] as const) {
        const runId = await regenerate(['pedidos']);
        Object.assign(warehouse, change);
        await unchanged(await execute(runId), code);
        warehouse.reset();
      }
      // Changed settings: everything is read again, and the read breaks after two rows
      await db.connectionQueryHistory.update({ where: { connectionId: postgres }, data: { days: 29 } });
      const runId = await regenerate(['pedidos']);
      warehouse.breakAfter = 2;
      await unchanged(await execute(runId), 'connection_failed');
    });

    it('reads everything again after the settings changed, up to the limit of statements', async () => {
      const limited = { queryHistory: { enabled: true, maxStatements: 1000 } };
      expect(historyOf(await execute(await regenerate(['pedidos']), { evidence: limited })).read).toBe(7);

      warehouse.past.push(...Array.from({ length: 1500 }, (_, i) => past(5 * DAY + i, 'TOMAS_SOLIS', 'SELECT count(*) FROM clientes')));
      await db.connectionQueryHistory.update({ where: { connectionId: postgres }, data: { days: 28 } });
      const cut = await execute(await regenerate(['pedidos']), { evidence: limited });
      expect(historyOf(cut)).toMatchObject({ status: 'partial', code: null, read: 1000, leftOut: 507 });
    });

    it('a table that is new in the model gets the older statements about it, and the others are not counted again', async () => {
      await db.connectionQueryHistory.update({ where: { connectionId: postgres }, data: { days: 27 } });
      await execute(await regenerate(['pedidos']));
      const before = await claims('join');
      expect(before).toHaveLength(1);

      await execute(await regenerate([], { scope: 'new_tables', tables: ['public.pagos'] }));

      const after = await claims('join');
      expect(after).toHaveLength(2);
      expect(after.find((c) => JSON.stringify(c.subject).includes('pagos'))).toMatchObject({ statements: 1, logins: 1 });
      expect(after.find((c) => !JSON.stringify(c.subject).includes('pagos')).statements).toBe(before[0].statements);
    });

    it('a stopped run, a run that stored in between and settings changed meanwhile never leave a wrong end', async () => {
      const shape = async () => JSON.stringify((await claims()).map((c) => [c.kind, c.statements]).sort());
      const [first] = await watermarks();
      const was = await shape();
      await db.semanticModelHistoryWatermark.updateMany({ where: { semanticModelId: modelId }, data: { readUntil: new Date(first.readUntil.getTime() - 5 * DAY) } });
      const [behind] = await watermarks();

      const stop = new AbortController();
      const stopped = await regenerate(['pedidos']);
      warehouse.onRead = async () => stop.abort(new Error('stopped'));
      await expect(execute(stopped, { signal: stop.signal })).rejects.toThrow();
      expect((await watermarks())[0].readUntil).toEqual(behind.readUntil);
      expect(await shape()).toBe(was);
      await db.semanticModelRun.updateMany({ where: { id: stopped }, data: { status: 'cancelled' } });

      const other = new Date(behind.readUntil.getTime() + 1234);
      const second = await regenerate(['pedidos']);
      warehouse.onRead = async () => {
        await db.semanticModelHistoryWatermark.updateMany({ where: { semanticModelId: modelId }, data: { readUntil: other } });
      };
      await execute(second);
      expect((await watermarks())[0].readUntil).toEqual(other);
      expect(await shape()).toBe(was);

      const third = await regenerate(['pedidos']);
      warehouse.onRead = async () => {
        await db.connectionQueryHistory.update({ where: { connectionId: postgres }, data: { days: 26 } });
      };
      expect(historyOf(await execute(third))).toMatchObject({ status: 'skipped', code: 'settings_changed', read: 0 });
      expect((await watermarks())[0].readUntil).toEqual(other);
      expect(await shape()).toBe(was);

      // After the read, while the run goes on: the claims are the model's, and the next run reads everything
      const fourth = await regenerate(['pedidos']);
      onModel = () => db.connectionQueryHistory.update({ where: { connectionId: postgres }, data: { days: 25 } });
      expect(historyOf(await execute(fourth))).toMatchObject({ code: null });
      expect(await watermarks()).toEqual([]);
      await execute(await regenerate(['pedidos']));
      const { updatedAt } = await db.connectionQueryHistory.findUniqueOrThrow({ where: { connectionId: postgres } });
      expect(await watermarks()).toEqual([expect.objectContaining({ settingsAt: updatedAt, windowDays: 25, tables: expect.arrayContaining([expect.stringContaining('pagos')]) })]);
    });

    describe('with two servers', () => {
      const joinOf = async (table: string) => (await claims('join')).find((c) => JSON.stringify(c.subject).includes(`"${table}"`));
      const leaveOut = (excludeLogins: string[]) => second.db.connectionQueryHistory.update({ where: { connectionId: postgres }, data: { excludeLogins } });

      it('counts a login no more that is left out on one, although the clock of the other is ahead', async () => {
        const before = await joinOf('clientes');
        warehouse.past.push(past(DAY, LEFT_OUT_LATER, join(11)));
        await second.db.connectionQueryHistory.update({ where: { connectionId: postgres }, data: { days: 24 } });
        await execute(await regenerate(['pedidos']));
        expect(await joinOf('clientes')).toMatchObject({ statements: before.statements + 1, logins: before.logins + 1 });
        // The first server, ten minutes ahead, stored this
        await db.$executeRaw`UPDATE semantic_model_history_watermarks SET updated_at = now() + interval '10 minutes' WHERE semantic_model_id = ${modelId}::uuid`;

        const { updatedAt } = await leaveOut([LEFT_OUT, LEFT_OUT_LATER]);
        expect(updatedAt.getTime()).toBeLessThan((await watermarks())[0].updatedAt.getTime());
        await execute(await regenerate(['pedidos']), { server: second });

        expect(await joinOf('clientes')).toMatchObject({ statements: before.statements, logins: before.logins });
        expect((await watermarks())[0].settingsAt).toEqual(updatedAt);
      });

      it('reads the older statements about a table that the other added, although its clock is behind', async () => {
        warehouse.past.push(past(2 * DAY, 'TOMAS_SOLIS', 'SELECT e.id FROM envios e JOIN pedidos p ON p.id = e.pedido'));
        const added = await regenerate([], { scope: 'new_tables', tables: ['public.envios'] });
        await db.semanticModelRun.update({ where: { id: added }, data: { queryHistory: { [postgres]: false } } });
        expect(historyOf(await execute(added))).toBeUndefined();
        await db.$executeRaw`UPDATE semantic_model_elements SET created_at = created_at - interval '10 minutes' WHERE semantic_model_id = ${modelId}::uuid AND key = 'envios'`;
        expect(await joinOf('envios')).toBeUndefined();
        const before = await joinOf('clientes');

        await execute(await regenerate(['pedidos']), { server: second });

        expect(await joinOf('envios')).toMatchObject({ statements: 1, logins: 1 });
        expect((await joinOf('clientes')).statements).toBe(before.statements);
      });

      it.each([
        ['a login is left out', () => leaveOut([LEFT_OUT, LEFT_OUT_LATER, 'nadie'])],
        ['the connection is switched off', () => second.db.connectionQueryHistory.update({ where: { connectionId: postgres }, data: { enabled: false } })],
        ['the system is switched off', () => system({ enabled: false })],
      ] as Array<[string, () => Promise<unknown>]>)('throws a read away when %s on the other during it', async (what, change) => {
        const [watermark] = await watermarks();
        const stored = await claims();
        const reads = textReads().length;
        const runId = await regenerate(['pedidos']);
        warehouse.onRead = async () => void (await change());

        const run = await execute(runId, { server: second });

        expect(textReads().length).toBe(reads + 1);
        expect(historyOf(run)).toMatchObject({ status: 'skipped', code: 'settings_changed', read: 0 });
        expect(await watermarks()).toEqual([watermark]);
        expect(await claims()).toEqual(stored);
        // The next run follows what holds now
        expect(historyOf(await execute(await regenerate(['pedidos'])))?.status).toBe(what.endsWith('switched off') ? undefined : 'read');

        await system({ enabled: true });
        await db.connectionQueryHistory.update({ where: { connectionId: postgres }, data: { enabled: true } });
        await execute(await regenerate(['pedidos']));
      });
    });

    it('keeps no statement text, login or value in any table, log, event or prompt', async () => {
      const rows = await dump();

      expect(rows['semantic_model_evidence_claims']).toBeTruthy();
      expect(rows['semantic_model_evidence_reads']).toContain('query_history');
      expect(rows['semantic_model_runs']).toContain('query_history'); // the report
      expect(rows['llm_traces']).toBeDefined();
      expect(rows['audit_events']).toContain('connection.query_history_changed');
      expect(Object.entries(rows).filter(([, text]) => MARK.test(text)).map(([table]) => table)).toEqual([]);
      // The logins a person typed are in the settings of the connection and nowhere else
      const leftOut = new RegExp(`${LEFT_OUT}|${LEFT_OUT_LATER}`, 'i');
      expect(Object.entries(rows).filter(([, text]) => leftOut.test(text)).map(([table]) => table)).toEqual(['connection_query_history']);
      expect(real.output.text.length).toBeGreaterThan(1000);
      expect(real.output.text).not.toMatch(MARK);
      expect(real.output.text).not.toMatch(leftOut);
      expect(prompts.length).toBeGreaterThan(5);
      expect(events.length).toBeGreaterThan(0);
      expect(JSON.stringify([events, prompts])).not.toMatch(MARK);
      expect(warehouse.open).toBe(0);
    });
  });
});
