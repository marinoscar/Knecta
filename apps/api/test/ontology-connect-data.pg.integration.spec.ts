/**
 * BF.9 (#1236): data for an ontology that was made from its concepts, through
 * the real HTTP application on a real PostgreSQL: connecting a semantic model,
 * the suggestions, applying them, and what the change history says of both.
 *
 * Runs only when CHANGE_HISTORY_IT_DATABASE names a throwaway database with all
 * migrations applied. With NEO4J_HOST the graph is a real Neo4j; without it
 * every write of the graph is lost.
 */
import { randomUUID } from 'crypto';
import { Prisma, type PrismaClient } from '@prisma/client';
import request from 'supertest';
import { businessStateOf } from '../src/change-history/business-history';
import { loadState } from '../src/change-history/change-store';
import { stateHash } from '../src/change-history/rebuild';
import { ResponseSchemas } from './helpers/response-schema.helper';
import { bootRealApp, seedDatabase, useEnvironment, type RealApp } from './helpers/auth-pg.helper';
import { model, PROCUREMENT_MODEL, SUPPLIER_CONCEPTS, table } from './helpers/supplier-mapping.fixture';

const database = process.env.CHANGE_HISTORY_IT_DATABASE;
const describeIfDb = database ? describe : describe.skip;

describeIfDb('Data for an ontology made from its concepts (PostgreSQL integration, #1236)', () => {
  jest.setTimeout(120_000);
  let real: RealApp;
  let db: PrismaClient;
  let reference: ResponseSchemas;
  let userId: string;
  let connectionId: string;
  const tokens: Record<string, string> = {};
  const users: string[] = [];
  const created: string[] = [];

  const provider = <T = any>(path: string, name: string): T => real.module.get(require(path)[name], { strict: false });
  const graph = () => provider('../src/neo-graph/neo-graph.service', 'NeoGraphService');

  interface Sent { body?: object; ifMatch?: string | number; as?: string; query?: object }
  const send = async (method: 'get' | 'post' | 'put' | 'patch' | 'delete', path: string, { body, ifMatch, as = 'admin', query }: Sent = {}) => {
    let sent = request(real.app.getHttpServer())[method](`/api${path}`).set('Authorization', `Bearer ${tokens[as]}`);
    if (query) sent = sent.query(query);
    if (ifMatch !== undefined) sent = sent.set('If-Match', `"${ifMatch}"`);
    return body ? sent.send(body) : sent;
  };
  const answered = async (status: number, ...args: Parameters<typeof send>) => {
    const res = await send(...args);
    expect({ status: res.status, body: res.status === status ? '' : res.text }).toEqual({ status, body: '' });
    return res.body.data;
  };
  const refused = async (status: number, code: string, ...args: Parameters<typeof send>) => {
    const res = await send(...args);
    expect({ status: res.status, code: res.body.code }).toEqual({ status, code });
    return res.body;
  };
  /** The answer is what the API reference says. */
  const documented = async (status: number, method: 'post' | 'put', template: string, id: string, options: Sent) => {
    const res = await send(method, template.replace('{id}', id), options);
    expect({ status: res.status, body: res.status === status ? '' : res.text }).toEqual({ status, body: '' });
    expect(reference.problems(method, `/api${template}`, status, res.body)).toEqual([]);
    return res.body.data;
  };

  const newModel = async (document: object | null = PROCUREMENT_MODEL, status = 'ready'): Promise<{ id: string; name: string }> =>
    db.semanticModel.create({ data: { name: `Compras ${randomUUID()}`, connectionId, databaseName: 'erp', status, model: document as any }, select: { id: true, name: true } });
  const newOntology = async (concepts: object[] | null = SUPPLIER_CONCEPTS): Promise<string> => {
    const { id } = await answered(201, 'post', '/ontologies', { body: { name: 'Proveedores' } });
    created.push(id);
    if (concepts) await answered(200, 'post', `/ontologies/${id}/business/import`, { body: { mode: 'merge', ontology: { version: '0.3.0.dev0', name: 'Proveedores', concepts } } });
    return id;
  };
  const connect = (id: string, semanticModelId: string) => documented(202, 'put', '/ontologies/{id}/semantic-model', id, { body: { semanticModelId } });
  const settled = async (id: string) => {
    for (let i = 0; i < 600; i++) {
      const ontology = await answered(200, 'get', `/ontologies/${id}`);
      if (ontology.status !== 'creating' && ontology.build?.status !== 'running') return ontology;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error('the build did not end');
  };
  const connected = async (concepts: object[] | null = SUPPLIER_CONCEPTS, document: object = PROCUREMENT_MODEL) => {
    const id = await newOntology(concepts);
    const semanticModel = await newModel(document);
    await connect(id, semanticModel.id);
    expect((await settled(id)).status).toBe('ready');
    return { id, semanticModel };
  };
  const layerVersion = async (id: string) => (await answered(200, 'get', `/ontologies/${id}/business`)).version ?? (await db.ontologyBusinessModel.findUniqueOrThrow({ where: { ontologyId: id } })).version;
  const conceptsOf = (id: string) => db.ontologyConcept.findMany({ where: { ontologyId: id }, orderBy: { position: 'asc' }, include: { relationships: { orderBy: { position: 'asc' } }, mapping: true } });
  /** Every recorded version rebuilds to its hash, and the last one is the layer. */
  const rebuildsToTheLayer = async (id: string) => {
    const versions = await db.changeVersion.findMany({ where: { ontologyId: id }, orderBy: { version: 'asc' } });
    for (const v of versions) expect(stateHash(await loadState(db, { ontologyId: id }, v.version))).toBe(v.stateHash);
    const layer = await provider('../src/ontologies/business/business-ontology-read.service', 'BusinessOntologyReadService').loadLayer(id);
    expect(stateHash(businessStateOf(layer))).toBe(versions.at(-1)!.stateHash);
    return versions;
  };
  /** The confirmed suggestions, as the page sends them. */
  const confirmed = (items: any[]) =>
    items.filter((i) => i.suggestion).map(({ concept, suggestion }) => ({
      concept,
      dataset: suggestion.dataset,
      fields: suggestion.attributes.filter((a: any) => a.field).map((a: any) => ({ attribute: a.attribute, field: a.field })),
      relationships: suggestion.relationships.filter((r: any) => r.semanticRelationship).map((r: any) => ({ name: r.name, semanticRelationship: r.semanticRelationship })),
    }));
  const suggest = (id: string, body: object = {}) => documented(200, 'post', '/ontologies/{id}/business/mapping-suggestions', id, { body });
  const apply = async (id: string, items: object[]) => documented(200, 'post', '/ontologies/{id}/business/mappings/apply', id, { body: { items }, ifMatch: await layerVersion(id) });

  beforeAll(async () => {
    seedDatabase(database!);
    useEnvironment(database!, { OPENAI_API_KEY: undefined, ANTHROPIC_API_KEY: undefined, AZURE_OPENAI_API_KEY: undefined });
    real = await bootRealApp(process.env.NEO4J_HOST ? { graph: 'neo4j' } : {});
    reference = new ResponseSchemas(require('../src/openapi/openapi-document').buildOpenApiDocument(real.app));
    db = provider('../src/prisma/prisma.service', 'PrismaService');
    for (const [as, roleName, displayName] of [['admin', 'admin', 'Lucía Herrera'], ['viewer', 'viewer', 'Mateo Salas']]) {
      const role = await db.role.findUniqueOrThrow({ where: { name: roleName } });
      const user = await db.user.create({
        data: { email: `bf1236-${randomUUID()}@example.test`, displayName, userRoles: { create: { roleId: role.id } } },
        include: { userRoles: { include: { role: true } } },
      });
      users.push(user.id);
      tokens[as] = (await provider('../src/auth/auth.service', 'AuthService').generateTokens(user)).accessToken;
    }
    [userId] = users;
    connectionId = (await db.dataConnection.create({ data: { name: `bf1236-${randomUUID()}`, dbType: 'postgresql', host: '127.0.0.1', port: 1 } })).id;
  });

  afterAll(async () => {
    if (process.env.NEO4J_HOST) {
      for (const id of created) await graph().writeTransaction((tx: any) => tx.run('MATCH (n {ontologyId: $id}) DETACH DELETE n', { id }));
    }
    await db.ontology.deleteMany({ where: { id: { in: created } } });
    await db.semanticModel.deleteMany({ where: { connectionId } });
    await db.dataConnection.delete({ where: { id: connectionId } });
    await db.auditEvent.deleteMany({ where: { actorUserId: { in: users } } });
    await db.user.deleteMany({ where: { id: { in: users } } });
    await real.close();
  });

  beforeEach(async () => {
    await provider('../src/ontologies/business/mapping-suggestions/mapping-suggestion.service', 'MappingSuggestionService').limiter.reset();
  });
  afterEach(() => jest.restoreAllMocks());

  describe('connecting', () => {
    it('builds the graph and leaves every concept, version and lineage as it was', async () => {
      const id = await newOntology();
      const before = await conceptsOf(id);
      const versions = await db.changeVersion.findMany({ where: { ontologyId: id }, include: { items: { orderBy: { id: 'asc' } } } });
      const semanticModel = await newModel();

      const answer = await connect(id, semanticModel.id);
      expect(answer).toMatchObject({ id, status: 'creating', semanticModelId: semanticModel.id, build: { status: 'running' }, dataAgentEnabled: true });
      const built = await settled(id);
      expect(built).toMatchObject({ status: 'ready', semanticModelId: semanticModel.id, sourceModelVersion: 1, dataAgentEnabled: true });

      expect(await conceptsOf(id)).toEqual(before);
      const after = await db.changeVersion.findMany({ where: { ontologyId: id }, orderBy: { version: 'asc' }, include: { items: { orderBy: { id: 'asc' } } } });
      expect(after.slice(0, -1)).toEqual(versions);
      expect(after.at(-1)).toMatchObject({ version: 2, action: 'data_connected', actorUserId: userId, itemCount: 0, items: [], untrackedBefore: false });
      await rebuildsToTheLayer(id);
      if (process.env.NEO4J_HOST) {
        const { records } = await graph().readTransaction((tx: any) => tx.run('MATCH (d:Dataset {ontologyId: $id}) RETURN count(d) AS n', { id }));
        expect(records[0].get('n').toNumber()).toBe(5);
      }

      const audit = await db.auditEvent.findMany({ where: { targetId: id, action: 'ontology.semantic_model_connected' } });
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({ actorUserId: userId, meta: { ontologyId: id, semanticModelId: semanticModel.id, layerVersion: 2 } });
      expect(JSON.stringify(audit[0].meta)).not.toContain(semanticModel.name);
    });

    it('history says who connected which model, and an older If-Match no longer fits', async () => {
      const { id, semanticModel } = await connected();
      const { items } = await answered(200, 'get', `/ontologies/${id}/business/history`, { query: { type: 'edit' } });
      expect(items.map((v: any) => [v.version, v.action, v.actor.displayName, v.semanticModel])).toEqual([[2, 'data_connected', 'Lucía Herrera', semanticModel]]);
      const one = await answered(200, 'get', `/ontologies/${id}/business/history/2`);
      expect(one).toMatchObject({ version: 2, action: 'data_connected', semanticModel, items: [], total: 0 });
      expect((await answered(200, 'get', `/ontologies/${id}/business/history/compare`, { query: { from: '1', to: '2' } })).total).toBe(0);
      expect((await send('post', `/ontologies/${id}/business/domains/assign`, { body: { concepts: ['Site'], domain: 'Compras' }, ifMatch: 1 })).status).toBe(409);
      await answered(200, 'post', `/ontologies/${id}/business/domains/assign`, { body: { concepts: ['Site'], domain: 'Compras' }, ifMatch: 2 });
      const lineage = (await conceptsOf(id)).find((c) => c.name === 'Site')!.id;
      const element = await answered(200, 'get', `/ontologies/${id}/business/history/elements/${lineage}`);
      expect(JSON.stringify(element)).not.toContain('data_connected');
      await rebuildsToTheLayer(id);
    });

    it.each([true, false])('keeps the switch of the Data Agent as it was: %s', async (dataAgentEnabled) => {
      const id = await newOntology();
      await db.ontology.update({ where: { id }, data: { dataAgentEnabled } });
      await connect(id, (await newModel()).id);
      expect((await settled(id)).dataAgentEnabled).toBe(dataAgentEnabled);
    });

    it('refuses what cannot be connected, and records nothing', async () => {
      const { id } = await connected();
      const other = await newModel();
      await refused(409, 'ONTOLOGY_HAS_SEMANTIC_MODEL', 'put', `/ontologies/${id}/semantic-model`, { body: { semanticModelId: other.id } });

      const free = await newOntology();
      const path = `/ontologies/${free}/semantic-model`;
      for (const body of [{}, { semanticModelId: 'x' }, { semanticModelId: null }, { semanticModelId: other.id, more: 1 }]) await answered(400, 'put', path, { body });
      await answered(404, 'put', path, { body: { semanticModelId: randomUUID() } });
      await answered(404, 'put', `/ontologies/${randomUUID()}/semantic-model`, { body: { semanticModelId: other.id } });
      await answered(403, 'put', path, { body: { semanticModelId: other.id }, as: 'viewer' });
      for (const [document, status] of [[PROCUREMENT_MODEL, 'draft'], [null, 'ready']] as const) {
        expect((await send('put', path, { body: { semanticModelId: (await newModel(document, status)).id } })).status).toBe(400);
      }
      await refused(409, 'SEMANTIC_MODEL_DELETING', 'put', path, { body: { semanticModelId: (await newModel(PROCUREMENT_MODEL, 'deleting')).id } });
      await db.ontology.update({ where: { id: free }, data: { status: 'deleting' } });
      await refused(409, 'ONTOLOGY_DELETING', 'put', path, { body: { semanticModelId: other.id } });
      expect(await db.changeVersion.count({ where: { ontologyId: free } })).toBe(1);
      expect((await db.ontology.findUniqueOrThrow({ where: { id: free } })).semanticModelId).toBeNull();
    });

    it('two at once: one is connected, the other is told', async () => {
      const id = await newOntology();
      const models = [await newModel(), await newModel()];
      const answers = await Promise.all(models.map((m) => send('put', `/ontologies/${id}/semantic-model`, { body: { semanticModelId: m.id } })));
      expect(answers.map((a) => a.status).sort()).toEqual([202, 409]);
      expect(['ONTOLOGY_HAS_SEMANTIC_MODEL', 'ONTOLOGY_BUILDING']).toContain(answers.find((a) => a.status === 409)!.body.code);
      expect((await settled(id)).semanticModelId).toBe(models[answers.findIndex((a) => a.status === 202)].id);
      expect(await db.changeVersion.count({ where: { ontologyId: id, action: 'data_connected' } })).toBe(1);
    });

    it('a change of the layer at the same moment, twice: nothing is stored, and a new try connects', async () => {
      const id = await newOntology();
      const semanticModel = await newModel();
      const layer = provider('../src/ontologies/business/business-ontology.service', 'BusinessOntologyService');
      const lost = jest.spyOn(layer, 'apply').mockRejectedValue(new Prisma.PrismaClientKnownRequestError('write conflict', { code: 'P2034', clientVersion: 'test' }));
      const body = await refused(409, 'CONFLICT', 'put', `/ontologies/${id}/semantic-model`, { body: { semanticModelId: semanticModel.id } });
      expect(body.details).toMatchObject({ reason: 'concurrent_write' });
      expect(lost).toHaveBeenCalledTimes(2);
      lost.mockRestore();
      expect(await db.ontology.findUniqueOrThrow({ where: { id } })).toMatchObject({ status: 'ready', semanticModelId: null });
      expect(await db.changeVersion.count({ where: { ontologyId: id } })).toBe(1);
      await connect(id, semanticModel.id);
      expect((await settled(id)).semanticModelId).toBe(semanticModel.id);
    });

    it('a failed build loses no concept and no entry, keeps the model, and is retried', async () => {
      const id = await newOntology();
      const before = await conceptsOf(id);
      const semanticModel = await newModel();
      const neo = provider('../src/ontologies/neo-ontology.service', 'NeoOntologyService');
      const broken = jest.spyOn(neo, 'loadGraph').mockRejectedValue(new Error('no graph'));
      await connect(id, semanticModel.id);
      expect(await settled(id)).toMatchObject({ status: 'failed', semanticModelId: semanticModel.id });
      expect(await conceptsOf(id)).toEqual(before);
      expect((await rebuildsToTheLayer(id)).map((v) => v.action)).toEqual(['imported', 'data_connected']);
      await refused(409, 'ONTOLOGY_HAS_SEMANTIC_MODEL', 'put', `/ontologies/${id}/semantic-model`, { body: { semanticModelId: semanticModel.id } });

      broken.mockRestore();
      await answered(202, 'post', `/ontologies/${id}/build/retry`);
      expect(await settled(id)).toMatchObject({ status: 'ready', semanticModelId: semanticModel.id });
      expect(await conceptsOf(id)).toEqual(before);
      expect(await db.changeVersion.count({ where: { ontologyId: id } })).toBe(2);
    });

    it('an ontology without a layer gets the entry first, then the concepts of the model', async () => {
      const { id, semanticModel } = await connected(null);
      const versions = await rebuildsToTheLayer(id);
      expect(versions.map((v) => [v.version, v.action, v.itemCount > 0])).toEqual([[1, 'data_connected', false], [2, 'seeded', true]]);
      expect((versions[0].summary as any).semanticModel).toEqual(semanticModel);
      expect((await conceptsOf(id)).length).toBeGreaterThan(0);
    });

    it('a layer that holds only its own domains is still filled from the model, and keeps them (#1291)', async () => {
      const id = await newOntology(null);
      await answered(201, 'post', `/ontologies/${id}/business/domains`, { body: { name: 'Finance', description: 'Money' }, ifMatch: 0 });
      const semanticModel = await newModel();
      await connect(id, semanticModel.id);
      expect((await settled(id)).status).toBe('ready');
      expect((await conceptsOf(id)).length).toBeGreaterThan(0);
      expect((await answered(200, 'get', `/ontologies/${id}/business/domains`)).domains).toContainEqual({ name: 'Finance', concepts: 0, description: 'Money' });
      expect((await rebuildsToTheLayer(id)).map((v) => v.action)).toEqual(['domain_added', 'data_connected', 'seeded']);
    });

    it('a layer without history gets its baseline first', async () => {
      const id = await newOntology();
      await db.changeVersion.deleteMany({ where: { ontologyId: id } });
      await connect(id, (await newModel()).id);
      await settled(id);
      expect((await rebuildsToTheLayer(id)).map((v) => [v.version, v.action])).toEqual([[1, 'baseline'], [2, 'data_connected']]);
    });
  });

  describe('suggestions', () => {
    it('are the matches of the design, a page at a time, and store nothing', async () => {
      const { id } = await connected();
      const before = await db.changeVersion.count({ where: { ontologyId: id } });
      const all = await suggest(id);
      expect(all).toMatchObject({ total: 6, page: 1, totalPages: 1 });
      expect(all.items.map((i: any) => [i.concept, i.status, i.suggestion?.dataset ?? null, i.suggestion?.strength ?? null])).toEqual([
        ['Supplier', 'none', 'vendor_master', 'strong'],
        ['Contract', 'none', 'contracts', 'strong'],
        ['PurchaseRequest', 'none', 'purchase_requests', 'strong'],
        ['Site', 'none', 'sites', 'strong'],
        ['RiskAssessment', 'none', null, null],
        ['Invoice', 'none', null, null],
      ]);
      const second = await suggest(id, { page: 2, pageSize: 4 });
      expect(second).toMatchObject({ total: 6, page: 2, pageSize: 4, totalPages: 2, items: all.items.slice(4) });
      expect((await suggest(id, { concepts: ['Site', 'Supplier', 'SupplierName'] })).items).toEqual([all.items[0], all.items[3]]);
      const [chosen] = (await suggest(id, { concepts: ['Supplier'], choices: [{ concept: 'Supplier', dataset: 'contracts' }] })).items;
      expect(chosen.suggestion.dataset).toBe('contracts');
      expect(await db.changeVersion.count({ where: { ontologyId: id } })).toBe(before);

      const audit = await db.auditEvent.findFirstOrThrow({ where: { targetId: id, action: 'ontology.business_mappings_suggested' }, orderBy: { createdAt: 'asc' } });
      expect(audit.meta).toEqual({ ontologyId: id, concepts: 6, strong: 4, check: 0, none: 2 });
    });

    it('refuses what it cannot answer', async () => {
      const { id } = await connected();
      const path = `/ontologies/${id}/business/mapping-suggestions`;
      expect(await refused(422, 'CONCEPTS_NOT_FOUND', 'post', path, { body: { concepts: ['Nobody'] } })).toMatchObject({ details: { unknown: ['Nobody'] } });
      expect(await refused(422, 'CHOICES_NOT_FOUND', 'post', path, { body: { choices: [{ concept: 'Site', dataset: 'nowhere' }] } })).toMatchObject({ details: { datasets: ['nowhere'] } });
      await answered(400, 'post', path, { body: { pageSize: 101 } });
      await answered(400, 'post', path, { body: { choices: [{ concept: 'Site', dataset: 'sites' }, { concept: 'Site', dataset: 'contracts' }] } });
      await answered(403, 'post', path, { body: {}, as: 'viewer' });
    });
  });

  describe('applying', () => {
    it('connects what was confirmed as one version, which a restore takes away again', async () => {
      const { id, semanticModel } = await connected();
      const before = await conceptsOf(id);
      const { items } = await suggest(id);
      const result = await apply(id, confirmed(items));
      expect(result).toEqual({
        layerVersion: 3,
        connected: 4,
        concepts: [
          { name: 'Supplier', status: 'partial' },
          { name: 'Contract', status: 'mapped' },
          { name: 'PurchaseRequest', status: 'mapped' },
          { name: 'Site', status: 'mapped' },
        ],
      });
      const versions = await rebuildsToTheLayer(id);
      expect(versions.at(-1)).toMatchObject({ version: 3, action: 'mappings_connected', actorUserId: userId });
      const { items: changed } = await answered(200, 'get', `/ontologies/${id}/business/history/3`);
      expect(changed.map((i: any) => [i.kind, i.key, i.change, i.before, i.after !== null])).toEqual(['Supplier', 'Contract', 'PurchaseRequest', 'Site'].map((key) => ['mapping', key, 'added', null, true]).sort((a, b) => String(a[1]).localeCompare(String(b[1]))));
      // Only the concepts without data are left, and the seed adds none for a table that is connected now
      expect((await suggest(id)).items.map((i: any) => i.concept)).toEqual(['RiskAssessment', 'Invoice']);
      const seeded = await answered(201, 'post', `/ontologies/${id}/business/seed`, { body: { mode: 'add_missing' } });
      const names = (await conceptsOf(id)).filter((c) => c.type === 'entity').map((c) => c.name);
      expect(names.filter((n) => !before.some((c) => c.name === n))).toEqual(['GlPosting']);
      expect(seeded.datasets.filter((d: any) => d.skipped === 'already_mapped')).toHaveLength(4);

      const path = `/ontologies/${id}/business/history/2/restore`;
      const preview = await answered(200, 'post', path, { body: { dryRun: true } });
      expect(preview.canRestore).toBe(true);
      await answered(200, 'post', path, { body: {}, ifMatch: await layerVersion(id) });
      expect((await conceptsOf(id)).every((c) => c.mapping === null)).toBe(true);
      expect((await db.ontology.findUniqueOrThrow({ where: { id } })).semanticModelId).toBe(semanticModel.id);

      // To before the connection: the preview says that it stays
      const first = await answered(200, 'post', `/ontologies/${id}/business/history/1/restore`, { body: { dryRun: true } });
      expect(JSON.stringify(first)).toContain('CONNECTION_NOT_CHANGED');
      await rebuildsToTheLayer(id);
    });

    it('is all or nothing, needs the version, and never replaces a mapping a person made', async () => {
      const { id } = await connected();
      const path = `/ontologies/${id}/business/mappings/apply`;
      const site = { concept: 'Site', dataset: 'sites', fields: [{ attribute: 'site_code', field: 'site_cd' }], relationships: [] };
      const contract = { concept: 'Contract', dataset: 'contracts', fields: [{ attribute: 'contract_number', field: 'contract_no' }], relationships: [] };
      expect((await send('post', path, { body: { items: [site] } })).status).toBe(428);
      expect((await send('post', path, { body: { items: [site] }, ifMatch: 1 })).status).toBe(409);
      await answered(400, 'post', path, { body: { items: [] }, ifMatch: 2 });
      await answered(400, 'post', path, { body: { items: [site, site] }, ifMatch: 2 });
      await answered(403, 'post', path, { body: { items: [site] }, ifMatch: 2, as: 'viewer' });
      const { details } = await refused(422, 'MAPPINGS_INVALID', 'post', path, { body: { items: [site, { ...contract, dataset: 'nowhere' }] }, ifMatch: 2 });
      expect(details.problems).toEqual([expect.objectContaining({ code: 'DATASET_NOT_FOUND', concept: 'Contract', dataset: 'nowhere' })]);

      const mine = { object_mappings: [{ expression: 'sites.city' }] };
      await answered(200, 'put', `/ontologies/${id}/business/concepts/Site/mapping`, { body: mine });
      expect(await refused(409, 'CONCEPT_ALREADY_CONNECTED', 'post', path, { body: { items: [contract, site] }, ifMatch: 3 })).toMatchObject({ details: { concepts: ['Site'] } });
      expect((await conceptsOf(id)).filter((c) => c.mapping).map((c) => c.name)).toEqual(['Site']);
      expect((await answered(200, 'get', `/ontologies/${id}/business/concepts/Site/mapping`)).mapping).toMatchObject(mine);
      expect(await db.changeVersion.count({ where: { ontologyId: id } })).toBe(3);
    });

    it('works on an ontology that was made from data, for what a person added', async () => {
      const semanticModel = await newModel(model([table('stores', { store_id: 'int', name: 'varchar' }, { key: ['store_id'] }), table('kiosks', { kiosk_id: 'int' }, { key: ['kiosk_id'] })]));
      const { id } = await answered(201, 'post', '/ontologies', { body: { name: 'Tiendas', semanticModelId: semanticModel.id } });
      created.push(id);
      await settled(id);
      await answered(200, 'put', `/ontologies/${id}/business/concepts/Store/mapping`, { body: {} });
      const { items } = await suggest(id);
      expect(items.map((i: any) => [i.concept, i.suggestion.dataset, i.suggestion.strength])).toEqual([['Store', 'stores', 'strong']]);
      expect(await apply(id, confirmed(items))).toMatchObject({ connected: 1, concepts: [{ name: 'Store', status: 'mapped' }] });
    });
  });

  (process.env.NEO4J_HOST ? describe : describe.skip)('on a real graph', () => {
    /** Status and tables of each concept, as the Data Agent reads them. */
    const terms = async (id: string) => {
      const { records } = await graph().readTransaction((tx: any) =>
        tx.run("MATCH (c:Concept {ontologyId: $id, type: 'entity'}) OPTIONAL MATCH (c)-[:MAPS_TO]->(d:Dataset) RETURN c.name AS name, c.status AS status, collect(DISTINCT d.name) AS datasets", { id }),
      );
      return Object.fromEntries(records.map((r: any) => [r.get('name'), [r.get('status'), ...r.get('datasets').sort()]]));
    };

    it('a concept has no data after connecting, and has it once applied', async () => {
      const { id } = await connected();
      expect(await terms(id)).toMatchObject({ Supplier: ['none'], Contract: ['none'], Invoice: ['none'] });
      await apply(id, confirmed((await suggest(id)).items));
      expect(await terms(id)).toMatchObject({ Supplier: ['partial', 'contracts', 'vendor_master'], Site: ['mapped', 'sites'], Invoice: ['none'] });
    });

    it('stored embeddings add matches by meaning, of this ontology only, and never strong', async () => {
      const { id } = await connected();
      const set = (match: string, embedding: number[], params: object) =>
        graph().writeTransaction((tx: any) => tx.run(`${match} SET n.embedding = $embedding`, { id, embedding, ...params }));
      await set('MATCH (n:Concept {ontologyId: $id, name: $name})', [1, 0, 0], { name: 'Invoice' });
      await set('MATCH (n:Dataset {ontologyId: $id, name: $name})', [1, 0.1, 0], { name: 'gl_postings' });
      await set('MATCH (n:Dataset {ontologyId: $id, name: $name})', [1, 0], { name: 'sites' });
      await set('MATCH (n:Concept {ontologyId: $id, name: $name})', [0, 1, 0], { name: 'InvoiceBilledAmount' });
      await set('MATCH (n:Field {ontologyId: $id, datasetName: $dataset, name: $name})', [0, 1, 0.1], { dataset: 'gl_postings', name: 'debit' });
      const [invoice] = (await suggest(id, { concepts: ['Invoice'] })).items;
      expect(invoice.suggestion).toMatchObject({ dataset: 'gl_postings', strength: 'check' });
      expect(invoice.suggestion.reasons).toContain('meaning');
      expect(invoice.suggestion.attributes[1]).toMatchObject({ attribute: 'billed_amount', field: 'debit', strength: 'check', reasons: ['meaning'] });
      expect(invoice.alternatives).toEqual([]);

      jest.spyOn(graph(), 'readTransaction').mockRejectedValue(new Error('gone'));
      expect((await suggest(id, { concepts: ['Invoice', 'Supplier'] })).items.map((i: any) => i.suggestion?.strength)).toEqual(['strong', undefined]);
    });
  });

  it('logs and audits no name of a concept, field or model', async () => {
    const { id } = await connected();
    await apply(id, confirmed((await suggest(id)).items));
    const rows = await db.auditEvent.findMany({ where: { targetId: id, action: { in: ['ontology.semantic_model_connected', 'ontology.business_mappings_suggested', 'ontology.business_mappings_connected'] } } });
    expect(rows).toHaveLength(3);
    expect(JSON.stringify(rows.map((r) => r.meta))).not.toMatch(/Supplier|vendor|Compras/i);
  });
});
