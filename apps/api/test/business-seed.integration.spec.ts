import request from 'supertest';
import { randomBytes } from 'crypto';
import { TestContext, createTestApp, closeTestApp } from './helpers/test-app.helper';
import { resetPrismaMock } from './mocks/prisma.mock';
import { setupBaseMocks } from './fixtures/mock-setup.helper';
import { createMockContributorUser, createMockViewerUser, authHeader } from './helpers/auth-mock.helper';
import { installBusinessStore, BusinessStore } from './helpers/business-store.fake';
import { BusinessProjectionService } from '../src/ontologies/business/business-projection.service';
import { NeoOntologyService } from '../src/ontologies/neo-ontology.service';
import { BusinessSeedService } from '../src/ontologies/business/business-seed.service';
import { seedDescriptionHash } from '../src/ontologies/business/business-seed';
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
    // Every build holds its claim (#772)
    p.ontologyBuild.updateMany.mockResolvedValue({ count: 1 });
    // The fake answers findUnique from the store; keep the model current.
    const find = p.ontology.findUnique.getMockImplementation();
    p.ontology.findUnique.mockImplementation(async (args: any) => {
      const o = await find!(args);
      return o ? { ...o, semanticModel: { ...o.semanticModel, model: currentModel } } : null;
    });
    neo().loadGraph.mockResolvedValue({ nodeCount: 40, relationshipCount: 60 });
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
    // The request answers with the ontology in `creating`; the graph and the
    // seed are built in the background (#535). The `ontology.created` audit
    // event is the build's last write, so wait for it, then read the row.
    expect(res.body.data.status).toBe('creating');
    const id: string = res.body.data.id;
    const built = () => audits().some((a: any) => a.action === 'ontology.created' && a.targetId === id);
    for (let i = 0; i < 500 && !built(); i++) await new Promise((resolve) => setTimeout(resolve, 10));
    expect(built()).toBe(true);
    return { ...res.body.data, status: store.ontologies.get(id).status as string };
  }

  /** A rebuild through the route, waited for: its last write is the `ontology.rebuilt` audit event. */
  async function rebuild(auth: Record<string, string>, id: string): Promise<any> {
    const last = () => audits().filter((a: any) => a.action === 'ontology.rebuilt' && a.targetId === id).at(-1);
    const before = last();
    await request(server()).post(`/api/ontologies/${id}/rebuild`).set(auth).expect(202);
    for (let i = 0; i < 500 && last() === before; i++) await new Promise((resolve) => setTimeout(resolve, 10));
    expect(last()).not.toBe(before);
    return last();
  }

  const createdAuditOf = (id: string) => audits().find((a: any) => a.action === 'ontology.created' && a.targetId === id);

  async function exportYaml(token: string, id: string, part: 'ontology' | 'mapping') {
    const res = await request(server()).get(`/api/ontologies/${id}/business/export?part=${part}`).set(authHeader(token)).expect(200);
    return res.text;
  }

  it('seeds a valid draft business model when an ontology is created', async () => {
    const contributor = await createMockContributorUser(context);
    const created = await createOntology(contributor.accessToken);
    expect(created.status).toBe('ready');
    const createdAudit = createdAuditOf(created.id);
    expect(createdAudit.meta).toMatchObject({ businessSeed: 'seeded', businessSeedConcepts: expect.any(Number) });
    expect(createdAudit.meta.businessSeedConcepts).toBeGreaterThan(13);

    const entities = store.concepts.filter((c) => c.type === 'entity');
    expect(entities).toHaveLength(13);
    expect(store.concepts.every((c) => c.origin === 'seeded' && c.reviewStatus === 'draft')).toBe(true);
    expect(store.mappings).toHaveLength(13);
    expect(audits().map((a: any) => a.action)).toEqual(expect.arrayContaining(['ontology.business_seeded', 'ontology.created']));
    expect(createdAudit.meta.businessSeedConcepts).toBe(store.concepts.length);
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
    // Only what an export says about itself differs: which ontology, and when
    const said = async (id: string, part: 'ontology' | 'mapping') =>
      (await exportYaml(contributor.accessToken, id, part)).replace(/("?(?:ontology_id|exported_at)"?: ?).*/g, '$1');
    expect(await said(a.id, 'ontology')).toBe(await said(b.id, 'ontology'));
    expect(await said(a.id, 'mapping')).toBe(await said(b.id, 'mapping'));
  });

  it('a failed seed does not fail the ontology; it is logged and recorded', async () => {
    const contributor = await createMockContributorUser(context);
    context.prismaMock.ontologyBusinessModel.create.mockRejectedValueOnce(new Error('database unavailable'));
    const created = await createOntology(contributor.accessToken);
    expect(created.status).toBe('ready');
    expect(createdAuditOf(created.id).meta).toMatchObject({ businessSeed: 'failed', businessSeedConcepts: 0 });
  });

  it('records the five steps of the build and returns them on create, get and list (OB.4)', async () => {
    const contributor = await createMockContributorUser(context);
    const p = context.prismaMock;
    const builds = new Map<string, any>();
    // The row is written with its ontology, then updated while the build holds it (#772)
    const create = p.ontology.create.getMockImplementation() as any;
    p.ontology.create.mockImplementation((async (args: any) => {
      const o = await create(args);
      builds.set(o.id, { ...args.data.build.create, report: null });
      return o;
    }) as any);
    p.ontologyBuild.updateMany.mockImplementation((async ({ where, data }: any) => {
      builds.set(where.ontologyId, { ...builds.get(where.ontologyId), ...data, report: null });
      return { count: 1 };
    }) as any);
    refreshSpy.mockImplementation(async (_id: string, _names: undefined, hooks: any) => {
      hooks.onProjected();
      hooks.onEmbedProgress(0, 8);
      return { embedding: { total: 8, stored: 5, failed: 3, noProvider: false, errorCode: 'embedding_failed' } };
    });

    const res = await request(server())
      .post('/api/ontologies')
      .set(authHeader(contributor.accessToken))
      .send({ name: 'Nómina', semanticModelId })
      .expect(201);
    expect(res.body.data.build).toMatchObject({ kind: 'create', status: 'running', percent: 0, stepIndex: 1, stepCount: 5, finishedAt: null });
    const id: string = res.body.data.id;
    for (let i = 0; i < 500 && !createdAuditOf(id); i++) await new Promise((resolve) => setTimeout(resolve, 10));

    expect(createdAuditOf(id).meta).toMatchObject({
      status: 'ready',
      buildStatus: 'partial',
      failedStep: 'embed_concepts',
      failedStepCode: 'embedding_failed',
    });
    const stored = { ...store.ontologies.get(id), build: builds.get(id) };
    p.ontology.findUnique.mockResolvedValue(stored);
    p.ontology.findMany.mockResolvedValue([stored]);
    p.ontology.count.mockResolvedValue(1);
    const one = await request(server()).get(`/api/ontologies/${id}`).set(authHeader(contributor.accessToken)).expect(200);
    const list = await request(server()).get('/api/ontologies').set(authHeader(contributor.accessToken)).expect(200);
    expect(one.body.data).toMatchObject({ status: 'ready', build: { status: 'partial', percent: 60, stepIndex: 5 } });
    expect(one.body.data.build.steps.map((s: any) => s.state)).toEqual(['done', 'done', 'done', 'done', 'failed']);
    expect(one.body.data.build.steps[2]).toMatchObject({ done: store.concepts.length, total: store.concepts.length });
    expect(list.body.data.items[0].build).toEqual(one.body.data.build);
  });

  it('does not seed when the graph could not be built', async () => {
    const contributor = await createMockContributorUser(context);
    neo().loadGraph.mockRejectedValueOnce(new Error('neo4j down'));
    const created = await createOntology(contributor.accessToken);
    expect(created.status).toBe('failed');
    expect(createdAuditOf(created.id).meta).not.toHaveProperty('businessSeed');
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
      store.versions.length = 0;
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
    it('add_missing adds no second concept for a dataset whose concept has no mapping (#510)', async () => {
      const contributor = await createMockContributorUser(context);
      const created = await createOntology(contributor.accessToken);
      const auth = authHeader(contributor.accessToken);
      const base = `/api/ontologies/${created.id}/business`;
      // Product and Customer lose their mapping; every other dataset stays mapped.
      await request(server()).put(`${base}/concepts/Product/mapping`).set(auth).send({}).expect(200);
      await request(server()).put(`${base}/concepts/Customer/mapping`).set(auth).send({}).expect(200);
      const concepts = JSON.stringify(store.concepts.map(({ updatedAt, ...c }) => c));
      const mappings = store.mappings.length;
      const version = store.models[0].version;

      const res = await request(server()).post(`${base}/seed`).set(auth).send({ mode: 'add_missing' }).expect(201);

      expect(res.body.data).toMatchObject({ mode: 'add_missing', added: [], warnings: [], layerVersion: version });
      const outcomes = res.body.data.datasets as Array<{ dataset: string; skipped?: string }>;
      expect(outcomes.filter((d) => d.skipped === 'unmapped_concept')).toEqual([
        { dataset: 'products', concept: 'Product', mapped: false, skipped: 'unmapped_concept' },
        { dataset: 'customers', concept: 'Customer', mapped: false, skipped: 'unmapped_concept' },
      ]);
      expect(outcomes.filter((d) => d.skipped === 'already_mapped')).toHaveLength(11);
      // Nothing was written: no Product2, no new mapping, same layer version.
      expect(JSON.stringify(store.concepts.map(({ updatedAt, ...c }) => c))).toBe(concepts);
      expect(store.mappings).toHaveLength(mappings);
      expect(store.models[0].version).toBe(version);

      // A dataset that has neither a mapping nor a concept is still seeded beside them.
      const def = currentModel.semantic_model[0];
      def.datasets.push({
        name: 'returns',
        source: 'knecta_bench.returns',
        label: 'returns',
        primary_key: ['return_id'],
        fields: [{ name: 'return_id', expression: { dialects: [] } }, { name: 'product_id', expression: { dialects: [] } }],
      });
      def.relationships.push({ name: 'returns_to_products', from: 'returns', to: 'products', from_columns: ['product_id'], to_columns: ['product_id'] });
      const again = await request(server()).post(`${base}/seed`).set(auth).send({ mode: 'add_missing' }).expect(201);
      expect(again.body.data.added.sort()).toEqual(['Return', 'ReturnId', 'ReturnProductId']);
      expect(again.body.data.datasets.filter((d: any) => d.skipped === 'unmapped_concept').map((d: any) => d.concept)).toEqual(['Product', 'Customer']);
      expect(store.concepts.filter((c) => c.name.startsWith('Product') && c.type === 'entity').map((c) => c.name).sort()).toEqual(['Product', 'ProductPromotion']);
      const ret = await request(server()).get(`${base}/concepts/Return`).set(auth).expect(200);
      expect(ret.body.data.links.map((l: any) => l.concepts)).toEqual([['Product']]);
    });
  });

  describe('POST /business/seed mode refresh_descriptions (#1139)', () => {
    const mode = 'refresh_descriptions';
    const dataset = (name: string) => currentModel.semantic_model[0].datasets.find((d: any) => d.name === name);
    const rows = () => JSON.parse(JSON.stringify(store.concepts.map(({ updatedAt, ...c }) => c)));
    const row = (name: string) => store.concepts.find((c) => c.name === name)!;

    async function setUp() {
      const contributor = await createMockContributorUser(context);
      const auth = authHeader(contributor.accessToken);
      const created = await createOntology(contributor.accessToken);
      const url = `/api/ontologies/${created.id}/business/seed`;
      const seed = (body: object) => request(server()).post(url).set(auth).send(body);
      return { auth, created, url, seed };
    }

    it('stores the hash of every seeded description, and none for a concept a person creates', async () => {
      const t = await setUp();
      expect(store.concepts.every((c) => c.seedDescriptionHash === seedDescriptionHash(c.description))).toBe(true);
      await request(server())
        .post(`/api/ontologies/${t.created.id}/business/concepts`)
        .set(t.auth)
        .send({ name: 'Extra', type: 'EntityType', description: 'By a person.' })
        .expect(201);
      expect(row('Extra').seedDescriptionHash ?? null).toBeNull();
    });

    it('dryRun counts and writes nothing; the run changes the unedited concept only', async () => {
      const t = await setUp();
      dataset('products').description = 'Products, corrected.';
      dataset('customers').description = 'Customers, corrected.';
      row('Customer').description = 'By a person.';
      const before = rows();
      const version = store.models[0].version;

      const dry = await t.seed({ mode, dryRun: true }).expect(201);
      expect(dry.body.data).toMatchObject({ mode, dryRun: true, refreshed: 1, skipped: { edited: 1 }, layerVersion: version });
      expect(rows()).toEqual(before);

      const res = await t.seed({ mode }).expect(201);
      expect(res.body.data).toEqual({ ...dry.body.data, dryRun: false, layerVersion: version + 1 });
      expect(row('Product')).toMatchObject({
        description: 'Products, corrected.',
        seedDescriptionHash: seedDescriptionHash('Products, corrected.'),
        version: 2,
        origin: 'seeded',
        reviewStatus: 'draft',
      });
      expect(rows().filter((c: any) => c.name !== 'Product')).toEqual(before.filter((c: any) => c.name !== 'Product'));
      const audit = audits().filter((a: any) => a.action === 'ontology.business_seeded' && a.meta.mode === mode);
      expect(audit.map((a: any) => a.meta)).toEqual([{ ontologyId: t.created.id, mode, added: 0, changed: 1, removed: 0 }]);
      expect(JSON.stringify(audit)).not.toContain('corrected');

      // Again: nothing left to do, nothing written.
      const again = await t.seed({ mode }).expect(201);
      expect(again.body.data).toMatchObject({ refreshed: 0, layerVersion: version + 1 });
    });

    it('403 for a viewer; 400 for dryRun or includeUnrecorded with another mode', async () => {
      const t = await setUp();
      const viewer = await createMockViewerUser(context);
      await request(server()).post(t.url).set(authHeader(viewer.accessToken)).send({ mode }).expect(403);
      const before = rows();
      await t.seed({ mode: 'add_missing', dryRun: true }).expect(400);
      await t.seed({ mode: 'fill_domains', includeUnrecorded: false }).expect(400);
      await t.seed({ dryRun: true }).expect(400);
      expect(rows()).toEqual(before);
    });

    it('a deleting ontology answers 409 and keeps its concepts', async () => {
      const t = await setUp();
      dataset('products').description = 'Products, corrected.';
      store.ontologies.get(t.created.id).status = 'deleting';
      const before = rows();
      await t.seed({ mode }).expect(409);
      expect(rows()).toEqual(before);
    });
  });

  describe('POST /business/seed mode map_unmapped (#508)', () => {
    const map = { mode: 'map_unmapped' };

    async function setUp() {
      const contributor = await createMockContributorUser(context);
      const auth = authHeader(contributor.accessToken);
      const created = await createOntology(contributor.accessToken);
      const base = `/api/ontologies/${created.id}/business`;
      const get = async (name: string) => (await request(server()).get(`${base}/concepts/${name}`).set(auth).expect(200)).body.data;
      const unmap = (name: string) => request(server()).put(`${base}/concepts/${name}/mapping`).set(auth).send({}).expect(200);
      const seed = () => request(server()).post(`${base}/seed`).set(auth).send(map);
      return { auth, id: created.id as string, base, get, unmap, seed };
    }

    const concept = (name: string) => store.concepts.find((c) => c.name === name)!;
    const seedAudits = () => audits().filter((a: any) => a.action === 'ontology.business_seeded' && a.meta.mode === 'map_unmapped');
    const snapshot = () =>
      JSON.stringify({
        models: store.models.map(({ updatedAt, ...m }) => m),
        concepts: store.concepts.map(({ updatedAt, ...c }) => c),
        mappings: store.mappings.map((m) => [m.conceptId, m.objectMappings, m.linkMappings]),
      });

    it('maps the concepts without a mapping and changes nothing else', async () => {
      const t = await setUp();
      const seededMapping = (await request(server()).get(`${t.base}/concepts/Product/mapping`).set(t.auth).expect(200)).body.data.mapping;
      await t.unmap('Product');
      await t.unmap('Customer');
      const before = { product: await t.get('Product'), customer: await t.get('Customer'), order: await t.get('Order') };
      expect(before.product.status).toBe('none');
      expect(before.customer.status).toBe('none');
      const version = store.models[0].version;
      refreshSpy.mockClear();

      const res = await t.seed().expect(201);

      expect(res.body.data).toEqual({
        mode: 'map_unmapped',
        mapped: [
          { concept: 'Product', dataset: 'products', keySource: 'primary_key' },
          { concept: 'Customer', dataset: 'customers', keySource: 'primary_key' },
        ],
        skipped: [],
        layerVersion: version + 1,
      });
      for (const [name, old] of [['Product', before.product], ['Customer', before.customer]] as const) {
        const now = await t.get(name);
        expect(now.status).toBe('mapped');
        expect(now.version).toBe(old.version + 1);
        expect(now).toMatchObject({ origin: old.origin, reviewStatus: old.reviewStatus, domain: old.domain });
        expect(now.document).toEqual(old.document);
      }
      const restored = (await request(server()).get(`${t.base}/concepts/Product/mapping`).set(t.auth).expect(200)).body.data.mapping;
      expect(restored).toEqual(seededMapping);
      // A concept that had a mapping is not rewritten.
      expect((await t.get('Order')).version).toBe(before.order.version);
      expect(refreshSpy).toHaveBeenCalledWith(t.id, expect.arrayContaining(['Product', 'Customer']));
    });

    it('repairs an ontology of a keyless model as the old seed left it, keeping a person\'s edits', async () => {
      // A data lake reports no key constraints.
      for (const d of currentModel.semantic_model[0].datasets) {
        d.primary_key = [];
        d.unique_keys = [];
      }
      const t = await setUp();
      // As the old seed left it: no mapping, no identify_by, drafts.
      store.mappings.length = 0;
      for (const c of store.concepts) c.identifyBy = [];
      const got = await t.get('Customer');
      const edited = {
        ...got.document,
        description: 'A person or company that buys from us.',
        annotations: { ...got.document.annotations, 'knecta:domain': 'Sales' },
      };
      await request(server()).put(`${t.base}/concepts/Customer`).set(t.auth).set('If-Match', `"${got.version}"`).send(edited).expect(200);
      const before = await t.get('Customer');

      const res = await t.seed().expect(201);

      expect(res.body.data.mapped).toHaveLength(13);
      expect(res.body.data.skipped).toEqual([]);
      const sources = new Set(res.body.data.mapped.map((m: any) => m.keySource));
      expect(sources).toContain('relationship');
      expect(sources).toContain('row');
      for (const c of store.concepts.filter((x) => x.type === 'entity')) {
        expect([c.name, (await t.get(c.name)).status]).toEqual([c.name, 'mapped']);
      }
      const after = await t.get('Customer');
      expect(after).toMatchObject({ origin: before.origin, reviewStatus: before.reviewStatus, domain: 'Sales' });
      expect(after.document.description).toBe('A person or company that buys from us.');
      expect(concept('Order')).toMatchObject({ origin: 'seeded', reviewStatus: 'draft' });
      for (const m of res.body.data.mapped) {
        const identifyBy = (await t.get(m.concept)).document.identify_by;
        if (m.keySource === 'row') expect(identifyBy).toBeUndefined();
        else expect(identifyBy?.length).toBeGreaterThan(0);
      }
    });

    it('maps nothing the second time: no write, no audit, same layer version', async () => {
      const t = await setUp();
      await t.unmap('Product');
      const first = await t.seed().expect(201);
      const after = snapshot();
      const audited = seedAudits().length;
      refreshSpy.mockClear();

      const second = await t.seed().expect(201);

      expect(second.body.data).toEqual({ mode: 'map_unmapped', mapped: [], skipped: [], layerVersion: first.body.data.layerVersion });
      expect(snapshot()).toBe(after);
      expect(seedAudits()).toHaveLength(audited);
      expect(refreshSpy).not.toHaveBeenCalled();
    });

    it('reports concepts it cannot map and leaves them unchanged', async () => {
      const t = await setUp();
      await t.unmap('Product');
      await t.unmap('Customer');
      // Product: its dataset is gone. Customer: its dataset gained a field the concept has no attribute for.
      const def = currentModel.semantic_model[0];
      def.datasets = def.datasets.filter((d: any) => d.name !== 'products');
      def.datasets.find((d: any) => d.name === 'customers').fields.push({ name: 'loyalty_tier', expression: { dialects: [] } });
      const before = snapshot();

      const res = await t.seed().expect(201);

      expect(res.body.data.mapped).toEqual([]);
      expect(res.body.data.skipped).toEqual(
        expect.arrayContaining([
          { concept: 'Product', reason: 'no_matching_dataset' },
          { concept: 'Customer', reason: 'relationships_changed' },
        ]),
      );
      expect(res.body.data.skipped).toHaveLength(2);
      expect(snapshot()).toBe(before);
      expect(seedAudits()).toHaveLength(0);
    });

    it('401 without a token and 403 without ontologies:write', async () => {
      const t = await setUp();
      await t.unmap('Product');
      const viewer = await createMockViewerUser(context);
      const before = snapshot();

      await request(server()).post(`${t.base}/seed`).send(map).expect(401);
      await request(server()).post(`${t.base}/seed`).set(authHeader(viewer.accessToken)).send(map).expect(403);

      expect(snapshot()).toBe(before);
    });

    it('400 when the semantic model has no data', async () => {
      const t = await setUp();
      await t.unmap('Product');
      currentModel = null;
      const before = snapshot();

      await t.seed().expect(400);

      expect(snapshot()).toBe(before);
    });

    it('the response and the audit hold names and counts only, no description or expression', async () => {
      const t = await setUp();
      await t.unmap('Product');

      const res = await t.seed().expect(201);

      const [audit] = seedAudits();
      expect(seedAudits()).toHaveLength(1);
      expect(audit.meta).toEqual({ ontologyId: t.id, mode: 'map_unmapped', added: 0, changed: 1, removed: 0 });
      const text = JSON.stringify([res.body, audit.meta]);
      expect(text).not.toContain('Products sold by the stores.');
      expect(text).not.toContain('products.');
    });

    it('the backfill dry run reports what would be mapped and writes nothing', async () => {
      const t = await setUp();
      await t.unmap('Product');
      context.prismaMock.ontology.findMany.mockResolvedValue([{ id: t.id }] as any);
      const before = snapshot();
      const seeder = context.module.get(BusinessSeedService);

      const dry = await seeder.backfillMappings({ dryRun: true });
      expect(dry).toEqual({ dryRun: true, ontologies: [{ ontologyId: t.id, mapped: 1, skipped: 0 }], failed: [] });
      expect(snapshot()).toBe(before);

      const run = await seeder.backfillMappings();
      expect(run.ontologies).toEqual([{ ontologyId: t.id, mapped: 1, skipped: 0 }]);
      expect(store.mappings).toHaveLength(13);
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
      const audit = await rebuild(auth, created.id);
      expect(audit.meta).toMatchObject({ businessConcepts: store.concepts.length, businessConceptsWithGaps: [] });
      expect(refreshSpy).toHaveBeenCalledWith(created.id, undefined, expect.anything());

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

      const audit = await rebuild(auth, created.id);
      expect(store.mappings).toHaveLength(mappingsBefore);
      const inv = await request(server()).get(`/api/ontologies/${created.id}/business/concepts/Inventory/mapping`).set(auth).expect(200);
      expect(JSON.stringify(inv.body.data.mapping)).toContain('inventory.units_on_hand');
      expect(audit.meta).toMatchObject({ businessConceptsWithGaps: ['Inventory'] });
    });
  });
});
