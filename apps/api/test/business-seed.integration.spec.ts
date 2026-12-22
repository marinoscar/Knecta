import request from 'supertest';
import { randomBytes } from 'crypto';
import { TestContext, createTestApp, closeTestApp } from './helpers/test-app.helper';
import { resetPrismaMock } from './mocks/prisma.mock';
import { setupBaseMocks } from './fixtures/mock-setup.helper';
import { createMockContributorUser, createMockViewerUser, authHeader } from './helpers/auth-mock.helper';
import { installBusinessStore, BusinessStore } from './helpers/business-store.fake';
import { BusinessProjectionService } from '../src/ontologies/business/business-projection.service';
import { NeoOntologyService } from '../src/ontologies/neo-ontology.service';
import { buildOsiModel } from '../src/benchmarks/packs/knecta-fixture/osi-model';

/**
 * BO.5: the seed at ontology creation, POST /business/seed, and what a rebuild
 * does to the business layer (never deletes or changes a concept; reports
 * mappings whose dataset disappeared; refreshes the projection). The business
 * tables are the in-memory store of test/helpers/business-store.fake.ts.
 */
describe('Business seed (Integration)', () => {
  let context: TestContext;
  let store: BusinessStore;
  let refreshSpy: jest.SpyInstance;
  const semanticModelId = '11111111-1111-4111-8111-111111111111';
  const server = () => context.app.getHttpServer();
  const neo = () => context.module.get(NeoOntologyService) as any;
  /** The semantic model the mocks serve; tests replace it to simulate a changed model. */
  let currentModel: any;

  beforeAll(async () => {
    process.env.ENCRYPTION_KEY = randomBytes(32).toString('base64');
    context = await createTestApp({ useMockDatabase: true });
  });

  afterAll(async () => {
    await closeTestApp(context);
  });

  beforeEach(() => {
    resetPrismaMock();
    setupBaseMocks();
    store = installBusinessStore(context.prismaMock);
    currentModel = JSON.parse(JSON.stringify(buildOsiModel()));
    const p = context.prismaMock;
    p.semanticModel.findUnique.mockImplementation(async () => ({
      id: semanticModelId,
      name: 'knecta_benchmark_retail',
      status: 'ready',
      model: currentModel,
    }));
    const row = (o: any) => ({ ...o, semanticModel: { name: 'knecta_benchmark_retail', status: 'ready', model: currentModel } });
    p.ontology.create.mockImplementation(async ({ data }: any) => {
      const o = row({ id: `aaaaaaaa-aaaa-4aaa-8aaa-${String(store.ontologies.size + 1).padStart(12, '0')}`, nodeCount: 0, relationshipCount: 0, createdAt: new Date(), updatedAt: new Date(), ...data });
      store.ontologies.set(o.id, o);
      return o;
    });
    p.ontology.update.mockImplementation(async ({ where, data }: any) => {
      const o = row({ ...store.ontologies.get(where.id), ...data });
      store.ontologies.set(where.id, o);
      return o;
    });
    p.ontology.updateMany.mockResolvedValue({ count: 1 });
    // The fake answers findUnique from the store; keep the model current.
    const find = p.ontology.findUnique.getMockImplementation();
    p.ontology.findUnique.mockImplementation(async (args: any) => {
      const o = await find!(args);
      return o ? { ...o, semanticModel: { ...o.semanticModel, model: currentModel } } : null;
    });
    neo().createGraph.mockResolvedValue({ nodeCount: 40, relationshipCount: 60 });
    neo().deleteGraph.mockResolvedValue(undefined);
    refreshSpy = jest.spyOn(context.module.get(BusinessProjectionService), 'refresh');
  });

  afterEach(() => refreshSpy.mockRestore());

  const audits = () => context.prismaMock.auditEvent.create.mock.calls.map((c: any[]) => c[0].data);

  async function createOntology(token: string, name = 'Retail') {
    const res = await request(server())
      .post('/api/ontologies')
      .set(authHeader(token))
      .send({ name, description: 'Retail benchmark', semanticModelId })
      .expect(201);
    return res.body.data;
  }

  async function exportYaml(token: string, id: string, part: 'ontology' | 'mapping') {
    const res = await request(server()).get(`/api/ontologies/${id}/business/export?part=${part}`).set(authHeader(token)).expect(200);
    return res.text;
  }

  it('seeds a valid draft business model when an ontology is created', async () => {
    const contributor = await createMockContributorUser(context);
    const created = await createOntology(contributor.accessToken);
    expect(created.status).toBe('ready');
    expect(created.businessSeed).toEqual({ status: 'seeded', conceptCount: expect.any(Number) });
    expect(created.businessSeed.conceptCount).toBeGreaterThan(13);

    const entities = store.concepts.filter((c) => c.type === 'entity');
    expect(entities).toHaveLength(13);
    expect(store.concepts.every((c) => c.origin === 'seeded' && c.reviewStatus === 'draft')).toBe(true);
    expect(store.mappings).toHaveLength(13);
    expect(audits().map((a: any) => a.action)).toEqual(expect.arrayContaining(['ontology.business_seeded', 'ontology.created']));
    const createdAudit = audits().find((a: any) => a.action === 'ontology.created');
    expect(createdAudit.meta).toMatchObject({ businessSeed: 'seeded', businessSeedConcepts: created.businessSeed.conceptCount });
    expect(refreshSpy).toHaveBeenCalled();

    const res = await request(server())
      .post(`/api/ontologies/${created.id}/business/validate`)
      .set(authHeader(contributor.accessToken))
      .send({ ontology: await exportYaml(contributor.accessToken, created.id, 'ontology'), mapping: await exportYaml(contributor.accessToken, created.id, 'mapping') })
      .expect(200);
    expect(res.body.data.problems.filter((p: any) => p.severity === 'error')).toEqual([]);
  });

  it('is deterministic: two ontologies from the same model export byte for byte the same', async () => {
    const contributor = await createMockContributorUser(context);
    const a = await createOntology(contributor.accessToken, 'Retail');
    const b = await createOntology(contributor.accessToken, 'Retail');
    expect(a.id).not.toBe(b.id);
    expect(await exportYaml(contributor.accessToken, a.id, 'ontology')).toBe(await exportYaml(contributor.accessToken, b.id, 'ontology'));
    expect(await exportYaml(contributor.accessToken, a.id, 'mapping')).toBe(await exportYaml(contributor.accessToken, b.id, 'mapping'));
  });

  it('a failed seed does not fail the ontology; it is logged and recorded', async () => {
    const contributor = await createMockContributorUser(context);
    context.prismaMock.ontologyBusinessModel.create.mockRejectedValueOnce(new Error('database unavailable'));
    const created = await createOntology(contributor.accessToken);
    expect(created.status).toBe('ready');
    expect(created.businessSeed).toMatchObject({ status: 'failed', conceptCount: 0, reason: 'database unavailable' });
    const createdAudit = audits().find((a: any) => a.action === 'ontology.created');
    expect(createdAudit.meta).toMatchObject({ businessSeed: 'failed' });
  });

  it('does not seed when the graph could not be built', async () => {
    const contributor = await createMockContributorUser(context);
    neo().createGraph.mockRejectedValueOnce(new Error('neo4j down'));
    const created = await createOntology(contributor.accessToken);
    expect(created.status).toBe('failed');
    expect(created.businessSeed).toBeUndefined();
    expect(store.concepts).toHaveLength(0);
  });

  describe('POST /business/seed', () => {
    it('viewer gets 403; a model that exists gives 409 unless mode is add_missing', async () => {
      const contributor = await createMockContributorUser(context);
      const viewer = await createMockViewerUser(context);
      const created = await createOntology(contributor.accessToken);
      const url = `/api/ontologies/${created.id}/business/seed`;

      await request(server()).post(url).send({}).expect(401);
      await request(server()).post(url).set(authHeader(viewer.accessToken)).send({}).expect(403);
      const conflict = await request(server()).post(url).set(authHeader(contributor.accessToken)).send({}).expect(409);
      expect(conflict.body.details).toMatchObject({ reason: 'exists' });

      const before = store.concepts.length;
      const res = await request(server()).post(url).set(authHeader(contributor.accessToken)).send({ mode: 'add_missing' }).expect(201);
      expect(res.body.data).toMatchObject({ mode: 'add_missing', added: [] });
      expect(store.concepts).toHaveLength(before);
    });

    it('seeds an ontology that has no business model (no body needed)', async () => {
      const contributor = await createMockContributorUser(context);
      const created = await createOntology(contributor.accessToken);
      // Simulate an ontology created before BO.5.
      store.models.length = 0;
      store.concepts.length = 0;
      store.relationships.length = 0;
      store.mappings.length = 0;
      const res = await request(server())
        .post(`/api/ontologies/${created.id}/business/seed`)
        .set(authHeader(contributor.accessToken))
        .expect(201);
      expect(res.body.data.mode).toBe('initial');
      expect(res.body.data.added).toContain('Order');
      expect(res.body.data.layerVersion).toBe(1);
      expect(store.concepts.filter((c) => c.type === 'entity')).toHaveLength(13);
    });

    it('add_missing adds only concepts for unmapped datasets', async () => {
      const contributor = await createMockContributorUser(context);
      // The model starts without the returns dataset.
      const created = await createOntology(contributor.accessToken);
      const auth = authHeader(contributor.accessToken);
      const before = JSON.parse(JSON.stringify(store.concepts.map((c) => ({ name: c.name, version: c.version }))));

      // A new dataset appears in the semantic model, linked to orders.
      const def = currentModel.semantic_model[0];
      def.datasets.push({
        name: 'returns',
        source: 'knecta_bench.returns',
        label: 'returns',
        description: 'Returned order lines.',
        primary_key: ['return_id'],
        fields: [{ name: 'return_id', expression: { dialects: [] } }, { name: 'order_id', expression: { dialects: [] } }],
      });
      def.relationships.push({ name: 'returns_to_orders', from: 'returns', to: 'orders', from_columns: ['order_id'], to_columns: ['order_id'] });

      const res = await request(server()).post(`/api/ontologies/${created.id}/business/seed`).set(auth).send({ mode: 'add_missing' }).expect(201);
      expect(res.body.data.added.sort()).toEqual(['Return', 'ReturnId', 'ReturnOrderId']);
      expect(res.body.data.datasets.filter((d: any) => !d.skipped)).toEqual([{ dataset: 'returns', concept: 'Return', mapped: true, keySource: 'primary_key' }]);
      // Stored concepts are untouched.
      for (const c of before) expect(store.concepts.find((x) => x.name === c.name)!.version).toBe(c.version);
      const ret = await request(server()).get(`/api/ontologies/${created.id}/business/concepts/Return`).set(auth).expect(200);
      expect(ret.body.data.links.map((l: any) => l.concepts)).toEqual([['Order']]);
      expect(store.concepts.find((c) => c.name === 'Return')).toMatchObject({ origin: 'seeded', reviewStatus: 'draft' });
    });
  });

  describe('rebuild', () => {
    it('keeps a person\'s edit of a seeded concept', async () => {
      const contributor = await createMockContributorUser(context);
      const auth = authHeader(contributor.accessToken);
      const created = await createOntology(contributor.accessToken);
      const base = `/api/ontologies/${created.id}/business`;

      const got = await request(server()).get(`${base}/concepts/Customer`).set(auth).expect(200);
      const edited = {
        ...got.body.data.document,
        description: 'A person or company that buys from us.',
        annotations: { ...got.body.data.document.annotations, 'knecta:domain': 'Sales' },
      };
      await request(server()).put(`${base}/concepts/Customer`).set(auth).set('If-Match', `"${got.body.data.version}"`).send(edited).expect(200);
      const snapshot = JSON.stringify(store.concepts.map(({ updatedAt, ...c }) => c));

      refreshSpy.mockClear();
      const rebuilt = await request(server()).post(`/api/ontologies/${created.id}/rebuild`).set(auth).expect(200);
      expect(rebuilt.body.data.business).toMatchObject({ checked: true, gaps: [] });
      expect(rebuilt.body.data.business.concepts).toBe(store.concepts.length);
      expect(refreshSpy).toHaveBeenCalledWith(created.id);

      // Nothing about any concept changed; the edit is there.
      expect(JSON.stringify(store.concepts.map(({ updatedAt, ...c }) => c))).toBe(snapshot);
      const after = await request(server()).get(`${base}/concepts/Customer`).set(auth).expect(200);
      expect(after.body.data.document.description).toBe('A person or company that buys from us.');
      expect(after.body.data.document.annotations['knecta:domain']).toBe('Sales');
    });

    it('a removed dataset keeps its concept and mapping and is reported', async () => {
      const contributor = await createMockContributorUser(context);
      const auth = authHeader(contributor.accessToken);
      const created = await createOntology(contributor.accessToken);
      const mappingsBefore = store.mappings.length;

      const def = currentModel.semantic_model[0];
      def.datasets = def.datasets.filter((d: any) => d.name !== 'inventory');
      def.relationships = def.relationships.filter((r: any) => r.from !== 'inventory');

      const rebuilt = await request(server()).post(`/api/ontologies/${created.id}/rebuild`).set(auth).expect(200);
      expect(rebuilt.body.data.business.gaps).toEqual([{ concept: 'Inventory', missingDatasets: ['inventory'], missingFields: [] }]);
      expect(store.mappings).toHaveLength(mappingsBefore);
      const inv = await request(server()).get(`/api/ontologies/${created.id}/business/concepts/Inventory/mapping`).set(auth).expect(200);
      expect(JSON.stringify(inv.body.data.mapping)).toContain('inventory.units_on_hand');
      const audit = audits().find((a: any) => a.action === 'ontology.rebuilt');
      expect(audit.meta).toMatchObject({ businessConceptsWithGaps: ['Inventory'] });
    });
  });
});
