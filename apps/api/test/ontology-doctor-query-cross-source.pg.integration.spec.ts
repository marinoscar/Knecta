/**
 * #676 (epic #666): a dataset whose query reads two connections, end to end
 * through the real HTTP API. The application database is real, and so are the
 * two source warehouses: two PostgreSQL databases, each its own connection.
 * The query runs in DuckDB, over rows read one table at a time.
 *
 * `order_customers` joins `orders` of the connection `shop` with `customers`
 * of the connection `crm`. `notes_both` reads a table of the same name on each
 * connection. The Ontology Doctor's quick check-up and full examination, their
 * export, the guard of the Data Agent, and every route of the semantic model
 * that reads a dataset: none may crash, and none may take one connection for
 * the dataset.
 *
 * Not here: the graph (no Neo4j; `graph-payload.query-dataset.spec.ts` and
 * `cross-source-query-dataset.spec.ts` cover it with stand-ins). No model call.
 *
 * Opt-in: runs only with ONTOLOGY_DOCTOR_IT=1 (see ./helpers/doctor-pg.helper).
 */
import { randomBytes } from 'crypto';
import request from 'supertest';
import type { Client } from 'pg';
import { bootRealApp, seedDatabase, useEnvironment, type RealApp } from './helpers/auth-pg.helper';
import { createFreshDatabase, describeDoctorPg, dropDatabase, migrateDatabase, openClient, pgSettings } from './helpers/doctor-pg.helper';
import { fakeGraphFence } from './helpers/graph-fence';
import { fakeGraphStore } from './helpers/neo-graph-load.fake';

const DB = `od_676_cross_${process.pid}`;
const CRM = `${DB}_crm`;
const S = 's676';
/** In the stored queries and in a row of each warehouse: neither may reach a finding, log, audit row or response. */
const MARKER = 'zzmarker_676_query';
const VALUE = 'zzvalue_676_Lucia';

const QUERY = `SELECT o.order_id, o.customer_id, o.total, c.segment
  FROM shop.${S}.orders o
  JOIN crm.${S}.customers c ON c.customer_id = o.customer_id
  WHERE c.segment <> '${MARKER}'`;
const NOTES_QUERY = `SELECT a.id, b.body FROM shop.${S}.notes a JOIN crm.${S}.notes b ON b.id = a.id WHERE b.body <> '${MARKER}'`;

const SHOP = [
  `DROP SCHEMA IF EXISTS ${S} CASCADE`,
  `CREATE SCHEMA ${S}`,
  `CREATE TABLE ${S}.orders (order_id integer PRIMARY KEY, customer_id integer NOT NULL, total numeric NOT NULL, status text NOT NULL)`,
  `INSERT INTO ${S}.orders SELECT g, 1003 + 7 * (g % 40), g * 1.5, CASE WHEN g % 2 = 0 THEN 'open' ELSE 'closed' END FROM generate_series(1, 80) g`,
  `CREATE TABLE ${S}.notes (id integer PRIMARY KEY, body text NOT NULL)`,
  `INSERT INTO ${S}.notes SELECT g, 'note ' || g FROM generate_series(1, 20) g`,
];
const CRM_TABLES = [
  `DROP SCHEMA IF EXISTS ${S} CASCADE`,
  `CREATE SCHEMA ${S}`,
  `CREATE TABLE ${S}.customers (customer_id integer PRIMARY KEY, name text NOT NULL, segment text NOT NULL)`,
  `INSERT INTO ${S}.customers SELECT 996 + 7 * g, CASE WHEN g = 1 THEN '${VALUE}' ELSE 'customer ' || g END, CASE WHEN g % 2 = 0 THEN 'retail' ELSE 'wholesale' END FROM generate_series(1, 40) g`,
  `CREATE TABLE ${S}.notes (id integer PRIMARY KEY, body text NOT NULL)`,
  `INSERT INTO ${S}.notes SELECT g, 'body ' || g FROM generate_series(1, 20) g`,
];

describeDoctorPg('A dataset whose query reads two connections, through the real application (#676)', () => {
  jest.setTimeout(240_000);

  let real: RealApp;
  let shop: Client;
  let crm: Client;
  let prisma: any;
  let runs: any;
  let admin: string;
  let adminId: string;
  let shopConnection: string;
  let crmConnection: string;
  let ontologyId: string;
  let modelId: string;
  const responses: string[] = [];
  const openAiKey = process.env.OPENAI_API_KEY;

  const http = () => request(real.app.getHttpServer());
  const auth = (r: request.Test) => r.set('Authorization', `Bearer ${admin}`);
  const provider = <T = any>(path: string, name: string): T => real.module.get(require(path)[name]);
  const seen = (res: request.Response) => {
    responses.push(res.text ?? JSON.stringify(res.body));
    return res;
  };
  const get = async (path: string) => seen(await auth(http().get(`/api${path}`)));
  const send = async (method: 'post' | 'put' | 'patch', path: string, body: unknown, ifMatch?: number) => {
    const r = auth(http()[method](`/api${path}`)).send(body as object);
    return seen(await (ifMatch === undefined ? r : r.set('If-Match', String(ifMatch))));
  };
  const model = async () => prisma.semanticModel.findUniqueOrThrow({ where: { id: modelId } });
  const version = async (): Promise<number> => (await model()).modelVersion;
  const datasetOf = async (name: string) => (await model()).model.semantic_model[0].datasets.find((d: any) => d.name === name);
  const sm = (path = '') => `/semantic-models/${modelId}${path}`;

  const field = (name: string, dataType: string) => {
    const { setKnectaValues } = require('../src/semantic-models/agent/osi/knecta-extensions');
    const f: any = { name, expression: { dialects: [{ dialect: 'ANSI_SQL', expression: name }] } };
    setKnectaValues(f, { data_type: dataType });
    return f;
  };

  /** The model with its table datasets only; the two query datasets are added through the route, once. */
  function tablesOnly() {
    const { setSourceKey } = require('../src/semantic-models/sources/dataset-source');
    const orders: any = { name: 'orders', source: `${DB}.${S}.orders`, primary_key: ['order_id'], fields: [field('order_id', 'integer'), field('customer_id', 'integer'), field('total', 'numeric'), field('status', 'text')] };
    setSourceKey(orders, 'shop');
    const customers: any = { name: 'customers', source: `${CRM}.${S}.customers`, primary_key: ['customer_id'], fields: [field('customer_id', 'integer'), field('name', 'text'), field('segment', 'text')] };
    setSourceKey(customers, 'crm');
    return { version: '0.1.1', semantic_model: [{ name: 'shop', datasets: [orders, customers], relationships: [] as any[], metrics: [] as any[] }] };
  }
  /** As stored by `POST elements/from-query` for both datasets, with a relationship and a metric over one of them. */
  let stored: any;
  const document = () => JSON.parse(JSON.stringify(stored));

  async function createModel(doc: unknown) {
    const { hashSemanticModel } = require('../src/semantic-models/utils/semantic-model-hash');
    await prisma.ontology.deleteMany();
    await prisma.semanticModel.deleteMany();
    modelId = (
      await prisma.semanticModel.create({
        data: {
          name: 'shop',
          connectionId: shopConnection,
          databaseName: DB,
          sources: {
            create: [
              { key: 'shop', connectionId: shopConnection, databaseName: DB, position: 0 },
              { key: 'crm', connectionId: crmConnection, databaseName: CRM, position: 1 },
            ],
          },
          status: 'ready',
          model: doc as object,
          createdByUserId: adminId,
        },
      })
    ).id;
    ontologyId = (
      await prisma.ontology.create({ data: { name: 'shop', semanticModelId: modelId, status: 'ready', sourceModelHash: hashSemanticModel(doc), createdByUserId: adminId } })
    ).id;
  }

  async function examine(tier: 'quick' | 'full') {
    const res = await send('post', `/ontologies/${ontologyId}/doctor/runs`, { tier });
    expect([res.status, res.body.data?.status]).toEqual([202, 'queued']);
    const id: string = res.body.data.runId;
    await runs.waitForIdle(id);
    const run = (await get(`/ontologies/${ontologyId}/doctor/runs/${id}`)).body.data;
    expect([run.status, run.errorCode, run.tier]).toEqual(['completed', null, tier]);
    const rows: any[] = await prisma.ontologyDoctorFinding.findMany({ where: { runId: id }, orderBy: { fingerprint: 'asc' } });
    const exported = await get(`/ontologies/${ontologyId}/doctor/runs/${id}/export?format=json`);
    expect(exported.status).toBe(200);
    const markdown = await get(`/ontologies/${ontologyId}/doctor/runs/${id}/export?format=md`);
    expect(markdown.status).toBe(200);
    return {
      id,
      run,
      rows,
      exported: JSON.parse(exported.text),
      markdown: markdown.text as string,
      find: (code: string) => rows.filter((f) => f.code === code),
      lines: () => rows.map((f) => `${f.code} ${f.severity} ${f.subject.key}${f.causedBy ? ' (folded)' : ''}`).sort(),
    };
  }

  /** Nothing of a query or of a row in what was stored, served, audited or logged. */
  async function expectNoLeak() {
    const stored = JSON.stringify([await prisma.ontologyDoctorFinding.findMany(), await prisma.ontologyDoctorRun.findMany(), await prisma.auditEvent.findMany()]);
    for (const [where, text] of Object.entries({ stored, logged: real.output.text })) {
      for (const secret of [MARKER, VALUE]) expect({ where, secret, found: text.includes(secret) }).toEqual({ where, secret, found: false });
      expect({ where, sql: text.match(/SELECT o\.order_id|JOIN crm\.|does not exist|zzquestion_676/)?.[0] }).toEqual({ where, sql: undefined });
    }
  }

  beforeAll(async () => {
    await createFreshDatabase(DB);
    await createFreshDatabase(CRM);
    migrateDatabase(DB);
    seedDatabase(DB);
    // A run starts only with a provider (#1370); the application reads the key when it starts
    useEnvironment(DB, { OPENAI_API_KEY: randomBytes(32).toString('base64') });
    shop = await openClient(DB);
    crm = await openClient(CRM);
    real = await bootRealApp();
    // No model is called: the run of the regeneration ends at its first step
    jest.spyOn(provider<any>('../src/semantic-models/agent/agent.service', 'AgentService'), 'createAgentGraph').mockRejectedValue(new Error('stop here'));
    // The key is for the provider check only: embeddings stay as without a key, and none is sent anywhere
    const embeddings = provider<any>('../src/embedding/embedding.service', 'EmbeddingService');
    jest.spyOn(embeddings, 'getEnabledProviders').mockReturnValue([]);
    jest.spyOn(embeddings, 'getProvider').mockImplementation(() => {
      throw new Error('OpenAI API key not configured');
    });
    const { ConsoleLogger, Logger } = require('@nestjs/common');
    Logger.overrideLogger(new ConsoleLogger());
    prisma = provider('../src/prisma/prisma.service', 'PrismaService');
    runs = provider('../src/ontologies/doctor/doctor-run.service', 'DoctorRunService');

    const role = await prisma.role.findUnique({ where: { name: 'admin' } });
    const user = await prisma.user.create({
      data: { email: 'lucia@example.com', displayName: 'Lucía Fernández', userRoles: { create: { roleId: role.id } } },
      include: { userRoles: { include: { role: true } } },
    });
    adminId = user.id;
    admin = (await provider('../src/auth/auth.service', 'AuthService').generateTokens(user)).accessToken;

    const { encrypt, getEncryptionKey } = require('../src/common/utils/encryption.util');
    const connection = async (name: string, databaseName: string): Promise<string> =>
      (
        await prisma.dataConnection.create({
          data: {
            name,
            dbType: 'postgresql',
            host: pgSettings.host,
            port: pgSettings.port,
            databaseName,
            username: pgSettings.user,
            encryptedCredential: encrypt(pgSettings.password, getEncryptionKey()),
            createdByUserId: adminId,
          },
        })
      ).id;
    shopConnection = await connection('shop', DB);
    crmConnection = await connection('crm', CRM);

    // The two query datasets, as a person adds them: tested, then stored with the columns of the result
    for (const statement of SHOP) await shop.query(statement);
    for (const statement of CRM_TABLES) await crm.query(statement);
    await createModel(tablesOnly());
    const joined = await send('post', sm('/elements/from-query'), { sql: QUERY, name: 'order_customers', sourceKeys: ['shop', 'crm'], primaryKey: ['order_id'] }, await version());
    expect([joined.status, joined.body.data?.check?.status]).toEqual([201, 'passed']);
    const notes = await send('post', sm('/elements/from-query'), { sql: NOTES_QUERY, name: 'notes_both', sourceKeys: ['shop', 'crm'], primaryKey: ['id'] }, await version());
    expect([notes.status, notes.body.data?.check?.status]).toEqual([201, 'passed']);
    stored = (await model()).model;
    stored.semantic_model[0].relationships = [{ name: 'joined_to_customers', from: 'order_customers', to: 'customers', from_columns: ['customer_id'], to_columns: ['customer_id'] }];
    stored.semantic_model[0].metrics = [{ name: 'Joined total', expression: { dialects: [{ dialect: 'ANSI_SQL', expression: 'SUM(order_customers.total) / COUNT(DISTINCT order_customers.customer_id)' }] } }];
  });

  beforeEach(async () => {
    for (const statement of SHOP) await shop.query(statement);
    for (const statement of CRM_TABLES) await crm.query(statement);
    await createModel(document());
    await prisma.auditEvent.deleteMany();
    responses.length = 0;
    await provider('../src/ontologies/doctor/doctor.controller', 'DoctorController').exportLimiter.reset();
  });

  afterEach(async () => {
    await runs.onModuleDestroy();
    // Nothing served holds a query or a row either, but for the routes that return the model itself
    for (const secret of [VALUE]) expect(responses.join('\n').includes(secret)).toBe(false);
  });

  afterAll(async () => {
    await real?.close();
    await shop?.end();
    await crm?.end();
    await dropDatabase(CRM);
    await dropDatabase(DB);
    if (openAiKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = openAiKey;
  });

  describe('the Ontology Doctor', () => {
    it('a healthy model: the quick check-up passes, and the full examination proves the key, the relationship, the metric and a verified query in DuckDB', async () => {
      const quick = await examine('quick');
      expect(quick.lines().filter((l) => !l.startsWith('new_table'))).toEqual([]);
      // Every layer was read: a dataset of no one connection leaves no gap
      expect(quick.run.layers.map((l: any) => [l.layer, l.status])).toEqual([['warehouse', 'ok'], ['semantic_model', 'ok'], ['business_ontology', 'ok'], ['verified_queries', 'ok']]);
      expect(quick.run.verdict).toBe('healthy');

      const verified = await prisma.dataAgentVerifiedQuery.create({
        data: { ontologyId, question: `zzquestion_676 ${MARKER}`, sql: 'SELECT segment, SUM(total) AS total FROM order_customers GROUP BY segment', status: 'active', createdByUserId: adminId },
      });
      const full = await examine('full');
      expect(full.lines().filter((l) => !l.startsWith('new_table'))).toEqual([]);
      expect(full.rows.map((f) => f.evidence?.reason)).not.toContain('query_dataset_not_supported_yet');
      expect(full.rows.filter((f) => f.subject.key === verified.id)).toEqual([]);
      // Its dry run in DuckDB judged the verified query: the gap of the catalog comparison is closed
      const layer = full.run.layers.find((l: any) => l.layer === 'verified_queries');
      expect([layer.status, layer.notes ?? []]).toEqual(['ok', []]);
      expect(full.run.layers.find((l: any) => l.layer === 'semantic_model').notes ?? []).toEqual([]);
      expect(full.run.verdict).toBe('healthy');
      await expectNoLeak();
      expect(responses.join('\n')).not.toContain(MARKER);
    });

    it('a key that repeats and a join that matches nothing are found by the full examination', async () => {
      // Two orders of one id cannot be: the key of the dataset is made one that repeats instead
      const doc = document();
      doc.semantic_model[0].datasets.find((d: any) => d.name === 'order_customers').primary_key = ['customer_id'];
      // And customers the orders name are gone: the join loses rows
      // And a relationship is declared on columns that do not meet
      doc.semantic_model[0].relationships.push({ name: 'wrong_join', from: 'order_customers', to: 'customers', from_columns: ['order_id'], to_columns: ['customer_id'] });
      const { hashSemanticModel } = require('../src/semantic-models/utils/semantic-model-hash');
      await prisma.semanticModel.update({ where: { id: modelId }, data: { model: doc, modelVersion: 2 } });
      await prisma.ontology.update({ where: { id: ontologyId }, data: { sourceModelHash: hashSemanticModel(doc) } });

      const full = await examine('full');
      const [key] = full.find('query_key_not_unique');
      expect(key).toMatchObject({ subject: { kind: 'dataset', key: 'order_customers' }, evidence: { columns: ['customer_id'], sourceKeys: ['shop', 'crm'] } });
      expect(key.evidence).not.toHaveProperty('sourceKey');
      expect(['breaking', 'degraded']).toContain(key.severity);
      expect(full.run.verdict).not.toBe('healthy');
      expect(full.rows.filter((f) => f.subject.key === 'joined_to_customers')).toEqual([]);
      const orphans = full.rows.filter((f) => f.subject.key === 'wrong_join');
      expect(orphans.map((f) => f.code)).toEqual([expect.stringMatching(/^relationship_proof_/)]);
      expect(orphans[0].evidence).toMatchObject({ sourceKeys: ['shop', 'crm'] });
      await expectNoLeak();
    });

    it('a removed table of either connection is reported with the connection it was on, in the findings, the export and the guard of the Data Agent', async () => {
      await crm.query(`ALTER TABLE ${S}.customers RENAME TO customers_old`);
      const broken = await examine('quick');

      const removed = broken.find('query_table_removed').find((f) => f.subject.key === 'order_customers');
      expect(removed).toMatchObject({
        severity: 'breaking',
        layer: 'warehouse',
        subject: { kind: 'dataset', key: 'order_customers' },
        evidence: { tables: [`${S}.customers`], tableSources: ['crm'], sourceKey: 'crm', sourceKeys: ['shop', 'crm'], count: 1 },
      });
      expect(removed.affects.relationships.map((r: any) => r.key)).toEqual(['joined_to_customers']);
      expect(removed.affects.metrics.map((r: any) => r.key)).toEqual(['Joined total']);
      expect(broken.run.verdict).toBe('needs_treatment');

      // The export keeps the keys that say where
      const exported = broken.exported.findings.find((f: any) => f.code === 'query_table_removed' && f.subject.key === 'order_customers');
      expect(exported.evidence).toMatchObject({ tables: [`${S}.customers`], tableSources: ['crm'], sourceKey: 'crm', sourceKeys: ['shop', 'crm'] });

      // The guard of the Data Agent is told the dataset and what stands on it
      const open = await provider('../src/ontologies/doctor/doctor-read.service', 'DoctorReadService').openBreakingSubjects(ontologyId);
      expect(open.subjects.map((s: any) => `${s.kind} ${s.name}`)).toEqual(expect.arrayContaining(['dataset order_customers', 'relationship joined_to_customers', 'metric Joined total']));

      // The full examination proves nothing that stands on it
      const full = await examine('full');
      expect(full.rows.filter((f) => /^(relationship_proof|metric_dry_run|query_key)/.test(f.code) && JSON.stringify(f).includes('order_customers') && !f.causedBy)).toEqual([]);

      await crm.query(`ALTER TABLE ${S}.customers_old RENAME TO customers`);
      const repaired = await examine('quick');
      expect(repaired.find('query_table_removed')).toEqual([]);

      // The same on the other connection
      await shop.query(`ALTER TABLE ${S}.orders RENAME TO orders_old`);
      const other = await examine('quick');
      const gone = other.find('query_table_removed').find((f) => f.subject.key === 'order_customers');
      expect(gone.evidence).toMatchObject({ tables: [`${S}.orders`], tableSources: ['shop'], sourceKey: 'shop' });
      await expectNoLeak();
    });

    it('a table of one name on both connections: which of the two is gone is part of what the finding is', async () => {
      await shop.query(`ALTER TABLE ${S}.notes RENAME TO notes_old`);
      const first = await examine('quick');
      const onShop = first.find('query_table_removed').find((f) => f.subject.key === 'notes_both');
      expect(onShop.evidence).toMatchObject({ tables: [`${S}.notes`], tableSources: ['shop'], sourceKey: 'shop' });
      expect(first.markdown).toContain(`${S}.notes (connection shop)`);
      expect(first.exported.findings.find((f: any) => f.fingerprint === onShop.fingerprint).evidence).toMatchObject({ tableSources: ['shop'], sourceKeys: ['shop', 'crm'] });
      // The same again is the same finding
      const again = await examine('quick');
      expect(again.find('query_table_removed').find((f) => f.subject.key === 'notes_both').fingerprint).toBe(onShop.fingerprint);

      await shop.query(`ALTER TABLE ${S}.notes_old RENAME TO notes`);
      await crm.query(`ALTER TABLE ${S}.notes RENAME TO notes_old`);
      const second = await examine('quick');
      const onCrm = second.find('query_table_removed').find((f) => f.subject.key === 'notes_both');
      expect(onCrm.evidence).toMatchObject({ tables: [`${S}.notes`], tableSources: ['crm'], sourceKey: 'crm' });
      // A new finding, which an alert would be sent for: not the one of the other connection
      expect(onCrm.fingerprint).not.toBe(onShop.fingerprint);
      const listed = (await get(`/ontologies/${ontologyId}/doctor/runs/${second.id}/findings?pageSize=100`)).body.data;
      expect((listed.items ?? listed.findings).find((f: any) => f.fingerprint === onCrm.fingerprint)).toMatchObject({ isNew: true });
    });

    it('a connection that cannot be opened: the dataset is inconclusive, never healthy', async () => {
      await prisma.dataConnection.update({ where: { id: crmConnection }, data: { port: 1 } });
      try {
        const run = await examine('quick');
        expect(run.run.verdict).not.toBe('healthy');
        const about = run.rows.filter((f) => f.subject.key === 'order_customers');
        expect(about.filter((f) => f.severity === 'breaking')).toEqual([]);
      } finally {
        await prisma.dataConnection.update({ where: { id: crmConnection }, data: { port: pgSettings.port } });
      }
    });
  });

  describe('the routes of the semantic model', () => {
    const elements = async (query = '') => (await get(sm(`/elements?pageSize=100${query}`))).body.data.items as any[];
    const element = async (kind: string, name: string) => (await elements(`&kind=${kind}`)).find((e) => e.name === name || e.key === name || String(e.key).endsWith(`.${name}`) || String(e.key).endsWith(`:${name}`));

    it('list, summary, detail and columns of the dataset and its fields', async () => {
      const all = await elements();
      expect(all.filter((e) => e.kind === 'dataset').map((e) => e.name ?? e.key)).toEqual(expect.arrayContaining(['order_customers', 'notes_both', 'orders', 'customers']));
      const summary = await get(sm('/elements/summary'));
      expect(summary.status).toBe(200);
      const ofDataset = await elements('&dataset=order_customers&kind=field');
      expect(ofDataset).toHaveLength(4);

      const row = await element('dataset', 'order_customers');
      const detail = await get(sm(`/elements/${row.id}`));
      expect(detail.status).toBe(200);
      const columns = await get(sm(`/elements/${row.id}/columns`));
      expect(columns.status).toBe(200);
      expect(columns.body.data.columns.map((c: any) => c.name)).toEqual(['order_id', 'customer_id', 'total', 'segment']);
    });

    it('accept, reject and restore of the dataset, of a field and in bulk keep its query, its sources and its key', async () => {
      const before = await datasetOf('order_customers');
      const row = await element('dataset', 'notes_both');
      const fieldRow = (await elements('&dataset=order_customers&kind=field')).find((e) => String(e.key).endsWith('segment'));

      expect((await send('patch', sm(`/elements/${fieldRow.id}`), { reviewStatus: 'accepted' }, await version())).status).toBe(200);
      expect((await send('patch', sm(`/elements/${fieldRow.id}`), { reviewStatus: 'rejected' }, await version())).status).toBe(200);
      expect((await datasetOf('order_customers')).fields.map((f: any) => f.name)).toEqual(['order_id', 'customer_id', 'total']);
      expect((await send('patch', sm(`/elements/${fieldRow.id}`), { reviewStatus: 'accepted' }, await version())).status).toBe(200);
      expect((await datasetOf('order_customers')).fields.map((f: any) => f.name).sort()).toEqual(['customer_id', 'order_id', 'segment', 'total']);

      const stored = await datasetOf('notes_both');
      expect((await send('patch', sm(`/elements/${row.id}`), { reviewStatus: 'rejected' }, await version())).status).toBe(200);
      expect(await datasetOf('notes_both')).toBeUndefined();
      expect((await send('patch', sm(`/elements/${row.id}`), { reviewStatus: 'accepted' }, await version())).status).toBe(200);
      const { parseDatasetSource } = require('../src/semantic-models/sources/dataset-source');
      const sources = [{ key: 'shop', connectionId: shopConnection, databaseName: DB }, { key: 'crm', connectionId: crmConnection, databaseName: CRM }];
      const restored = await datasetOf('notes_both');
      expect(restored.source).toBe(stored.source);
      expect(restored.primary_key).toEqual(['id']);
      expect(parseDatasetSource(restored, sources)).toMatchObject({ kind: 'query', engine: 'duckdb', sourceKeys: ['shop', 'crm'] });

      const dry = await send('post', sm('/elements/bulk'), { action: 'accept', filter: { dataset: 'order_customers' }, dryRun: true });
      expect(dry.status).toBeLessThan(300);
      const bulk = await send('post', sm('/elements/bulk'), { action: 'accept', filter: { dataset: 'order_customers' } }, await version());
      expect(bulk.status).toBeLessThan(300);
      const after = await datasetOf('order_customers');
      expect(after.source).toBe(before.source);
      expect(parseDatasetSource(after, sources)).toMatchObject({ kind: 'query', engine: 'duckdb', sourceKeys: ['shop', 'crm'] });
    });

    it('remap: a field is pointed at another column of the query result, never at a column of one table', async () => {
      const fieldRow = (await elements('&dataset=order_customers&kind=field')).find((e) => String(e.key).endsWith('segment'));
      // `status` is a column of `orders`, not of the result
      const wrong = await send('post', sm(`/elements/${fieldRow.id}/remap`), { toColumn: 'status', dryRun: true });
      expect([wrong.status, wrong.body.code]).toEqual([409, 'COLUMN_NOT_FOUND']);
      const same = await send('post', sm(`/elements/${fieldRow.id}/remap`), { toColumn: 'segment', dryRun: true });
      expect([same.status, same.body.code]).toEqual([400, 'COLUMN_UNCHANGED']);
      // `total` is a column of the result, though another field has it
      const taken = await send('post', sm(`/elements/${fieldRow.id}/remap`), { toColumn: 'total', dryRun: true });
      expect([taken.status, taken.body.code]).toEqual([409, 'COLUMN_IN_USE']);
    });

    it('drift: nothing for a healthy model; a removed table and a new column of the result say the connection', async () => {
      const calm = (await get(sm('/drift'))).body.data;
      expect(calm.removedTables).toEqual([]);
      expect((calm.inconclusiveTables ?? []).filter((t: any) => t.dataset === 'order_customers')).toEqual([]);

      await crm.query(`ALTER TABLE ${S}.customers RENAME TO customers_old`);
      const drift = (await get(sm('/drift'))).body.data;
      expect(drift.removedTables).toEqual(expect.arrayContaining([expect.objectContaining({ dataset: 'order_customers', table: `${S}.customers`, sourceKey: 'crm', sourceKind: 'query' })]));
    });

    it('export then import gives the same dataset, and runs no query', async () => {
      const exported = await get(sm('/export?format=json&spec=0.1.1'));
      expect(exported.status).toBe(200);
      expect(Number(exported.headers['x-ossie-lossy-mappings'])).toBeGreaterThanOrEqual(2);
      expect(decodeURIComponent(String(exported.headers['x-ossie-lossy-datasets'])).split(',').sort()).toEqual(['notes_both', 'order_customers']);
      const next = await get(sm('/export?format=yaml&spec=0.3'));
      expect(next.status).toBe(200);
      expect(decodeURIComponent(String(next.headers['x-ossie-lossy-datasets'])).split(',').sort()).toEqual(['notes_both', 'order_customers']);
      const before = await datasetOf('order_customers');
      expect(JSON.parse(exported.text).semantic_model[0].datasets.find((d: any) => d.name === 'order_customers').source).toBe(before.source);

      // An import checks the query in code and never runs it: no statement sent to a warehouse names a table of it.
      // (Not `pg_stat_user_tables`: its counters arrive late, so the index builds of `beforeEach` were counted here.)
      const { Client: PgClient } = require('pg');
      const sent = jest.spyOn(PgClient.prototype, 'query');
      /** Statements of any connection that name the schema of the warehouse tables; catalog reads pass it as a parameter. */
      const overTheTables = () => sent.mock.calls.map(([q]: any[]) => String(q?.text ?? q)).filter((text) => text.includes(S));
      try {
        const dry = await send('post', sm('/import'), { document: exported.text, format: 'json', mode: 'replace', dryRun: true }, await version());
        expect(dry.status).toBeLessThan(300);
        const applied = await send('post', sm('/import'), { document: exported.text, format: 'json', mode: 'replace' }, await version());
        expect(applied.status).toBeLessThan(300);
        const after = await datasetOf('order_customers');
        expect(after).toEqual(before);
        expect(await datasetOf('notes_both')).toBeDefined();
        expect(overTheTables()).toEqual([]);

        // The same spy does see a query that runs, on either connection
        await send('post', sm('/dataset-queries/test'), { sql: QUERY, sourceKeys: ['shop', 'crm'] });
        expect(overTheTables().join('\n')).toContain('"orders"');
        expect(overTheTables().join('\n')).toContain('"customers"');
      } finally {
        sent.mockRestore();
      }
    });

    it('regeneration: a run of the dataset is planned by its name, on no table, and its source and keys are those stored', async () => {
      const res = await send('post', sm('/runs'), { scope: 'datasets', datasets: ['order_customers'] }, await version());
      expect(res.status).toBe(201);
      const run = await prisma.semanticModelRun.findFirstOrThrow({ where: { semanticModelId: modelId }, orderBy: { createdAt: 'desc' } });
      expect(run.plan).toMatchObject({ kind: 'regeneration', scope: 'datasets', datasets: ['order_customers'], tables: ['(query).order_customers'], queryDatasets: ['order_customers'] });
      expect(run.selectedTables).toEqual(['(query).order_customers']);
      // The model is as it was
      const { parseDatasetSource } = require('../src/semantic-models/sources/dataset-source');
      const sources = [{ key: 'shop', connectionId: shopConnection, databaseName: DB }, { key: 'crm', connectionId: crmConnection, databaseName: CRM }];
      expect(parseDatasetSource(await datasetOf('order_customers'), sources)).toMatchObject({ kind: 'query', sourceKeys: ['shop', 'crm'] });
    });

    it('recheck: the relationship from the dataset is proven between the connections, and the metric is dry-run in DuckDB', async () => {
      const relationship = await element('relationship', 'joined_to_customers');
      const proven = await send('post', sm(`/elements/${relationship.id}/recheck`), {}, await version());
      expect(proven.status).toBeLessThan(300);
      const row = await prisma.semanticModelElement.findUniqueOrThrow({ where: { id: relationship.id } });
      expect([row.checkStatus, row.reasonCode]).toEqual(['passed', null]);

      const metric = await element('metric', 'Joined total');
      const ran = await send('post', sm(`/elements/${metric.id}/recheck`), {}, await version());
      expect(ran.status).toBeLessThan(300);
      const metricRow = await prisma.semanticModelElement.findUniqueOrThrow({ where: { id: metric.id } });
      expect(metricRow.checkStatus).toBe('passed');
      expect(metricRow.reasonCode).not.toBe('QUERY_DATASET_NOT_SUPPORTED_YET');
    });

    it('tables that can be added, and a fragment from a table, are of one connection and never list what only the query reads as in the model', async () => {
      const available = await get(sm(`/tables/available?sourceKey=shop&schema=${S}`));
      expect(available.status).toBe(200);
      expect(available.body.data).toMatchObject({ database: DB, databaseFixed: true });
      expect(available.body.data.items.map((t: any) => t.table)).toEqual(['notes']);
      const fragment = await send('post', sm('/elements/from-table'), { table: `${S}.notes`, sourceKey: 'crm' });
      expect(fragment.status).toBeLessThan(300);
    });
  });

  describe('the Data Agent', () => {
    it('starter questions are built, and none comes from a metric the model cannot place', async () => {
      await prisma.ontology.update({ where: { id: ontologyId }, data: { dataAgentEnabled: true } });
      const res = await get(`/data-agent/ontologies/${ontologyId}/starter-questions`);
      expect(res.status).toBe(200);
      expect(JSON.stringify(res.body)).not.toContain(MARKER);
    });

    it('verified queries: one over the dataset is created and validated in DuckDB; one that mixes it with a table of a connection is refused', async () => {
      // Stored as the route stores one (the route also embeds the question, which needs a model key)
      const row = await prisma.dataAgentVerifiedQuery.create({
        data: { ontologyId, question: 'Total by segment', sql: 'SELECT segment, SUM(total) AS total FROM order_customers GROUP BY segment', status: 'active', createdByUserId: adminId },
      });
      const again = await send('post', `/ontologies/${ontologyId}/verified-queries/${row.id}/validate`, {});
      expect(again.status).toBeLessThan(300);
      expect(await prisma.dataAgentVerifiedQuery.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({ status: 'active', lastValidationError: null });

      // One that no longer runs is disabled by the same route, in DuckDB
      const wrong = await prisma.dataAgentVerifiedQuery.create({
        data: { ontologyId, question: 'Wrong', sql: 'SELECT no_such_column FROM order_customers', status: 'active', createdByUserId: adminId },
      });
      await send('post', `/ontologies/${ontologyId}/verified-queries/${wrong.id}/validate`, {});
      expect((await prisma.dataAgentVerifiedQuery.findUniqueOrThrow({ where: { id: wrong.id } })).status).toBe('disabled');

      const mixed = await send('post', `/ontologies/${ontologyId}/verified-queries`, {
        question: 'Mixed',
        sql: `SELECT o.status, SUM(j.total) AS total FROM order_customers j JOIN ${S}.orders o ON o.order_id = j.order_id GROUP BY o.status`,
      });
      expect(mixed.status).toBe(422);
      expect(JSON.stringify(mixed.body)).not.toContain('JOIN crm.');
    });
  });

  describe('the ontology, its value index and the profile', () => {
    /**
     * Neo4j is not part of this run, and the application holds an empty stand-in for the service that
     * writes the graph. For a rebuild the real service is put behind it, over a store that keeps
     * what is written and answers the counts it checks.
     */
    async function fakeGraph() {
      const { Test } = require('@nestjs/testing');
      const { NeoGraphService } = require('../src/neo-graph/neo-graph.service');
      const { NeoVectorService } = require('../src/neo-graph/neo-vector.service');
      const { NeoOntologyService } = require('../src/ontologies/neo-ontology.service');
      const { EmbeddingService } = require('../src/embedding/embedding.service');
      const { neoGraph, transactions } = fakeGraphStore();
      const built = await Test.createTestingModule({
        providers: [
          NeoOntologyService,
          { provide: NeoGraphService, useValue: neoGraph },
          { provide: EmbeddingService, useValue: { getProvider: () => { throw new Error('none'); } } },
          { provide: NeoVectorService, useValue: {} },
        ],
      }).compile();
      const service = built.get(NeoOntologyService);
      const stub = provider('../src/ontologies/neo-ontology.service', 'NeoOntologyService') as any;
      const methods = ['deleteGraph', 'loadGraph', 'embedGraph'];
      for (const method of methods) stub[method] = service[method].bind(service);
      // The build takes and checks the fence (#772); the real one is proved on Neo4j in ontology-build-claims.pg
      stub.fence = fakeGraphFence();
      const writes = () => transactions.flat();
      /** The rows of a parameter of every batch written. */
      const rows = (param: string): any[] => writes().flatMap((w) => w.params?.[param] ?? []);
      return {
        writes,
        rows,
        restore: () => {
          for (const method of methods) delete stub[method];
          delete stub.fence;
        },
      };
    }
    const setRowCap = async (cap: number | null) => {
      const row = await prisma.systemSettings.findUnique({ where: { key: 'global' } });
      const value = JSON.parse(JSON.stringify(row?.value ?? {}));
      value.dataAgent = { ...(value.dataAgent ?? {}), research: { ...(value.dataAgent?.research ?? {}) } };
      if (cap === null) delete value.dataAgent.research.intermediateRowCap;
      else value.dataAgent.research.intermediateRowCap = cap;
      await prisma.systemSettings.upsert({ where: { key: 'global' }, update: { value }, create: { key: 'global', value } });
      // The discovery service keeps the number for half a minute
      (provider('../src/discovery/discovery.service', 'DiscoveryService') as any).rowCapRead = null;
    };

    it('a rebuild writes the dataset with its sources and no query, and re-validates the verified queries in DuckDB', async () => {
      const good = await prisma.dataAgentVerifiedQuery.create({
        data: { ontologyId, question: 'Total by segment', sql: 'SELECT segment, SUM(total) AS total FROM order_customers GROUP BY segment', status: 'active', createdByUserId: adminId },
      });
      const broken = await prisma.dataAgentVerifiedQuery.create({
        data: { ontologyId, question: 'zzquestion_676 wrong', sql: 'SELECT no_such_column FROM order_customers', status: 'active', createdByUserId: adminId },
      });
      const values = provider('../src/ontologies/value-index/value-index.service', 'ValueIndexService') as any;
      const refresh = jest.spyOn(values, 'scheduleRefresh').mockResolvedValue(undefined);
      const graph = await fakeGraph();
      try {
        const res = await send('post', `/ontologies/${ontologyId}/rebuild`, {});
        expect([res.status, res.body.data.status]).toEqual([202, 'creating']);
        // The rebuild runs in the background (#696): its audit row, then the value index, come last
        const audited = () => prisma.auditEvent.findFirst({ where: { action: 'ontology.rebuilt', targetId: ontologyId } });
        for (let i = 0; i < 600 && !(refresh.mock.calls.length > 0 && (await audited())); i++) await new Promise((done) => setTimeout(done, 100));
        const built = await get(`/ontologies/${ontologyId}`);
        expect(built.body.data).toMatchObject({ status: 'ready', errorMessage: null });
        // The verified queries were run again through the wrapping: the one that names a column the dataset lacks is disabled
        const report = built.body.data.build.report.verifiedQueries;
        expect(report).toMatchObject({ checked: 2, disabled: [broken.id] });
        expect(report.notChecked ?? []).toEqual([]);
        // The value index is rebuilt after it (its own test below reads the dataset)
        expect(refresh).toHaveBeenCalledWith(ontologyId);
        // The check-up a rebuild starts must end before the tests below start theirs
        for (const { id } of await prisma.ontologyDoctorRun.findMany({ where: { ontologyId, status: { in: ['queued', 'running'] } } })) {
          await runs.waitForIdle(id);
        }
      } finally {
        graph.restore();
        refresh.mockRestore();
      }
      expect((await prisma.dataAgentVerifiedQuery.findUniqueOrThrow({ where: { id: good.id } })).status).toBe('active');
      expect((await prisma.dataAgentVerifiedQuery.findUniqueOrThrow({ where: { id: broken.id } })).status).toBe('disabled');

      // The graph: the dataset says what it reads and where, and its node holds no query
      const datasets = graph.rows('datasets');
      const node = datasets.find((d) => d.name === 'order_customers');
      expect(node).toMatchObject({ source: '', sourceKind: 'query', sourceKeys: ['shop', 'crm'] });
      expect([...node.sourceTables].sort()).toEqual([`${CRM}.${S}.customers`, `${DB}.${S}.orders`].sort());
      expect(datasets.find((d) => d.name === 'orders')).toMatchObject({ sourceKey: 'shop' });
      const relationships = graph.rows('relationships');
      // A relationship with it is between sources: no one warehouse statement joins it
      expect(relationships.map((r) => [r.name, r.crossSource])).toEqual([['joined_to_customers', true]]);
      expect(JSON.stringify(graph.writes())).not.toContain(MARKER);
      expect(JSON.stringify(graph.writes())).not.toMatch(/JOIN crm\./);
      await expectNoLeak();
    });

    it('the value index reads its text fields in DuckDB, and stores the values under the dataset', async () => {
      const values = provider('../src/ontologies/value-index/value-index.service', 'ValueIndexService') as any;
      const built = await values.build(ontologyId);
      expect(built.fieldsIndexed).toBeGreaterThan(0);

      // (The keys and the number are skipped by the rules of the index, as for a table)
      const stats: any[] = await prisma.ontologyFieldValueStat.findMany({ where: { ontologyId, datasetName: { in: ['order_customers', 'notes_both'] }, fieldName: { in: ['body', 'segment'] } }, orderBy: [{ datasetName: 'asc' }, { fieldName: 'asc' }] });
      expect(stats.map((r) => [r.datasetName, r.fieldName, r.indexed, r.distinctCount, r.reasonSkipped])).toEqual([
        ['notes_both', 'body', true, 20, null],
        ['order_customers', 'segment', true, 2, null],
      ]);
      const stored: any[] = await prisma.ontologyFieldValue.findMany({ where: { ontologyId, datasetName: 'order_customers' }, orderBy: { value: 'asc' } });
      expect(stored.map((r) => [r.fieldName, r.value])).toEqual([['segment', 'retail'], ['segment', 'wholesale']]);
      // The status route tells counts, never a value
      const status = await get(`/ontologies/${ontologyId}/values`);
      expect(status.status).toBe(200);
      expect(status.text).not.toContain('wholesale');
      expect(real.output.text).not.toContain('wholesale');
      await expectNoLeak();
    });

    it('the profile of a regeneration reads the dataset in DuckDB: columns, counts and the key, with no table of a connection standing in', async () => {
      const { profileQueryDataset } = require('../src/semantic-models/agent/profile/relation-profile');
      const discovery = provider('../src/discovery/discovery.service', 'DiscoveryService');
      const sources = [
        { key: 'shop', connectionId: shopConnection, databaseName: DB, dbType: 'postgresql' },
        { key: 'crm', connectionId: crmConnection, databaseName: CRM, dbType: 'postgresql' },
      ];
      const profile = await profileQueryDataset(discovery, {
        dataset: await datasetOf('order_customers'),
        sources,
        tableName: '(query).order_customers',
        settings: { sampleRows: 1000, maxSampleValues: 3, denyPatterns: [] },
        statementTimeoutMs: 30_000,
      });
      expect(profile).toMatchObject({ status: 'profiled', queryDataset: 'order_customers', table: '(query).order_customers', sampledRows: 80 });
      expect(profile.columns.map((c: any) => c.name)).toEqual(['order_id', 'customer_id', 'total', 'segment']);
      const column = (name: string) => profile.columns.find((c: any) => c.name === name);
      expect(column('order_id')).toMatchObject({ isPrimaryKey: true, distinctCount: 80 });
      expect(column('segment')).toMatchObject({ distinctCount: 2 });
      expect(real.output.text).not.toContain(MARKER);
    });

    it('one setting caps the rows of a table for every reader: the test, the value index, the profile and the full examination', async () => {
      await shop.query(`INSERT INTO ${S}.orders SELECT g, 1003 + 7 * (g % 40), g * 1.5, 'open' FROM generate_series(81, 150) g`);
      await setRowCap(100);
      try {
        // The test route says the cap it holds, and joins nothing over a part of a table
        const tested = await send('post', sm('/dataset-queries/test'), { sql: QUERY, sourceKeys: ['shop', 'crm'] });
        expect(tested.body.data).toMatchObject({ status: 'inconclusive', inputRowCap: 100 });
        expect(JSON.stringify(tested.body.data)).toContain('input_too_large');

        // The value index skips the fields of the dataset with the reason, and still reads the other one
        const values = provider('../src/ontologies/value-index/value-index.service', 'ValueIndexService') as any;
        await values.build(ontologyId);
        const stats: any[] = await prisma.ontologyFieldValueStat.findMany({ where: { ontologyId, datasetName: { in: ['order_customers', 'notes_both'] }, fieldName: { in: ['body', 'segment'] } }, orderBy: { datasetName: 'asc' } });
        expect(stats.map((r) => [r.datasetName, r.fieldName, r.indexed, r.reasonSkipped])).toEqual([
          ['notes_both', 'body', true, null],
          ['order_customers', 'segment', false, 'input_too_large'],
        ]);
        expect(await prisma.ontologyFieldValue.count({ where: { ontologyId, datasetName: 'order_customers' } })).toBe(0);

        // The profile fails with the reason, never with a part of the rows
        const { profileQueryDataset } = require('../src/semantic-models/agent/profile/relation-profile');
        const failure: any = await profileQueryDataset(provider('../src/discovery/discovery.service', 'DiscoveryService'), {
          dataset: await datasetOf('order_customers'),
          sources: [
            { key: 'shop', connectionId: shopConnection, databaseName: DB, dbType: 'postgresql' },
            { key: 'crm', connectionId: crmConnection, databaseName: CRM, dbType: 'postgresql' },
          ],
          tableName: '(query).order_customers',
          settings: { sampleRows: 1000, maxSampleValues: 3, denyPatterns: [] },
          statementTimeoutMs: 30_000,
        }).catch((e: any) => e);
        expect(failure.reasonCode).toBe('input_too_large');

        // The full examination cannot prove the key over a part of the rows: inconclusive, never healthy, never breaking
        const full = await examine('full');
        expect(full.run.verdict).not.toBe('healthy');
        expect(full.rows.filter((f) => f.severity === 'breaking')).toEqual([]);
        const inconclusive = full.rows.filter((f) => f.severity === 'inconclusive' && JSON.stringify(f).includes('order_customers'));
        expect(inconclusive.length).toBeGreaterThan(0);
        expect(JSON.stringify(inconclusive)).toContain('input_too_large');
      } finally {
        await setRowCap(null);
      }

      // With the default again the same table is read whole
      const tested = await send('post', sm('/dataset-queries/test'), { sql: QUERY, sourceKeys: ['shop', 'crm'] });
      expect(tested.body.data).toMatchObject({ status: 'passed', inputRowCap: 10000 });
      await expectNoLeak();
    });
  });
});
