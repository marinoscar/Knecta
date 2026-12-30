/**
 * OSL.1 (#1504): `GET /api/ontologies/:id/data-link` and
 * `GET /api/semantic-models/:id/ontologies` through the real HTTP application
 * on a real PostgreSQL and a real Neo4j. Opt-in; CI runs it in the job
 * `model-integration`:
 *
 *   DATA_LINK_IT_DATABASE=knecta_data_link NEO4J_PASSWORD=... \
 *     npx jest --config ./test/jest.config.js 'data-link\.pg'
 *
 * The connection comes from AUTH_E2E_PG_* and NEO4J_*. The spec drops and
 * creates the database named, and deletes its graphs from Neo4j.
 */
import { randomUUID } from 'crypto';
import { JwtService } from '@nestjs/jwt';
import type { PrismaService } from '../src/prisma/prisma.service';
import { hashSemanticModel } from '../src/semantic-models/utils/semantic-model-hash';
import { ApiClient, bootRealApp, createFreshDatabase, dropDatabase, migrateDatabase, seedDatabase, useEnvironment, type RealApp } from './helpers/auth-pg.helper';

const database = process.env.DATA_LINK_IT_DATABASE;
const maybe = database ? describe : describe.skip;

interface Person {
  id: string;
  token: string;
}

const field = (name: string) => ({ name, expression: { dialects: [{ dialect: 'ANSI_SQL', expression: name }] } });
const dataset = (name: string, source: string, fields: string[], more: object = {}) => ({ name, source, fields: fields.map(field), ...more });
const knecta = (values: object) => ({ custom_extensions: [{ vendor_name: 'COMMON', data: JSON.stringify({ knecta: values }) }] });

/**
 * Two connections and a dataset from a query. `domainText` is the description of
 * a business domain, display only: the one kind of description the model hash
 * leaves out. The description of a dataset, field or metric is part of the hash.
 */
const modelOf = (domainText: string, datasets = DATASETS) => ({
  version: '0.1.1',
  semantic_model: [{ name: 'compras', datasets, relationships: [], metrics: [], ...knecta({ domains: [{ name: 'Sales', description: domainText }] }) }],
});

const DATASETS = [
  dataset('customers', 'shop.public.customers', ['id', 'name']),
  dataset('invoices', 'finance.public.invoices', ['id']),
  dataset('recent_orders', 'SELECT id FROM public.orders', ['id'], knecta({ source_kind: 'query', source_keys: ['shop'] })),
];
/** Stored in the model after the graph was built. */
const ADDED = dataset('payments', 'finance.public.payments', ['id']);

maybe('data link and ontologies of a model on PostgreSQL and Neo4j (#1504)', () => {
  let real: RealApp;
  let api: ApiClient;
  let prisma: PrismaService;
  const people = {} as Record<'owner' | 'reader' | 'nobody' | 'noOntologies', Person>;
  const graphs: string[] = [];
  let semanticModelId: string;
  let ontologyId: string;
  let secondId: string;
  let aloneId: string;
  let builtModel: object;

  const person = async (displayName: string, role: string): Promise<Person> => {
    const { id: roleId } = await prisma.role.findUniqueOrThrow({ where: { name: role } });
    const email = `${randomUUID()}@example.com`;
    const { id } = await prisma.user.create({ data: { email, displayName, userRoles: { create: { roleId } } } });
    return { id, token: real.module.get(JwtService, { strict: false }).sign({ sub: id, email, roles: [role] }) };
  };

  const get = (who: Person, path: string) => api.send('get', `/api${path}`, { token: who.token });
  const ok = async (who: Person, path: string) => {
    const res = await get(who, path);
    expect([res.status, res.status === 200 ? '' : res.text]).toEqual([200, '']);
    return res.body.data;
  };
  const write = async (method: 'post' | 'put', path: string, body: object) => {
    const res = await api.send(method, `/api${path}`, { token: people.owner.token, body });
    expect([res.status, res.status < 300 ? '' : res.text]).toEqual([res.status, '']);
  };
  const dataLink = (who: Person, id = ontologyId) => ok(who, `/ontologies/${id}/data-link`);
  const ontologiesOf = (who: Person, id = semanticModelId) => ok(who, `/semantic-models/${id}/ontologies`);
  const storeModel = (model: object) => prisma.semanticModel.update({ where: { id: semanticModelId }, data: { model, modelVersion: { increment: 1 } } });
  const setHash = (sourceModelHash: string | null) => prisma.ontology.update({ where: { id: ontologyId }, data: { sourceModelHash } });

  beforeAll(async () => {
    await createFreshDatabase(database!);
    migrateDatabase(database!);
    seedDatabase(database!);
    useEnvironment(database!, { OPENAI_API_KEY: undefined, ANTHROPIC_API_KEY: undefined, AZURE_OPENAI_API_KEY: undefined });
    real = await bootRealApp({ graph: 'neo4j' });
    api = new ApiClient(real.app);
    /* eslint-disable @typescript-eslint/no-var-requires */
    prisma = real.module.get(require('../src/prisma/prisma.service').PrismaService, { strict: false });
    const { NeoOntologyService } = require('../src/ontologies/neo-ontology.service');
    /* eslint-enable @typescript-eslint/no-var-requires */

    // A role that reads semantic models and no ontology
    const read = await prisma.permission.findUniqueOrThrow({ where: { name: 'semantic_models:read' } });
    await prisma.role.create({ data: { name: 'models_only', rolePermissions: { create: [{ permissionId: read.id }] } } });
    people.owner = await person('Olga Dueña', 'contributor');
    people.reader = await person('Ulises Uso', 'contributor');
    people.nobody = await person('Nora Nadie', 'contributor');
    people.noOntologies = await person('Paco Permisos', 'models_only');

    const connection = async (name: string, databaseName: string) =>
      (await prisma.dataConnection.create({ data: { name, dbType: 'postgresql', host: '127.0.0.1', port: 1, databaseName, ownerUserId: people.owner.id } })).id;
    const sources = [
      { key: 'shop', connectionId: await connection('Ventas', 'shop'), databaseName: 'shop', position: 0 },
      { key: 'finance', connectionId: await connection('Finanzas', 'finance'), databaseName: 'finance', position: 1 },
    ];
    builtModel = modelOf('Where we sell');
    const useBy = (...who: Person[]) => ({ create: who.map((p) => ({ subject: 'user' as const, level: 'use' as const, userId: p.id })) });
    semanticModelId = (
      await prisma.semanticModel.create({
        data: {
          name: 'Compras',
          status: 'ready',
          model: builtModel,
          connectionId: sources[0].connectionId,
          databaseName: 'shop',
          ownerUserId: people.owner.id,
          sources: { create: sources },
          grants: useBy(people.noOntologies),
        },
      })
    ).id;

    const ontology = async (name: string, semanticModel: string | null, grants: Person[]) => {
      const { id } = await prisma.ontology.create({
        data: {
          name,
          status: 'ready',
          semanticModelId: semanticModel,
          sourceModelHash: semanticModel ? hashSemanticModel(builtModel) : null,
          ownerUserId: people.owner.id,
          grants: useBy(...grants),
        },
      });
      return id;
    };
    ontologyId = await ontology('Compras', semanticModelId, [people.reader]);
    secondId = await ontology('Privada', semanticModelId, []);
    aloneId = await ontology('Solo conceptos', null, [people.reader]);

    graphs.push(ontologyId);
    await real.module.get(NeoOntologyService, { strict: false }).loadGraph(ontologyId, builtModel, { sources });

    const concepts = `/ontologies/${ontologyId}/business/concepts`;
    graphs.push(secondId, aloneId);
    await write('post', concepts, { name: 'Customer', type: 'EntityType', description: 'A buyer of ours.' });
    await write('put', `${concepts}/Customer/mapping`, { object_mappings: [{ expression: 'customers.id' }] });
    await write('post', concepts, { name: 'Contract', type: 'EntityType' });
    await write('post', concepts, { name: 'Code', type: 'ValueType', extends: ['String'] });
  }, 180_000);

  afterAll(async () => {
    if (real) {
      const { NeoOntologyService } = require('../src/ontologies/neo-ontology.service');
      const neo = real.module.get(NeoOntologyService, { strict: false });
      for (const id of graphs) await neo.deleteGraph(id);
      await real.close();
    }
    await dropDatabase(database!);
  }, 60_000);

  afterEach(async () => {
    await storeModel(builtModel);
    await setHash(hashSemanticModel(builtModel));
  });

  describe('GET /ontologies/:id/data-link', () => {
    it('lists the tables of the model with their connection, a query dataset among them', async () => {
      const answer = await dataLink(people.owner);
      expect(answer.semanticModel).toMatchObject({ id: semanticModelId, name: 'Compras', canEdit: true });
      expect(answer.graph).toBe('current');
      expect(answer.sources).toEqual([
        { key: 'shop', connectionName: 'Ventas', dbType: 'postgresql', databaseName: 'shop' },
        { key: 'finance', connectionName: 'Finanzas', dbType: 'postgresql', databaseName: 'finance' },
      ]);
      expect(answer.tables).toEqual([
        { name: 'customers', kind: 'table', sourceKey: 'shop', fieldCount: 2, inGraph: true },
        { name: 'invoices', kind: 'table', sourceKey: 'finance', fieldCount: 1, inGraph: true },
        { name: 'recent_orders', kind: 'query', sourceKey: 'shop', fieldCount: 1, inGraph: true },
      ]);
      expect(answer).toMatchObject({ notInGraph: 0, truncated: false });
      expect(JSON.stringify(answer)).not.toContain('SELECT');
    });

    it('stays current when a description changes and the hash does not (a business domain)', async () => {
      const before = await dataLink(people.owner);
      await storeModel(modelOf('Where we sell and ship'));
      const after = await dataLink(people.owner);
      expect(after.semanticModel.version).toBeGreaterThan(before.semanticModel.version);
      expect(after.graph).toBe('current');
    });

    it('is out of date when the hash differs, and counts the tables the graph does not have', async () => {
      await storeModel(modelOf('Where we sell', [...DATASETS, ADDED]));
      const answer = await dataLink(people.owner);
      expect(answer.graph).toBe('out_of_date');
      expect(answer.notInGraph).toBe(1);
      expect(answer.tables[3]).toEqual({ name: 'payments', kind: 'table', sourceKey: 'finance', fieldCount: 1, inGraph: false });
    });

    it('is out of date when the description of a dataset changes: it is part of the hash', async () => {
      await storeModel(modelOf('Where we sell', [{ ...DATASETS[0], description: 'People who buy' }, ...DATASETS.slice(1)] as typeof DATASETS));
      expect((await dataLink(people.owner)).graph).toBe('out_of_date');
    });

    it('is unknown without a stored hash', async () => {
      await setHash(null);
      expect((await dataLink(people.owner)).graph).toBe('unknown');
    });

    it('answers no model for an ontology with concepts only', async () => {
      expect(await dataLink(people.reader, aloneId)).toEqual({ semanticModel: null, graph: 'unknown', sources: [], tables: [], notInGraph: 0, truncated: false });
    });

    it('hides a model the person may not use, and gives the tables of the graph without a source', async () => {
      await storeModel(modelOf('Where we sell', [...DATASETS, ADDED]));
      const answer = await dataLink(people.reader);
      expect(answer).toEqual({
        semanticModel: { hidden: true },
        graph: 'out_of_date',
        sources: [],
        tables: [
          { name: 'customers', kind: 'table', sourceKey: null, fieldCount: 2, inGraph: true },
          { name: 'invoices', kind: 'table', sourceKey: null, fieldCount: 1, inGraph: true },
          { name: 'recent_orders', kind: 'query', sourceKey: null, fieldCount: 1, inGraph: true },
        ],
        notInGraph: 0,
        truncated: false,
      });
      expect(JSON.stringify(answer)).not.toMatch(/Ventas|Finanzas|Compras|payments/);
    });
  });

  describe('GET /semantic-models/:id/ontologies', () => {
    it('lists the reachable ontologies with their concepts per table, as the business summary counts them', async () => {
      const answer = await ontologiesOf(people.owner);
      expect(answer.hidden).toBe(0);
      expect(answer.items.map((i: { name: string }) => i.name)).toEqual(['Compras', 'Privada']);
      expect(answer.items[0]).toEqual({
        id: ontologyId,
        name: 'Compras',
        status: 'ready',
        graph: 'current',
        canEdit: true,
        dataAgentEnabled: expect.any(Boolean),
        concepts: { total: 2, withData: 1 },
      });
      const { status } = await ok(people.owner, `/ontologies/${ontologyId}/business/summary`);
      expect(answer.items[0].concepts).toEqual({
        total: status.none + status.partial + status.conflicting + status.mapped,
        withData: status.partial + status.mapped,
      });
      expect(answer.tables).toEqual([
        { dataset: 'customers', concepts: [{ ontologyId, name: 'Customer', displayName: 'Customer' }] },
        { dataset: 'invoices', concepts: [] },
        { dataset: 'recent_orders', concepts: [] },
      ]);
      expect(JSON.stringify(answer)).not.toContain('A buyer of ours');
    });

    it('tells the graph of each ontology by its hash', async () => {
      await setHash(null);
      expect((await ontologiesOf(people.owner)).items.map((i: { graph: string }) => i.graph)).toEqual(['unknown', 'current']);
      await storeModel(modelOf('Where we sell', [...DATASETS, ADDED]));
      expect((await ontologiesOf(people.owner)).items.map((i: { graph: string }) => i.graph)).toEqual(['unknown', 'out_of_date']);
    });

    it('counts an ontology the person cannot reach, without its name', async () => {
      const shared = await prisma.accessGrant.create({ data: { subject: 'user', level: 'use', userId: people.reader.id, semanticModelId } });
      try {
        const answer = await ontologiesOf(people.reader);
        expect(answer.hidden).toBe(1);
        expect(answer.items.map((i: { id: string; canEdit: boolean }) => [i.id, i.canEdit])).toEqual([[ontologyId, false]]);
        expect(JSON.stringify(answer)).not.toMatch(new RegExp(`Privada|${secondId}`));
      } finally {
        await prisma.accessGrant.delete({ where: { id: shared.id } });
      }
    });

    it('counts every ontology without ontologies:read, and names none', async () => {
      expect(await ontologiesOf(people.noOntologies)).toEqual({ items: [], hidden: 2, tables: [] });
    });
  });

  describe('no access', () => {
    const answerOf = (res: { status: number; body: { code?: string; message?: string } }, id: string) => [
      res.status,
      res.body.code,
      res.body.message?.split(id).join('<id>'),
    ];

    it.each([
      ['/ontologies/:id/data-link', () => ontologyId],
      ['/semantic-models/:id/ontologies', () => semanticModelId],
    ])('%s is 404 as for an unknown id', async (path, existing) => {
      const unknown = randomUUID();
      const refused = await get(people.nobody, path.replace(':id', existing()));
      const missing = await get(people.nobody, path.replace(':id', unknown));
      expect(refused.status).toBe(404);
      expect(answerOf(refused, existing())).toEqual(answerOf(missing, unknown));
    });

    it('is 403 on the data link for a role without ontologies:read', async () => {
      expect((await get(people.noOntologies, `/ontologies/${ontologyId}/data-link`)).status).toBe(403);
    });
  });
});
