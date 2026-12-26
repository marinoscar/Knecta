/**
 * SMA.8 (#626, epic #618): semantic model authoring as one story, through the
 * real application over HTTP, on a real PostgreSQL and a warehouse read by a
 * login that only reads. A person adds a table of the warehouse as a dataset
 * with its foreign key, adds a relationship by hand and a metric over the new
 * dataset, checks and accepts them, renames the dataset, and builds the
 * ontology from the model. No model call: no provider is configured.
 *
 * The steps follow each other. Opt-in: runs only with SEMANTIC_AUTHORING_IT=1.
 * PostgreSQL comes from the AUTH_E2E_PG_* variables (CREATEDB and CREATEROLE).
 * The ontology build (the last steps) also needs Neo4j and runs when
 * NEO4J_HOST is set; without it those steps are reported as skipped. With CI
 * set they are never skipped, so CI fails when its Neo4j is missing. It makes
 * and drops databases and a role of its own and deletes only the graph of its
 * own ontology.
 *
 *   SEMANTIC_AUTHORING_IT=1 NEO4J_HOST=127.0.0.1 NEO4J_PASSWORD=... \
 *     npx jest --config ./test/jest.config.js 'semantic-model-authoring\.e2e' -w 1
 */
import { randomBytes, randomUUID } from 'crypto';
import request from 'supertest';
import type { ConfigService } from '@nestjs/config';
import { NeoGraphService } from '../src/neo-graph/neo-graph.service';
import { bootRealApp, seedDatabase, useEnvironment, type RealApp } from './helpers/auth-pg.helper';
import { createFreshDatabase, dropDatabase, migrateDatabase, openClient, pgSettings } from './helpers/doctor-pg.helper';

const describeIf = process.env.SEMANTIC_AUTHORING_IT === '1' ? describe : describe.skip;
const graphEnabled = !!process.env.NEO4J_HOST || !!process.env.CI;
/** The steps that need the graph. */
const itGraph = graphEnabled ? it : it.skip;

const DB = `sma_626_story_${process.pid}`;
const WAREHOUSE_DB = `${DB}_wh`;
const ROLE = `sma_626_reader_${process.pid}`;
const ROLE_PASSWORD = randomBytes(12).toString('hex');
/** The labels of the physical graph and of the business projection. */
const GRAPH_LABELS = ['Dataset', 'Field', 'Metric', 'OntologyMeta', 'Concept', 'ConceptRelationship'];

/** Every description and comment holds this; no audit row or log line may. */
const TEXT_MARK = 'zzdesc';

/**
 * Keys are spread (no dense integers) and every value is long or marked, so
 * that finding one in an audit row is a leak and not a coincidence.
 */
const CUSTOMER_IDS = Array.from({ length: 40 }, (_, i) => 913_000_001 + i * 37);
const ORDER_IDS = Array.from({ length: 120 }, (_, i) => 827_000_001 + i * 1009);
const RETURN_IDS = Array.from({ length: 60 }, (_, i) => 736_000_001 + i * 7919);
const ORPHAN_RETURNS = 5;
const ROW_VALUES = [...CUSTOMER_IDS, ...ORDER_IDS, ...RETURN_IDS].map(String).concat('zz-region', 'zz-reason', 'zz-code', '.918273');

const METRIC_FORMULA = 'COUNT(DISTINCT returns.id) / NULLIF(COUNT(DISTINCT orders.id), 0)';
const RENAMED_FORMULA = 'COUNT(DISTINCT order_returns.id) / NULLIF(COUNT(DISTINCT orders.id), 0)';
// Not `returns.id` alone: that is also the key of a field, which audit rows do hold
const FORMULA_PARTS = ['COUNT(', 'NULLIF('];

const expression = (text: string) => ({ dialects: [{ dialect: 'ANSI_SQL', expression: text }] });

/** What the model holds before the person starts: two datasets and their relationship. */
function storedModel(): any {
  // Loaded late: the modules of src read the environment when they are loaded
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { setKnectaValues } = require('../src/semantic-models/agent/osi/knecta-extensions');
  const field = (name: string, dataType: string) => {
    const out: Record<string, unknown> = { name, expression: expression(name), description: `${TEXT_MARK} field ${name}` };
    setKnectaValues(out, { data_type: dataType });
    return out;
  };
  const dataset = (name: string, fields: unknown[]) => ({
    name,
    source: `${WAREHOUSE_DB}.public.${name}`,
    description: `${TEXT_MARK} dataset ${name}`,
    primary_key: ['id'],
    fields,
  });
  return {
    version: '0.1.1',
    semantic_model: [
      {
        name: 'shop',
        datasets: [
          dataset('customers', [field('id', 'integer'), field('region', 'text'), field('credit_days', 'integer')]),
          dataset('orders', [field('id', 'integer'), field('customer_id', 'integer'), field('total_amount', 'numeric')]),
        ],
        relationships: [
          { name: 'orders_to_customers', from: 'orders', to: 'customers', from_columns: ['customer_id'], to_columns: ['id'] },
        ],
      },
    ],
  };
}

describeIf('Semantic model authoring end to end (SMA.8, #626)', () => {
  jest.setTimeout(300_000);

  let real: RealApp;
  let prisma: any;
  let token: string;
  let userId: string;
  let modelId: string;
  let ontologyId: string | undefined;
  /** The answer of `from-table`, saved by a later step. */
  let fromTable: { fragment: any; relationships: any[] };
  /** Element ids of what the person added. */
  const added: Record<'dataset' | 'foreignKey' | 'byHand' | 'metric', string> = { dataset: '', foreignKey: '', byHand: '', metric: '' };

  // ─── Warehouse ────────────────────────────────────────────────────────────

  async function sql(database: string, ...statements: string[]): Promise<void> {
    const client = await openClient(database);
    try {
      for (const statement of statements) await client.query(statement);
    } finally {
      await client.end();
    }
  }

  const insert = (table: string, values: string[]) => `INSERT INTO ${table} VALUES ${values.map((v) => `(${v})`).join(', ')}`;

  const createWarehouse = () =>
    sql(
      WAREHOUSE_DB,
      `GRANT USAGE ON SCHEMA public TO ${ROLE}`,
      'CREATE TABLE customers (id int PRIMARY KEY, region text, credit_days int)',
      'CREATE TABLE orders (id int PRIMARY KEY, customer_id int, total_amount numeric)',
      // One foreign key, to orders; customer_id has none and is added by hand
      `CREATE TABLE returns (id int PRIMARY KEY, order_id int NOT NULL REFERENCES orders, customer_id int,
         reason text, code text UNIQUE, refund_amount numeric)`,
      `COMMENT ON TABLE returns IS '${TEXT_MARK} table comment'`,
      `COMMENT ON COLUMN returns.reason IS '${TEXT_MARK} column comment'`,
      insert('customers', CUSTOMER_IDS.map((id, i) => `${id}, 'zz-region-${i % 3}', ${15 + (i % 4)}`)),
      insert('orders', ORDER_IDS.map((id, i) => `${id}, ${CUSTOMER_IDS[i % CUSTOMER_IDS.length]}, ${1000 + i}.918273`)),
      insert(
        'returns',
        RETURN_IDS.map((id, i) => {
          const order = ORDER_IDS[i];
          const customer = i < ORPHAN_RETURNS ? 600_000_001 + i * 11 : CUSTOMER_IDS[i % CUSTOMER_IDS.length];
          return `${id}, ${order}, ${customer}, 'zz-reason-${i}', 'zz-code-${i}', ${100 + i}.918273`;
        }),
      ),
      `GRANT SELECT ON customers, orders, returns TO ${ROLE}`,
    );

  // ─── HTTP ─────────────────────────────────────────────────────────────────

  const provider = <T = any>(path: string, name: string): T => real.module.get(require(path)[name]);

  const http = () => request(real.app.getHttpServer());

  /** One call; the status must be the expected one, and a refusal shows its body. */
  async function call(method: 'get' | 'post' | 'put' | 'patch', path: string, expected: number, body?: unknown, version?: number) {
    let req = http()[method](`/api${path}`).set('Authorization', `Bearer ${token}`);
    if (version !== undefined) req = req.set('If-Match', String(version));
    const res = await (body === undefined ? req : req.send(body as object));
    expect({ path, status: res.status, body: res.status === expected ? null : res.body }).toEqual({ path, status: expected, body: null });
    return res.body;
  }

  const get = async (path: string) => (await call('get', path, 200)).data;
  const model = (path: string) => `/semantic-models/${modelId}${path}`;
  const version = async (): Promise<number> => (await prisma.semanticModel.findUniqueOrThrow({ where: { id: modelId } })).modelVersion;
  const definition = async () => (await get(model(''))).model.semantic_model[0];
  const element = (id: string) => get(model(`/elements/${id}`));

  /** A write of the model, based on its current version. */
  const write = async (method: 'post' | 'put' | 'patch', path: string, expected: number, body?: unknown) =>
    (await call(method, model(path), expected, body, await version())).data;

  const check = async (body: Record<string, unknown>) => (await call('post', model('/elements/check'), 200, body)).data;

  const pause = () => new Promise((resolve) => setTimeout(resolve, 100));

  // ─── Lifecycle ────────────────────────────────────────────────────────────

  beforeAll(async () => {
    await createFreshDatabase(DB);
    await createFreshDatabase(WAREHOUSE_DB);
    await sql('postgres', `DROP ROLE IF EXISTS ${ROLE}`, `CREATE ROLE ${ROLE} LOGIN PASSWORD '${ROLE_PASSWORD}'`);
    migrateDatabase(DB);
    seedDatabase(DB);
    useEnvironment(DB, {
      JWT_SECRET: randomBytes(32).toString('hex'),
      ENCRYPTION_KEY: randomUUID().replace(/-/g, ''),
      // No provider of any kind: neither a chat nor an embedding call can be made
      OPENAI_API_KEY: undefined,
      ANTHROPIC_API_KEY: undefined,
      AZURE_OPENAI_API_KEY: undefined,
    });
    await createWarehouse();

    if (graphEnabled) {
      // The shared boot helper has no graph: the real services, on the real Neo4j
      const env: Record<string, unknown> = {
        'neo4j.host': process.env.NEO4J_HOST || '127.0.0.1',
        'neo4j.port': parseInt(process.env.NEO4J_PORT || '7687', 10),
        'neo4j.user': process.env.NEO4J_USER || 'neo4j',
        'neo4j.password': process.env.NEO4J_PASSWORD || 'neo4j',
      };
      const graph = new NeoGraphService({ get: (key: string) => env[key] } as unknown as ConfigService);
      const { NeoOntologyService } = require('../src/ontologies/neo-ontology.service');
      const noEmbeddings = {
        getProvider: () => {
          throw new Error('No embedding provider in this test');
        },
      };
      real = await bootRealApp({
        graphCounts: 'neo4j',
        providers: [
          { provide: NeoGraphService, useValue: graph },
          { provide: NeoOntologyService, useValue: new NeoOntologyService(graph, noEmbeddings, {}) },
        ],
      });
    } else {
      real = await bootRealApp();
    }
    prisma = provider('../src/prisma/prisma.service', 'PrismaService');

    const role = await prisma.role.findUnique({ where: { name: 'admin' } });
    const user = await prisma.user.create({
      data: { email: 'mariana.gutierrez@example.com', displayName: 'Mariana Gutiérrez', userRoles: { create: { roleId: role.id } } },
      include: { userRoles: { include: { role: true } } },
    });
    userId = user.id;
    token = (await provider('../src/auth/auth.service', 'AuthService').generateTokens(user)).accessToken;

    // The small stored model the person starts from
    const { encrypt, getEncryptionKey } = require('../src/common/utils/encryption.util');
    const { checkOssieDocument } = require('../src/semantic-models/agent/osi/ossie-document');
    const { validateAndFixModel } = require('../src/semantic-models/agent/validation/structural-validator');
    const connection = await prisma.dataConnection.create({
      data: {
        name: 'shop warehouse',
        dbType: 'postgresql',
        host: pgSettings.host,
        port: pgSettings.port,
        databaseName: WAREHOUSE_DB,
        username: ROLE,
        encryptedCredential: encrypt(ROLE_PASSWORD, getEncryptionKey()),
        createdByUserId: userId,
      },
    });
    const raw = storedModel();
    expect(validateAndFixModel(raw).fatalIssues).toEqual([]);
    const checked = checkOssieDocument(raw);
    expect(checked.schema.problems).toEqual([]);
    modelId = (
      await prisma.semanticModel.create({
        data: {
          name: 'shop',
          connectionId: connection.id,
          databaseName: WAREHOUSE_DB,
          sources: { create: { connectionId: connection.id, databaseName: WAREHOUSE_DB, key: 'main', position: 0 } },
          status: 'ready',
          model: checked.document,
          createdByUserId: userId,
        },
      })
    ).id;
    await provider('../src/semantic-models/elements/semantic-model-elements.service', 'SemanticModelElementsService').ensureRows(modelId);
  });

  afterAll(async () => {
    try {
      if (real && graphEnabled && ontologyId) {
        await provider<NeoGraphService>('../src/neo-graph/neo-graph.service', 'NeoGraphService').writeTransaction(async (tx) => {
          // By label: only a labelled node is found through its ontologyId index
          for (const label of GRAPH_LABELS) {
            await tx.run(`MATCH (n:${label}) WHERE n.ontologyId = $ontologyId DETACH DELETE n`, { ontologyId });
          }
        });
      }
    } finally {
      await real?.close();
      await dropDatabase(DB);
      await dropDatabase(WAREHOUSE_DB);
      // The role can go once the database that holds its grants is gone
      await sql('postgres', `DROP ROLE IF EXISTS ${ROLE}`);
    }
  });

  // ─── The story ────────────────────────────────────────────────────────────

  it('1. has no model provider, so nothing here can call a model', async () => {
    expect((await call('get', '/llm/providers', 200)).data.providers).toEqual([]);
    const draft = await call('post', model('/elements/draft'), 409, { kind: 'metric', request: 'Share of orders that were returned' });
    expect(draft.code).toBe('LLM_NOT_CONFIGURED');
  });

  it('2. lists the table that is missing and builds its dataset with the foreign key, writing nothing', async () => {
    const before = await version();

    const available = await get(model('/tables/available'));
    expect(available.items.map((t: any) => `${t.schema}.${t.table}`)).toEqual(['public.returns']);

    fromTable = (await call('post', model('/elements/from-table'), 200, { table: 'public.returns' })).data;
    expect(fromTable.fragment).toMatchObject({
      name: 'returns',
      source: `${WAREHOUSE_DB}.public.returns`,
      description: `${TEXT_MARK} table comment`,
    });
    expect(fromTable.fragment.fields.map((f: any) => f.name)).toEqual(['id', 'order_id', 'customer_id', 'reason', 'code', 'refund_amount']);
    expect(fromTable.fragment.unique_keys).toEqual([['code']]);
    expect(fromTable.relationships).toEqual([
      {
        source: 'foreign_key',
        fragment: expect.objectContaining({ from: 'returns', from_columns: ['order_id'], to: 'orders', to_columns: ['id'] }),
      },
    ]);
    expect(await version()).toBe(before);
  });

  // Design record 5.5: `primary_key` comes from the catalog. The login only reads, as AGENTS.md asks of a warehouse role
  it('3. gives the dataset of the table its primary key, for a login that only reads', () => {
    expect(fromTable.fragment.primary_key).toEqual(['id']);
  });

  it('4. checks the dataset and its foreign key, then saves both in one write and accepts them', async () => {
    const relationship = fromTable.relationships[0].fragment;
    expect(await check({ kind: 'dataset', fragment: fromTable.fragment })).toMatchObject({ valid: true, check: { status: 'passed' } });
    expect(await check({ kind: 'relationship', fragment: relationship, datasetFragment: fromTable.fragment })).toMatchObject({
      valid: true,
      check: { status: 'passed' },
    });

    const before = await version();
    const created = await write('post', '/elements', 201, {
      kind: 'dataset',
      fragment: fromTable.fragment,
      relationships: [relationship],
    });
    expect(created.modelVersion).toBe(before + 1);
    expect(created.fields).toHaveLength(6);
    expect(created.relationships).toHaveLength(1);
    for (const e of [created.element, ...created.fields, ...created.relationships]) {
      expect(e).toMatchObject({ origin: 'user', reviewStatus: 'needs_review', checkStatus: 'not_checked' });
    }
    added.dataset = created.element.id;
    added.foreignKey = created.relationships[0].id;
    expect((await get(model('/tables/available'))).items).toEqual([]);

    // A write based on the version before the save is refused
    const stale = await call('patch', model(`/elements/${added.dataset}`), 409, { reviewStatus: 'accepted' }, before);
    expect(stale.code).toBe('MODEL_VERSION_STALE');

    const rechecked = await write('post', `/elements/${added.foreignKey}/recheck`, 200);
    expect(rechecked.element).toMatchObject({ checkStatus: 'passed', reviewStatus: 'needs_review' });
    await write('post', '/elements/bulk', 200, {
      action: 'accept',
      ids: [added.dataset, added.foreignKey, ...created.fields.map((f: any) => f.id)],
    });
    const fields = await get(model('/elements?kind=field&dataset=returns'));
    expect(fields.items.map((f: any) => f.reviewStatus)).toEqual(Array(6).fill('accepted'));
    for (const id of [added.dataset, added.foreignKey]) expect(await element(id)).toMatchObject({ reviewStatus: 'accepted' });
  });

  it('5. adds a relationship by hand: checked with its evidence, created, proved and accepted', async () => {
    const fragment = {
      name: 'returns_to_customers',
      from: 'returns',
      to: 'customers',
      from_columns: ['customer_id'],
      to_columns: ['id'],
      ai_context: { instructions: `${TEXT_MARK} who returned it` },
    };
    const before = await version();
    const checked = await check({ kind: 'relationship', fragment });
    expect(checked).toMatchObject({
      valid: true,
      check: { status: 'passed', evidence: expect.objectContaining({ orphanRows: ORPHAN_RETURNS }) },
      warnings: [expect.objectContaining({ code: 'rows_without_match', count: ORPHAN_RETURNS })],
    });
    expect(await version()).toBe(before);

    added.byHand = (await write('post', '/elements', 201, { kind: 'relationship', fragment })).element.id;
    expect((await write('post', `/elements/${added.byHand}/recheck`, 200)).element.checkStatus).toBe('passed');
    const accepted = await write('patch', `/elements/${added.byHand}`, 200, { reviewStatus: 'accepted' });
    expect(accepted.element.reviewStatus).toBe('accepted');
  });

  it('6. saves a relationship that fails its proof, and refuses to accept it', async () => {
    const fragment = { name: 'orders_by_id', from: 'orders', to: 'customers', from_columns: ['id'], to_columns: ['id'] };
    expect((await check({ kind: 'relationship', fragment })).check).toMatchObject({ status: 'failed', reasonCode: 'join_empty' });

    const id = (await write('post', '/elements', 201, { kind: 'relationship', fragment })).element.id;
    expect((await write('post', `/elements/${id}/recheck`, 200)).element).toMatchObject({
      checkStatus: 'failed',
      reviewStatus: 'needs_review',
    });
    const refused = await call('patch', model(`/elements/${id}`), 409, { reviewStatus: 'accepted' }, await version());
    expect(refused).toMatchObject({ code: 'RELATIONSHIP_NOT_PROVEN', details: { keys: ['orders_by_id'] } });
    expect((await element(id)).reviewStatus).toBe('needs_review');

    // Removed as any element is (design decision 9): it is not part of what follows
    await write('patch', `/elements/${id}`, 200, { reviewStatus: 'rejected' });
    expect((await definition()).relationships.map((r: any) => r.name)).not.toContain('orders_by_id');
  });

  it('7. checks, creates, checks again and accepts a metric over the new dataset', async () => {
    const fragment = { name: 'return_rate', description: `${TEXT_MARK} share of orders returned`, expression: expression(METRIC_FORMULA) };
    expect(await check({ kind: 'metric', fragment })).toMatchObject({
      valid: true,
      check: { status: 'passed', evidence: { checks: expect.objectContaining({ join_path: 'passed', dry_run: 'passed' }) } },
    });

    added.metric = (await write('post', '/elements', 201, { kind: 'metric', fragment })).element.id;
    expect((await write('post', `/elements/${added.metric}/recheck`, 200)).element.checkStatus).toBe('passed');
    const accepted = await write('patch', `/elements/${added.metric}`, 200, { reviewStatus: 'accepted' });
    expect(accepted.element.reviewStatus).toBe('accepted');
  });

  it('8. renames the new dataset: a dry run writes nothing, the save moves every reference', async () => {
    const stored = await element(added.dataset);
    const fragment = { ...stored.fragment, name: 'order_returns' };
    const before = await version();
    const document = await definition();

    const preview = await write('put', `/elements/${added.dataset}`, 200, { fragment, dryRun: true });
    expect(preview.modelVersion).toBe(before);
    expect(preview.dependents.map((d: any) => `${d.kind} ${d.key} ${d.needsEdit}`).sort()).toEqual([
      'metric return_rate false',
      'relationship returns_to_customers false',
      `relationship ${fromTable.relationships[0].fragment.name} false`,
    ]);
    expect(await version()).toBe(before);
    expect(await definition()).toEqual(document);

    const renamed = await write('put', `/elements/${added.dataset}`, 200, { fragment });
    expect(renamed).toMatchObject({
      modelVersion: before + 1,
      element: { id: added.dataset, key: 'order_returns', reviewStatus: 'accepted' },
      dependents: preview.dependents,
    });

    const now = await definition();
    expect(now.datasets.map((d: any) => d.name).sort()).toEqual(['customers', 'order_returns', 'orders']);
    expect(now.relationships.map((r: any) => `${r.from}>${r.to}`).sort()).toEqual([
      'order_returns>customers',
      'order_returns>orders',
      'orders>customers',
    ]);
    expect(now.metrics[0].expression.dialects[0].expression).toBe(RENAMED_FORMULA);
    // The same rows, with their review decisions
    for (const id of [added.foreignKey, added.byHand, added.metric]) {
      expect(await element(id)).toMatchObject({ inModel: true, reviewStatus: 'accepted' });
    }
    const fields = await get(model('/elements?kind=field&dataset=order_returns'));
    expect(fields.items.map((f: any) => f.reviewStatus)).toEqual(Array(6).fill('accepted'));
  });

  itGraph('9. builds the ontology from the model', async () => {
    const created = await call('post', '/ontologies', 201, { name: 'Shop', semanticModelId: modelId });
    ontologyId = created.data.id;
    let status = created.data.status;
    for (let i = 0; i < 600 && status === 'creating'; i += 1) {
      await pause();
      status = (await get(`/ontologies/${ontologyId}`)).status;
    }
    expect(status).toBe('ready');
    // The value index is built in the background and reads the warehouse: it must end before the databases go
    let values = await get(`/ontologies/${ontologyId}/values`);
    for (let i = 0; i < 600 && !(values.state === 'idle' && values.lastRefreshedAt); i += 1) {
      await pause();
      values = await get(`/ontologies/${ontologyId}/values`);
    }
    expect(values.state).toBe('idle');
  });

  itGraph('10. the graph holds the new dataset, relationships and metric', async () => {
    const graph = await get(`/ontologies/${ontologyId}/graph`);
    const names = (label: string) => graph.nodes.filter((n: any) => n.label === label).map((n: any) => n.name).sort();
    const name = new Map<string, string>(graph.nodes.map((n: any) => [n.id, n.name]));
    const edges = (type: string) => graph.edges.filter((e: any) => e.type === type);

    expect(names('Dataset')).toEqual(['customers', 'order_returns', 'orders']);
    expect(names('Metric')).toEqual(['return_rate']);
    const joins = edges('RELATES_TO').map(
      (e: any) => `${name.get(e.source)}.${JSON.parse(e.properties.fromColumns)} > ${name.get(e.target)}.${JSON.parse(e.properties.toColumns)}`,
    );
    expect(joins.sort()).toEqual(['order_returns.customer_id > customers.id', 'order_returns.order_id > orders.id', 'orders.customer_id > customers.id']);
    expect(edges('USES').map((e: any) => `${name.get(e.source)} ${name.get(e.target)}`).sort()).toEqual([
      'return_rate order_returns',
      'return_rate orders',
    ]);
  });

  it('11. wrote audit rows and logs without a row value, a formula or a description', async () => {
    const rows: any[] = await prisma.auditEvent.findMany();
    expect(rows.map((r) => r.action)).toEqual(
      expect.arrayContaining([
        'semantic_model.candidate_checked',
        'semantic_model.element_created',
        'semantic_model.relationship_rechecked',
        'semantic_model.metric_rechecked',
        'semantic_model.element_reviewed',
        'semantic_model.element_replaced',
        ...(graphEnabled ? ['ontology.created'] : []),
      ]),
    );
    const secrets = [TEXT_MARK, ...FORMULA_PARTS, ...ROW_VALUES];
    const audits = JSON.stringify(rows);
    expect(secrets.filter((s) => audits.includes(s))).toEqual([]);
    expect(secrets.filter((s) => real.output.textWithoutTimings.includes(s))).toEqual([]);
    expect(await prisma.llmTrace.count()).toBe(0);
  });
});
