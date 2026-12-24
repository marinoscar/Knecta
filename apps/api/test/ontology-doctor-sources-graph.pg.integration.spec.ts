/**
 * #648 (epic #635): the graph of an ontology over two connections, through the
 * real application over HTTP on a real PostgreSQL and Neo4j. Two warehouse
 * databases, each read by a login of its own.
 *
 * - `GET /api/ontologies/:id/graph` returns the `sourceKey` of each dataset and
 *   `crossSource` of each relationship, after the build and after a rebuild.
 * - A model with one source has `crossSource: false` and the same graph otherwise.
 * - A verified query over one source is created; one across sources is refused.
 *
 * Opt-in: runs only when ONTOLOGY_DOCTOR_IT=1 (PostgreSQL: see
 * helpers/doctor-pg.helper.ts, the user needs CREATEDB and CREATEROLE; Neo4j:
 * NEO4J_HOST, NEO4J_PORT, NEO4J_USER, NEO4J_PASSWORD). It creates and drops
 * databases and logins of its own, and deletes only the nodes of its own
 * ontology ids.
 *
 *   ONTOLOGY_DOCTOR_IT=1 NEO4J_HOST=127.0.0.1 NEO4J_PASSWORD=... \
 *     npx jest --config ./test/jest.config.js ontology-doctor-sources-graph.pg -w 1
 */
import { randomBytes } from 'crypto';
import type { ConfigService } from '@nestjs/config';
import request from 'supertest';
import { NeoGraphService } from '../src/neo-graph/neo-graph.service';
import type { NeoVectorService } from '../src/neo-graph/neo-vector.service';
import { bootRealApp, seedDatabase, useEnvironment, type RealApp } from './helpers/auth-pg.helper';
import {
  createFreshDatabase,
  describeDoctorPg,
  dropDatabase,
  migrateDatabase,
  openClient,
  pgSettings,
} from './helpers/doctor-pg.helper';

const DB = `od_648_graph_${process.pid}`;
const OPS_DB = `${DB}_ops`;
const SHOP_ROLE = `od648g_shop_${process.pid}`;
const OPS_ROLE = `od648g_ops_${process.pid}`;
const PASSWORD = randomBytes(16).toString('hex');

const neo4jEnv: Record<string, unknown> = {
  'neo4j.host': process.env.NEO4J_HOST || '127.0.0.1',
  'neo4j.port': parseInt(process.env.NEO4J_PORT || '7687', 10),
  'neo4j.user': process.env.NEO4J_USER || 'neo4j',
  'neo4j.password': process.env.NEO4J_PASSWORD || 'neo4j',
};

const expression = (text: string) => ({ dialects: [{ dialect: 'ANSI_SQL', expression: text }] });
const vendor = (knecta: object) => [{ vendor_name: 'COMMON', data: JSON.stringify({ knecta }) }];
const dataset = (name: string, source: string, fields: string[], sourceKey?: string) => ({
  name,
  source,
  primary_key: [fields[0]],
  fields: fields.map((f) => ({ name: f, expression: expression(f) })),
  ...(sourceKey ? { custom_extensions: vendor({ source_key: sourceKey }) } : {}),
});
const relationship = (name: string, to: string) => ({
  name,
  from: 'orders',
  from_columns: ['account_code'],
  to,
  to_columns: ['account_code'],
});
const orderTotal = { name: 'order_total', expression: expression('SUM(orders.amount)') };

const ORDERS = ['order_id', 'account_code', 'amount'];
const TWO_SOURCES = {
  semantic_model: [
    {
      name: 'commercial',
      datasets: [
        dataset('orders', `${DB}.sales.orders`, ORDERS, 'shop'),
        dataset('accounts', `${OPS_DB}.crm.accounts`, ['account_code', 'owner_name'], 'ops'),
      ],
      relationships: [relationship('orders_to_accounts', 'accounts')],
      metrics: [
        orderTotal,
        { name: 'amount_per_account', expression: expression('SUM(orders.amount) / COUNT(accounts.account_code)') },
      ],
    },
  ],
};
/** As a model of one connection is: no `source_key` in the document. */
const ONE_SOURCE = {
  semantic_model: [
    {
      name: 'shop_only',
      datasets: [
        dataset('orders', `${DB}.sales.orders`, ORDERS),
        dataset('customers', `${DB}.sales.customers`, ['account_code', 'customer_name']),
      ],
      relationships: [relationship('orders_to_customers', 'customers')],
      metrics: [orderTotal],
    },
  ],
};

const DATASET_PROPERTIES = [
  'aiContext',
  'description',
  'label',
  'name',
  'ontologyId',
  'primaryKey',
  'source',
  'sourceKey',
  'synonyms',
  'uniqueKeys',
  'yaml',
];
const RELATIONSHIP_PROPERTIES = ['aiContext', 'crossSource', 'from', 'fromColumns', 'name', 'to', 'toColumns', 'yaml'];

interface Graph {
  nodes: Array<{ id: string; label: string; name: string; properties: Record<string, any> }>;
  edges: Array<{ id: string; source: string; target: string; type: string; properties: Record<string, any> }>;
}

describeDoctorPg('The graph of an ontology over two connections on PostgreSQL and Neo4j (#648)', () => {
  jest.setTimeout(400_000);

  let a: RealApp;
  let neoGraph: NeoGraphService;
  let prisma: any;
  let runs: any;
  let admin: string;
  let twoSourceModelId: string;
  let oneSourceModelId: string;
  /** The ontology over two connections, built by the first test. */
  let ontologyId: string;
  const ontologyIds: string[] = [];

  async function sql(database: string, ...statements: string[]): Promise<void> {
    const client = await openClient(database);
    try {
      for (const statement of statements) await client.query(statement);
    } finally {
      await client.end();
    }
  }

  const dropRoles = () => sql('postgres', `DROP ROLE IF EXISTS ${SHOP_ROLE}`, `DROP ROLE IF EXISTS ${OPS_ROLE}`);

  const http = () => request(a.app.getHttpServer());
  const auth = (r: request.Test) => r.set('Authorization', `Bearer ${admin}`);

  const cypher = (statement: string, id: string) =>
    neoGraph.writeTransaction(async (tx) => {
      await tx.run(statement, { ontologyId: id });
    });

  /** Creates the ontology and waits for the whole background build. */
  async function build(semanticModelId: string, name: string): Promise<string> {
    const res = await auth(http().post('/api/ontologies')).send({ name, semanticModelId });
    expect(res.status).toBe(201);
    const id: string = res.body.data.id;
    ontologyIds.push(id);
    // The audit row is written last, after the business seed
    for (let i = 0; i < 600; i++) {
      if (await prisma.auditEvent.findFirst({ where: { action: 'ontology.created', targetId: id } })) break;
      await new Promise((done) => setTimeout(done, 200));
    }
    const built = await auth(http().get(`/api/ontologies/${id}`));
    expect(built.body.data).toMatchObject({ status: 'ready', errorMessage: null });
    return id;
  }

  async function graphOf(id: string): Promise<Graph> {
    const res = await auth(http().get(`/api/ontologies/${id}/graph`));
    expect(res.status).toBe(200);
    return res.body.data;
  }

  const datasetsOf = (graph: Graph) =>
    Object.fromEntries(graph.nodes.filter((n) => n.label === 'Dataset').map((n) => [n.name, n.properties]));
  const relationsOf = (graph: Graph) => graph.edges.filter((e) => e.type === 'RELATES_TO').map((e) => e.properties);
  const countBy = <T>(rows: T[], key: (row: T) => string) =>
    rows.reduce<Record<string, number>>((all, row) => ({ ...all, [key(row)]: (all[key(row)] ?? 0) + 1 }), {});

  /** The graph without the element ids, which a rebuild changes. */
  function content(graph: Graph): string[] {
    const nameOf = new Map(graph.nodes.map((n) => [n.id, `${n.label}:${n.properties.datasetName ?? ''}.${n.name}`]));
    const sorted = (p: Record<string, unknown>) => JSON.stringify(p, Object.keys(p).sort());
    return [
      ...graph.nodes.map((n) => `${nameOf.get(n.id)} ${sorted(n.properties)}`),
      ...graph.edges.map((e) => `${nameOf.get(e.source)}-${e.type}->${nameOf.get(e.target)} ${sorted(e.properties)}`),
    ].sort();
  }

  function expectTwoSources(graph: Graph): void {
    const datasets = datasetsOf(graph);
    expect(Object.keys(datasets).sort()).toEqual(['accounts', 'orders']);
    expect(datasets.orders).toMatchObject({ sourceKey: 'shop', source: `${DB}.sales.orders` });
    expect(datasets.accounts).toMatchObject({ sourceKey: 'ops', source: `${OPS_DB}.crm.accounts` });
    expect(relationsOf(graph)).toEqual([
      expect.objectContaining({
        name: 'orders_to_accounts',
        crossSource: true,
        fromColumns: '["account_code"]',
        toColumns: '["account_code"]',
      }),
    ]);
  }

  beforeAll(async () => {
    await createFreshDatabase(DB);
    await createFreshDatabase(OPS_DB);
    await dropRoles();
    migrateDatabase(DB);
    seedDatabase(DB);
    useEnvironment(DB, {});
    for (const role of [SHOP_ROLE, OPS_ROLE]) await sql('postgres', `CREATE ROLE ${role} LOGIN PASSWORD '${PASSWORD}'`);
    await sql(
      DB,
      'CREATE SCHEMA sales',
      'CREATE TABLE sales.orders (order_id integer, account_code text, amount numeric)',
      'CREATE TABLE sales.customers (account_code text, customer_name text)',
      `GRANT USAGE ON SCHEMA sales TO ${SHOP_ROLE}`,
      `GRANT SELECT ON ALL TABLES IN SCHEMA sales TO ${SHOP_ROLE}`,
    );
    await sql(
      OPS_DB,
      'CREATE SCHEMA crm',
      'CREATE TABLE crm.accounts (account_code text, owner_name text)',
      `GRANT USAGE ON SCHEMA crm TO ${OPS_ROLE}`,
      `GRANT SELECT ON crm.accounts TO ${OPS_ROLE}`,
    );

    // The real graph, in place of the mocks bootRealApp puts in. No embeddings:
    // a vector index of this provider's size would outlive the spec.
    const { NeoOntologyService } = require('../src/ontologies/neo-ontology.service');
    const { EmbeddingService } = require('../src/embedding/embedding.service');
    const { ValueIndexService } = require('../src/ontologies/value-index/value-index.service');
    neoGraph = new NeoGraphService({ get: (key: string) => neo4jEnv[key] } as unknown as ConfigService);
    const embeddings = { getProvider: () => ({ generateEmbedding: async () => [1, 0, 0] }) };
    a = await bootRealApp({
      graphCounts: 'neo4j',
      providers: [
        // The application connects and closes it
        { provide: NeoGraphService, useValue: neoGraph },
        {
          provide: NeoOntologyService,
          useValue: new NeoOntologyService(neoGraph, embeddings, {} as NeoVectorService),
        },
        { provide: EmbeddingService, useValue: embeddings },
        { provide: ValueIndexService, useValue: { scheduleRefresh: async () => undefined } },
      ],
    });

    const { PrismaService } = require('../src/prisma/prisma.service');
    const { DoctorRunService } = require('../src/ontologies/doctor/doctor-run.service');
    const { AuthService } = require('../src/auth/auth.service');
    const { encrypt, getEncryptionKey } = require('../src/common/utils/encryption.util');
    prisma = a.module.get(PrismaService);
    runs = a.module.get(DoctorRunService);

    const { id: roleId } = await prisma.role.findUnique({ where: { name: 'admin' } });
    const owner = await prisma.user.create({
      data: { email: 'owner@example.com', userRoles: { create: { roleId } } },
      include: { userRoles: { include: { role: true } } },
    });
    admin = (await a.module.get(AuthService).generateTokens(owner)).accessToken;

    const connection = (name: string, databaseName: string, username: string) =>
      prisma.dataConnection.create({
        data: {
          name,
          dbType: 'postgresql',
          host: pgSettings.host,
          port: pgSettings.port,
          databaseName,
          username,
          encryptedCredential: encrypt(PASSWORD, getEncryptionKey()),
          createdByUserId: owner.id,
        },
      });
    const shop = await connection('Shop', DB, SHOP_ROLE);
    const ops = await connection('Operations', OPS_DB, OPS_ROLE);
    const shopSource = { key: 'shop', connectionId: shop.id, databaseName: DB, position: 0 };
    const semanticModel = async (name: string, model: object, sources: object[]) =>
      (
        await prisma.semanticModel.create({
          data: {
            name,
            connectionId: shop.id,
            databaseName: DB,
            sources: { create: sources },
            status: 'ready',
            model,
            createdByUserId: owner.id,
          },
        })
      ).id as string;
    twoSourceModelId = await semanticModel('two', TWO_SOURCES, [
      shopSource,
      { key: 'ops', connectionId: ops.id, databaseName: OPS_DB, position: 1 },
    ]);
    oneSourceModelId = await semanticModel('one', ONE_SOURCE, [shopSource]);
  });

  afterAll(async () => {
    try {
      if (a) {
        // A rebuild starts a check-up of its own
        const live = { where: { status: { in: ['queued', 'running'] } } };
        for (const { id } of await prisma.ontologyDoctorRun.findMany(live)) await runs.waitForIdle(id);
        if (ontologyIds.length > 0) {
          await neoGraph.writeTransaction(async (tx) => {
            // By label: only a labelled node is found through its ontologyId index
            for (const label of ['Dataset', 'Field', 'Metric', 'OntologyMeta', 'Concept', 'ConceptRelationship']) {
              await tx.run(`MATCH (n:${label}) WHERE n.ontologyId IN $ontologyIds DETACH DELETE n`, { ontologyIds });
            }
          });
        }
      }
    } finally {
      if (a) await a.close();
      else await neoGraph?.onModuleDestroy();
      await dropDatabase(OPS_DB);
      await dropDatabase(DB);
      await dropRoles();
    }
  });

  it('builds an ontology whose graph says the source of each dataset and of the relationship', async () => {
    ontologyId = await build(twoSourceModelId, 'two sources');
    const graph = await graphOf(ontologyId);

    expectTwoSources(graph);
    expect(countBy(graph.nodes, (n) => n.label)).toEqual({ Dataset: 2, Field: 5, Metric: 2 });
    expect(countBy(graph.edges, (e) => e.type)).toEqual({ HAS_FIELD: 5, RELATES_TO: 1, USES: 3 });
    for (const properties of Object.values(datasetsOf(graph))) {
      expect(Object.keys(properties).sort()).toEqual(DATASET_PROPERTIES);
    }
    expect(Object.keys(relationsOf(graph)[0]).sort()).toEqual(RELATIONSHIP_PROPERTIES);
  });

  it('writes the sources again when a graph without them is rebuilt', async () => {
    const before = content(await graphOf(ontologyId));
    // A graph built before #648 has neither property
    await cypher('MATCH (d:Dataset {ontologyId: $ontologyId}) REMOVE d.sourceKey', ontologyId);
    await cypher('MATCH (:Dataset {ontologyId: $ontologyId})-[r:RELATES_TO]->() REMOVE r.crossSource', ontologyId);
    const old = await graphOf(ontologyId);
    expect(datasetsOf(old).orders).not.toHaveProperty('sourceKey');
    expect(relationsOf(old)[0]).not.toHaveProperty('crossSource');

    const res = await auth(http().post(`/api/ontologies/${ontologyId}/rebuild`));
    expect(res.status).toBe(202);
    // The rebuild runs in the background (#696); its audit row is written last
    for (let i = 0; i < 600; i++) {
      if (await prisma.auditEvent.findFirst({ where: { action: 'ontology.rebuilt', targetId: ontologyId } })) break;
      await new Promise((done) => setTimeout(done, 200));
    }
    const built = await auth(http().get(`/api/ontologies/${ontologyId}`));
    expect(built.body.data).toMatchObject({ status: 'ready', errorMessage: null });

    const rebuilt = await graphOf(ontologyId);
    expectTwoSources(rebuilt);
    expect(content(rebuilt)).toEqual(before);
  });

  it('builds a model with one source with no relationship across sources', async () => {
    const graph = await graphOf(await build(oneSourceModelId, 'one source'));

    expect(Object.values(datasetsOf(graph)).map((p) => p.sourceKey)).toEqual(['shop', 'shop']);
    expect(relationsOf(graph)).toEqual([expect.objectContaining({ name: 'orders_to_customers', crossSource: false })]);
    for (const node of graph.nodes) expect(node.properties).not.toHaveProperty('crossSource');
    expect(countBy(graph.nodes, (n) => n.label)).toEqual({ Dataset: 2, Field: 5, Metric: 1 });
    expect(countBy(graph.edges, (e) => e.type)).toEqual({ HAS_FIELD: 5, RELATES_TO: 1, USES: 1 });
    for (const properties of Object.values(datasetsOf(graph))) {
      expect(Object.keys(properties).sort()).toEqual(DATASET_PROPERTIES);
    }
  });

  it('creates a verified query over one source and refuses one across sources', async () => {
    const create = (text: string) =>
      auth(http().post(`/api/ontologies/${ontologyId}/verified-queries`)).send({ question: 'How many?', sql: text });

    // Only the ops login reads crm.accounts, so passing shows where it ran
    for (const text of ['SELECT count(*) AS n FROM sales.orders', 'SELECT count(*) AS n FROM crm.accounts']) {
      const res = await create(text);
      expect(res.status).toBe(201);
      expect(res.body.data).toMatchObject({ status: 'active', sourceKey: null });
    }

    const across = await create(
      'SELECT count(*) AS n FROM sales.orders o JOIN crm.accounts a ON a.account_code = o.account_code',
    );
    expect({ status: across.status, code: across.body.code, details: across.body.details }).toEqual({
      status: 422,
      code: 'VERIFIED_QUERY_CROSS_SOURCE',
      details: { sourceKeys: ['shop', 'ops'] },
    });
    expect(await prisma.dataAgentVerifiedQuery.count({ where: { ontologyId } })).toBe(2);
  });
});
