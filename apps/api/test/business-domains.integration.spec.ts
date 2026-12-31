import request from 'supertest';
import { TestContext, createTestApp, closeTestApp } from './helpers/test-app.helper';
import { resetPrismaMock } from './mocks/prisma.mock';
import { setupBaseMocks } from './fixtures/mock-setup.helper';
import { createMockAdminUser, createMockContributorUser, createMockViewerUser, authHeader, TestUser } from './helpers/auth-mock.helper';
import { installBusinessStore, BusinessStore } from './helpers/business-store.fake';
import { fakeBusinessGraph } from './helpers/business-graph.fake';
import { entityDomains, retailModel } from './helpers/business-domains.fixture';
import { BusinessProjectionService } from '../src/ontologies/business/business-projection.service';
import { BusinessOntologyReadService } from '../src/ontologies/business/business-ontology-read.service';
import { BusinessOntologyService } from '../src/ontologies/business/business-ontology.service';
import { BusinessSeedService } from '../src/ontologies/business/business-seed.service';
import { BusinessSlicesService } from '../src/ontologies/business/business-slices.service';
import { buildBusinessProjection } from '../src/ontologies/business/business-projection-plan';
import { NeoGraphService } from '../src/neo-graph/neo-graph.service';
import { validateBusinessModel } from '../src/ontologies/business/business-validator';
import { Logger } from '@nestjs/common';
import { sheetsOf, workbookOf } from '../src/ontologies/business/excel/__tests__/fixtures';

jest.mock('../src/ontologies/business/business-validator', () => {
  const actual = jest.requireActual('../src/ontologies/business/business-validator');
  return { ...actual, validateBusinessModel: jest.fn(actual.validateBusinessModel) };
});

/**
 * SMQ.20 (#483): the domain endpoints of the business layer over HTTP with the
 * in-memory business store: list, assign, rename, remove, the fill_domains seed
 * mode, RBAC, If-Match, versions, one projection refresh and one validation per
 * call, the summary slice after a write, and audit rows without text.
 */
describe('Business domains (Integration, SMQ.20)', () => {
  let context: TestContext;
  let store: BusinessStore;
  let refreshSpy: jest.SpyInstance;
  const ontologyId = '77777777-7777-4777-8777-777777777777';
  const base = `/api/ontologies/${ontologyId}/business`;
  const server = () => context.app.getHttpServer();
  const validate = validateBusinessModel as unknown as jest.Mock;

  beforeAll(async () => {
    context = await createTestApp({ useMockDatabase: true });
  });

  afterAll(async () => {
    await closeTestApp(context);
  });

  function setSemanticModel(model: unknown) {
    store.ontologies.get(ontologyId).semanticModel = { name: 'retail', model };
  }

  beforeEach(() => {
    resetPrismaMock();
    setupBaseMocks();
    store = installBusinessStore(context.prismaMock);
    store.ontologies.set(ontologyId, { id: ontologyId, name: 'Retail', description: 'Retail ontology', semanticModel: { name: 'retail', model: retailModel() } });
    refreshSpy = jest.spyOn(context.module.get(BusinessProjectionService), 'refresh');
    validate.mockClear();
  });

  afterEach(() => refreshSpy.mockRestore());

  const audits = (action?: string) =>
    context.prismaMock.auditEvent.create.mock.calls.map((c: any[]) => c[0].data).filter((d: any) => !action || d.action === action);
  const layerVersion = () => store.models[0].version as number;
  const conceptRow = (name: string) => store.concepts.find((c) => c.name === name);

  async function seed(user: TestUser) {
    await request(server()).post(`${base}/seed`).set(authHeader(user.accessToken)).send({}).expect(201);
    refreshSpy.mockClear();
    context.prismaMock.auditEvent.create.mockClear();
    validate.mockClear();
  }

  const post = (user: TestUser, path: string, body: unknown, ifMatch: number | string | null = layerVersion()) => {
    const req = request(server()).post(`${base}/${path}`).set(authHeader(user.accessToken));
    if (ifMatch !== null) req.set('If-Match', `"${ifMatch}"`);
    return req.send(body as any);
  };

  describe('seeding carries the domains of the semantic model', () => {
    it('gives entity concepts their dataset domain and none to value types or datasets without one', async () => {
      const user = await createMockContributorUser(context);
      await seed(user);
      expect(entityDomains(store.concepts)).toEqual([
        ['Category', 'Catalog'], ['Customer', 'Sales'], ['DimDate', null], ['Employee', 'Operations'], ['Inventory', 'Operations'],
        ['Order', 'Sales'], ['OrderItem', 'Sales'], ['Product', 'Catalog'], ['ProductPromotion', null], ['Promotion', 'Sales'],
        ['Region', null], ['State', null], ['Store', 'Operations'],
      ]);
      expect(store.concepts.filter((c) => c.type === 'value' && c.domain)).toEqual([]);
      expect(conceptRow('Order').annotations['knecta:domain']).toBe('Sales');
    });

    it('seeding twice from the same model is the same layer and calls no model', async () => {
      const user = await createMockContributorUser(context);
      await seed(user);
      const first = JSON.stringify(entityDomains(store.concepts));
      store.models.length = 0;
      store.concepts.length = 0;
      store.relationships.length = 0;
      store.mappings.length = 0;
      await seed(user);
      expect(JSON.stringify(entityDomains(store.concepts))).toBe(first);
      expect(context.prismaMock.llmTrace.create).not.toHaveBeenCalled();
    });

    it('add_missing gives the domain to the concepts it adds and never changes a concept that exists', async () => {
      const user = await createMockContributorUser(context);
      setSemanticModel(retailModel({}));
      await seed(user);
      expect(entityDomains(store.concepts).filter(([, d]) => d)).toEqual([]);
      // A person assigns Order, and the dataset of Store is "forgotten" so add_missing re-adds it
      await post(user, 'domains/assign', { concepts: ['Order'], domain: 'Mine' }).expect(200);
      const before = JSON.stringify(conceptRow('Order'));
      const storeConcept = conceptRow('Store');
      const idx = store.concepts.indexOf(storeConcept);
      store.concepts.splice(idx, 1);
      store.mappings.splice(0, store.mappings.length, ...store.mappings.filter((m) => m.conceptId !== storeConcept.id));
      setSemanticModel(retailModel());
      const res = await post(user, 'seed', { mode: 'add_missing' }, null).expect(201);
      expect(res.body.data.added).toContain('Store');
      expect(conceptRow('Store').annotations['knecta:domain']).toBe('Operations');
      expect(JSON.stringify(conceptRow('Order'))).toBe(before);
      expect(conceptRow('Order').domain).toBe('Mine');
      // Customer exists without a domain although the model now has one: add_missing leaves it
      expect(conceptRow('Customer').domain).toBeNull();
    });
  });

  describe('POST seed mode fill_domains', () => {
    async function seededWithoutDomains(user: TestUser) {
      setSemanticModel(retailModel({}));
      await seed(user);
      setSemanticModel(retailModel());
    }

    it('fills the entity concepts without a domain from their dataset and answers the counts', async () => {
      const user = await createMockContributorUser(context);
      await seededWithoutDomains(user);
      const res = await post(user, 'seed', { mode: 'fill_domains' }, null).expect(201);
      expect(res.body.data).toEqual({ mode: 'fill_domains', dryRun: false, filled: 9, alreadyAssigned: 0, noDatasetDomain: 4, layerVersion: 2 });
      expect(entityDomains(store.concepts).filter(([, d]) => d)).toHaveLength(9);
      expect(conceptRow('Order').domain).toBe('Sales');
      expect(conceptRow('Region').domain).toBeNull();
      expect(audits('ontology.business_domains_filled')).toHaveLength(1);
      expect(audits('ontology.business_domains_filled')[0].meta).toMatchObject({ ontologyId, requested: 9, changed: 9, layerVersion: 2 });
      expect(refreshSpy).toHaveBeenCalledTimes(1);
    });

    it('never changes a concept that has a domain, and a second run changes nothing', async () => {
      const user = await createMockContributorUser(context);
      await seededWithoutDomains(user);
      await post(user, 'domains/assign', { concepts: ['Order', 'Store'], domain: 'Mine' }).expect(200);
      const res = await post(user, 'seed', { mode: 'fill_domains' }, null).expect(201);
      expect(res.body.data).toMatchObject({ filled: 7, alreadyAssigned: 2, noDatasetDomain: 4 });
      expect(conceptRow('Order').domain).toBe('Mine');
      expect(conceptRow('Store').domain).toBe('Mine');
      const versionAfter = layerVersion();
      const again = await post(user, 'seed', { mode: 'fill_domains' }, null).expect(201);
      expect(again.body.data).toMatchObject({ filled: 0, alreadyAssigned: 9, noDatasetDomain: 4, layerVersion: versionAfter + 0 });
      expect(layerVersion()).toBe(versionAfter);
    });

    it('a dry run answers the counts and writes nothing', async () => {
      const user = await createMockContributorUser(context);
      await seededWithoutDomains(user);
      const seeder = context.module.get(BusinessSeedService);
      const before = JSON.stringify(store);
      const out = await seeder.fillDomains(ontologyId, user.id, { dryRun: true });
      expect(out).toMatchObject({ mode: 'fill_domains', dryRun: true, filled: 9, noDatasetDomain: 4 });
      expect(JSON.stringify(store)).toBe(before);
      expect(refreshSpy).not.toHaveBeenCalled();
    });

    it('leaves alone a concept given a domain between the plan and the write (re-checked in the transaction)', async () => {
      const user = await createMockContributorUser(context);
      await seededWithoutDomains(user);
      const writer = context.module.get(BusinessOntologyService);
      const original = writer.seedDomains.bind(writer);
      const spy = jest.spyOn(writer, 'seedDomains').mockImplementation(async (...args) => {
        // A person sets the domain of Order after the plan was made
        await writer.assignDomain(ontologyId, { concepts: ['Order'], domain: 'Raced' }, layerVersion(), user.id);
        return original(...args);
      });
      try {
        const res = await post(user, 'seed', { mode: 'fill_domains' }, null).expect(201);
        expect(conceptRow('Order').domain).toBe('Raced');
        expect(res.body.data.filled).toBe(8);
        expect(res.body.data.alreadyAssigned).toBe(1);
      } finally {
        spy.mockRestore();
      }
    });

    it('the backfill (onlySeededDrafts) leaves concepts that are not seeded drafts alone and reports them as notSeededDraft', async () => {
      const user = await createMockContributorUser(context);
      await seededWithoutDomains(user);
      conceptRow('Store').origin = 'user';
      conceptRow('Employee').reviewStatus = 'reviewed';
      conceptRow('Inventory').origin = 'import';

      const seeder = context.module.get(BusinessSeedService);
      const out = await seeder.fillDomains(ontologyId, null, { onlySeededDrafts: true });
      expect(out).toMatchObject({ filled: 6, alreadyAssigned: 0, noDatasetDomain: 4, notSeededDraft: 3 });
      for (const n of ['Store', 'Employee', 'Inventory']) expect(conceptRow(n).domain).toBeNull();
      expect(conceptRow('Order').domain).toBe('Sales');
      // The endpoint is less strict: it fills them
      const res = await post(user, 'seed', { mode: 'fill_domains' }, null).expect(201);
      expect(res.body.data).toMatchObject({ filled: 3, alreadyAssigned: 6 });
      expect(res.body.data).not.toHaveProperty('notSeededDraft');
    });

    // Finding: BusinessOntologyService.apply only sets origin/review_status on added concepts, so a concept
    // changed through PUT /concepts/:name stays "seeded draft" and the backfill cannot tell it was edited.
    it.todo('the backfill leaves a seeded concept alone after a person edited it through PUT /concepts/:name');

    it('backfillDomains runs over every ready ontology with a business model, dry run first', async () => {
      const user = await createMockContributorUser(context);
      await seededWithoutDomains(user);
      context.prismaMock.ontology.findMany.mockResolvedValue([{ id: ontologyId }]);
      const seeder = context.module.get(BusinessSeedService);
      const dry = await seeder.backfillDomains({ dryRun: true });
      expect(dry).toEqual({ dryRun: true, ontologies: [{ ontologyId, filled: 9, alreadyAssigned: 0, noDatasetDomain: 4, notSeededDraft: 0 }], failed: [] });
      expect(entityDomains(store.concepts).filter(([, d]) => d)).toEqual([]);
      const real = await seeder.backfillDomains();
      expect(real.ontologies[0]).toMatchObject({ filled: 9 });
      expect(conceptRow('Order').domain).toBe('Sales');
    });
  });

  describe('RBAC and preconditions', () => {
    it('401 without a token', async () => {
      await request(server()).get(`${base}/domains`).expect(401);
      for (const p of ['assign', 'rename', 'remove', 'suggest']) await request(server()).post(`${base}/domains/${p}`).send({}).expect(401);
    });

    it('a Viewer reads the domains and gets 403 on every write and on suggest, changing nothing', async () => {
      const contributor = await createMockContributorUser(context);
      await seed(contributor);
      const viewer = await createMockViewerUser(context);
      await request(server()).get(`${base}/domains`).set(authHeader(viewer.accessToken)).expect(200);
      const before = JSON.stringify(store);
      await post(viewer, 'domains/assign', { concepts: ['Order'], domain: 'X' }).expect(403);
      await post(viewer, 'domains/rename', { from: 'Sales', to: 'X' }).expect(403);
      await post(viewer, 'domains/remove', { domain: 'Sales' }).expect(403);
      await post(viewer, 'domains/suggest', {}, null).expect(403);
      await post(viewer, 'seed', { mode: 'fill_domains' }, null).expect(403);
      expect(JSON.stringify(store)).toBe(before);
    });

    it('the domain routes are not web-session-only: a personal access token is treated like on the other business routes', async () => {
      const { readFileSync } = await import('fs');
      const { join } = await import('path');
      const text = readFileSync(join(__dirname, '../src/ontologies/business/business-ontology.controller.ts'), 'utf8');
      for (const route of ["'domains'", "'domains/assign'", "'domains/rename'", "'domains/remove'", "'domains/suggest'"]) {
        const at = text.indexOf(`(${route})`);
        expect(at).toBeGreaterThan(-1);
        const auth = text.slice(at, at + 200).match(/@Auth\(([^)]*)\)/)![1];
        expect(auth).not.toMatch(/webSessionOnly/);
      }
    });

    it('writes need If-Match: 428 when absent, 409 when stale, and change nothing', async () => {
      const user = await createMockContributorUser(context);
      await seed(user);
      const before = JSON.stringify(store);
      const calls: Array<[string, unknown]> = [
        ['domains/assign', { concepts: ['Order'], domain: 'X' }],
        ['domains/rename', { from: 'Sales', to: 'X' }],
        ['domains/remove', { domain: 'Sales' }],
      ];
      for (const [path, body] of calls) {
        await post(user, path, body, null).expect(428);
        const stale = await post(user, path, body, layerVersion() + 5).expect(409);
        expect(stale.body.details).toMatchObject({ reason: 'stale', currentVersion: layerVersion() });
      }
      expect(JSON.stringify(store)).toBe(before);
      expect(refreshSpy).not.toHaveBeenCalled();
    });

    it('404 for an unknown ontology', async () => {
      const user = await createMockAdminUser(context);
      const other = '/api/ontologies/88888888-8888-4888-8888-888888888888/business/domains';
      await request(server()).get(other).set(authHeader(user.accessToken)).expect(404);
    });
  });

  describe('GET domains', () => {
    it('counts entity concepts per domain in name order, the unassigned ones, and the layer version', async () => {
      const user = await createMockViewerUser(context);
      const contributor = await createMockContributorUser(context);
      await seed(contributor);
      const res = await request(server()).get(`${base}/domains`).set(authHeader(user.accessToken)).expect(200);
      expect(res.body.data).toEqual({
        layerVersion: 1,
        domains: [{ name: 'Catalog', concepts: 2, description: null }, { name: 'Operations', concepts: 3, description: null }, { name: 'Sales', concepts: 4, description: null }],
        unassigned: 4,
      });
    });

    it('is an empty list before the first write', async () => {
      const user = await createMockViewerUser(context);
      const res = await request(server()).get(`${base}/domains`).set(authHeader(user.accessToken)).expect(200);
      expect(res.body.data).toEqual({ layerVersion: 0, domains: [], unassigned: 0 });
    });
  });

  describe('POST domains/assign', () => {
    let user: TestUser;
    beforeEach(async () => {
      user = await createMockContributorUser(context);
      await seed(user);
    });

    it('sets the domain of the named concepts: annotation and read copy, versions, one refresh', async () => {
      const res = await post(user, 'domains/assign', { concepts: ['Region', 'State'], domain: 'Geography' }).expect(200);
      expect(res.body.data).toMatchObject({ layerVersion: 2, changed: 2 });
      expect(res.body.data.domains).toEqual([
        { name: 'Catalog', concepts: 2, description: null }, { name: 'Geography', concepts: 2, description: null }, { name: 'Operations', concepts: 3, description: null }, { name: 'Sales', concepts: 4, description: null },
      ]);
      for (const name of ['Region', 'State']) {
        expect(conceptRow(name).annotations['knecta:domain']).toBe('Geography');
        expect(conceptRow(name).domain).toBe('Geography');
        expect(conceptRow(name).version).toBe(2);
      }
      // Nothing else changed
      expect(conceptRow('Order').version).toBe(1);
      expect(conceptRow('Order').origin).toBe('seeded');
      expect(conceptRow('Region').annotations['knecta:display_name']).toBeDefined();
      expect(layerVersion()).toBe(2);
      expect(refreshSpy).toHaveBeenCalledTimes(1);
      expect([...refreshSpy.mock.calls[0][1]].sort()).toEqual(['Region', 'State']);
    });

    it('clears the domain with null and keeps the other annotations', async () => {
      const res = await post(user, 'domains/assign', { concepts: ['Order', 'Customer'], domain: null }).expect(200);
      expect(res.body.data.changed).toBe(2);
      expect(conceptRow('Order').domain).toBeNull();
      expect(conceptRow('Order').annotations).not.toHaveProperty('knecta:domain');
      expect(conceptRow('Order').annotations['knecta:display_name']).toBeDefined();
      expect(res.body.data.domains.find((d: any) => d.name === 'Sales').concepts).toBe(2);
    });

    it('422 CONCEPTS_NOT_FOUND names the unknown concepts and writes nothing', async () => {
      const before = JSON.stringify(store);
      const res = await post(user, 'domains/assign', { concepts: ['Region', 'Nope', 'Ghost'], domain: 'Geography' }).expect(422);
      expect(res.body.code).toBe('CONCEPTS_NOT_FOUND');
      expect(res.body.details.unknown).toEqual(['Nope', 'Ghost']);
      expect(JSON.stringify(store)).toBe(before);
      expect(refreshSpy).not.toHaveBeenCalled();
      expect(audits('ontology.business_domain_assigned')).toHaveLength(0);
    });

    it('collapses duplicate names', async () => {
      const res = await post(user, 'domains/assign', { concepts: ['Region', 'Region', 'State', 'Region'], domain: 'Geography' }).expect(200);
      expect(res.body.data.changed).toBe(2);
      expect(audits('ontology.business_domain_assigned')[0].meta.requested).toBe(2);
    });

    it('400 for 501 names, for none, and for a body the schema refuses', async () => {
      await post(user, 'domains/assign', { concepts: Array.from({ length: 501 }, (_, i) => `C${i}`), domain: 'X' }).expect(400);
      await post(user, 'domains/assign', { concepts: [], domain: 'X' }).expect(400);
      await post(user, 'domains/assign', { concepts: ['Region'] }).expect(400);
      await post(user, 'domains/assign', { concepts: ['Region'], domain: 'X', extra: 1 }).expect(400);
      await post(user, 'domains/assign', { concepts: ['Region'], domain: 5 }).expect(400);
      expect(layerVersion()).toBe(1);
    });

    it.each([['Unassigned'], ['unassigned'], [''], ['   '], ['x'.repeat(61)]])('422 DOMAIN_NAME_INVALID for the name %j', async (name) => {
      const res = await post(user, 'domains/assign', { concepts: ['Region'], domain: name }).expect(422);
      expect(res.body.code).toBe('DOMAIN_NAME_INVALID');
      expect(layerVersion()).toBe(1);
    });

    it('trims the name and takes the spelling a domain of the layer already has', async () => {
      await post(user, 'domains/assign', { concepts: ['Region'], domain: '  sales ' }).expect(200);
      expect(conceptRow('Region').domain).toBe('Sales');
      await post(user, 'domains/assign', { concepts: ['State'], domain: '60 chars '.padEnd(60, 'x') }).expect(200);
    });

    it('validates the whole model once and refreshes the projection once for 300 concepts', async () => {
      const bulk = Array.from({ length: 300 }, (_, i) => ({ name: `Bulk${String(i).padStart(3, '0')}`, type: 'EntityType' }));
      await request(server()).post(`${base}/import`).set(authHeader(user.accessToken)).send({ mode: 'merge', ontology: { version: '0.3.0.dev0', name: 'Retail', concepts: bulk } }).expect(200);
      refreshSpy.mockClear();
      validate.mockClear();
      const before = layerVersion();
      const res = await post(user, 'domains/assign', { concepts: bulk.map((c) => c.name), domain: 'Bulk' }).expect(200);
      expect(res.body.data.changed).toBe(300);
      expect(layerVersion()).toBe(before + 1);
      expect(validate).toHaveBeenCalledTimes(1);
      expect(refreshSpy).toHaveBeenCalledTimes(1);
      expect(refreshSpy.mock.calls[0][1]).toHaveLength(300);
      expect(store.concepts.filter((c) => c.domain === 'Bulk')).toHaveLength(300);
      expect(store.concepts.filter((c) => c.domain === 'Bulk').every((c) => c.version === 2)).toBe(true);
    });

    it('audit holds ids, the domain name and counts only', async () => {
      await post(user, 'domains/assign', { concepts: ['Region', 'State'], domain: 'Geography' }).expect(200);
      const [row] = audits('ontology.business_domain_assigned');
      expect(row).toMatchObject({ actorUserId: user.id, targetType: 'ontology', targetId: ontologyId });
      expect(row.meta).toEqual({ ontologyId, domain: 'Geography', requested: 2, changed: 2, layerVersion: 2 });
    });
  });

  describe('POST domains/rename', () => {
    let user: TestUser;
    beforeEach(async () => {
      user = await createMockContributorUser(context);
      await seed(user);
    });

    it('moves every concept of the domain to the new name', async () => {
      const res = await post(user, 'domains/rename', { from: 'Operations', to: 'Ops' }).expect(200);
      expect(res.body.data).toMatchObject({ layerVersion: 2, changed: 3 });
      expect(res.body.data.domains.map((d: any) => d.name)).toEqual(['Catalog', 'Ops', 'Sales']);
      for (const n of ['Store', 'Employee', 'Inventory']) expect(conceptRow(n).domain).toBe('Ops');
      expect(conceptRow('Order').version).toBe(1);
      expect(refreshSpy).toHaveBeenCalledTimes(1);
      expect(audits('ontology.business_domain_renamed')[0].meta).toEqual({ ontologyId, from: 'Operations', to: 'Ops', merged: false, changed: 3, layerVersion: 2 });
    });

    it('merges into an existing domain', async () => {
      const res = await post(user, 'domains/rename', { from: 'Catalog', to: 'Sales' }).expect(200);
      expect(res.body.data.changed).toBe(2);
      expect(res.body.data.domains).toEqual([{ name: 'Operations', concepts: 3, description: null }, { name: 'Sales', concepts: 6, description: null }]);
      expect(audits('ontology.business_domain_renamed')[0].meta.merged).toBe(true);
    });

    it('a target that differs from another domain only by letter case takes that domain spelling', async () => {
      await post(user, 'domains/rename', { from: 'Operations', to: 'catalog' }).expect(200);
      expect(conceptRow('Store').domain).toBe('Catalog');
      expect(await request(server()).get(`${base}/domains`).set(authHeader(user.accessToken)).then((r) => r.body.data.domains.map((d: any) => d.name))).toEqual(['Catalog', 'Sales']);
    });

    it('fixes a case-only spelling of the domain itself', async () => {
      const res = await post(user, 'domains/rename', { from: 'Sales', to: 'SALES' }).expect(200);
      expect(res.body.data.changed).toBe(4);
      expect(conceptRow('Order').domain).toBe('SALES');
      expect(conceptRow('Order').annotations['knecta:domain']).toBe('SALES');
    });

    it('404 DOMAIN_NOT_FOUND for an unknown from (matched exactly), writing nothing', async () => {
      const before = JSON.stringify(store);
      for (const from of ['Nope', 'sales', '']) {
        const res = await post(user, 'domains/rename', { from: from || ' ', to: 'X' }).expect(404);
        expect(res.body.code).toBe('DOMAIN_NOT_FOUND');
      }
      expect(JSON.stringify(store)).toBe(before);
    });

    it('400 DOMAIN_UNCHANGED when from equals to', async () => {
      const res = await post(user, 'domains/rename', { from: 'Sales', to: 'Sales' }).expect(400);
      expect(res.body.code).toBe('DOMAIN_UNCHANGED');
      expect(layerVersion()).toBe(1);
    });

    it.each([['Unassigned'], ['UNASSIGNED'], [' '], ['x'.repeat(61)]])('422 DOMAIN_NAME_INVALID for the target %j', async (to) => {
      const res = await post(user, 'domains/rename', { from: 'Sales', to }).expect(422);
      expect(res.body.code).toBe('DOMAIN_NAME_INVALID');
      expect(layerVersion()).toBe(1);
    });

    it('400 for a body the schema refuses', async () => {
      await post(user, 'domains/rename', { from: 'Sales' }).expect(400);
      await post(user, 'domains/rename', { from: 'Sales', to: 'X', extra: true }).expect(400);
    });
  });

  describe('POST domains/remove', () => {
    let user: TestUser;
    beforeEach(async () => {
      user = await createMockContributorUser(context);
      await seed(user);
    });

    it('unassigns every concept of the domain and deletes none', async () => {
      const concepts = store.concepts.length;
      const res = await post(user, 'domains/remove', { domain: 'Operations' }).expect(200);
      expect(res.body.data).toMatchObject({ layerVersion: 2, changed: 3 });
      expect(res.body.data.domains.map((d: any) => d.name)).toEqual(['Catalog', 'Sales']);
      expect(store.concepts).toHaveLength(concepts);
      for (const n of ['Store', 'Employee', 'Inventory']) {
        expect(conceptRow(n).domain).toBeNull();
        expect(conceptRow(n).annotations).not.toHaveProperty('knecta:domain');
        expect(conceptRow(n).annotations['knecta:display_name']).toBeDefined();
      }
      const list = await request(server()).get(`${base}/domains`).set(authHeader(user.accessToken)).expect(200);
      expect(list.body.data.unassigned).toBe(7);
      expect(audits('ontology.business_domain_removed')[0].meta).toEqual({ ontologyId, domain: 'Operations', changed: 3, layerVersion: 2 });
    });

    it('404 DOMAIN_NOT_FOUND for an unknown domain; 400 for no domain', async () => {
      const res = await post(user, 'domains/remove', { domain: 'Nope' }).expect(404);
      expect(res.body.code).toBe('DOMAIN_NOT_FOUND');
      await post(user, 'domains/remove', {}).expect(400);
      expect(layerVersion()).toBe(1);
    });
  });

  describe('summary and overview after a write', () => {
    it('GET summary shows the new domain once the layer version moved (cache keyed by the layer version)', async () => {
      const user = await createMockContributorUser(context);
      await seed(user);
      const graph = fakeBusinessGraph();
      (context.module.get(NeoGraphService).readTransaction as jest.Mock).mockImplementation(graph.readTransaction);
      const slices = context.module.get(BusinessSlicesService);
      slices.invalidate();
      const sync = async () => {
        const layer = await context.module.get(BusinessOntologyReadService).loadLayer(ontologyId, { withSemanticModel: true });
        graph.projections.set(ontologyId, buildBusinessProjection({ document: layer.document, mappings: layer.mappings, semanticModel: layer.ontology.semanticModel }));
      };
      const summary = async () => (await request(server()).get(`${base}/summary`).set(authHeader(user.accessToken)).expect(200)).body.data;

      await sync();
      const before = await summary();
      expect(before.domains.map((d: any) => d.name)).not.toContain('Geography');
      expect(before.domains.find((d: any) => d.name === 'Unassigned').concepts).toBe(4);

      await post(user, 'domains/assign', { concepts: ['Region', 'State'], domain: 'Geography' }).expect(200);
      await sync();
      const after = await summary();
      expect(after.domains.find((d: any) => d.name === 'Geography').concepts).toBe(2);
      expect(after.domains.find((d: any) => d.name === 'Unassigned').concepts).toBe(2);

      await post(user, 'domains/rename', { from: 'Geography', to: 'Places' }).expect(200);
      await sync();
      const renamed = await summary();
      expect(renamed.domains.map((d: any) => d.name)).toEqual(expect.arrayContaining(['Places']));
      expect(renamed.domains.map((d: any) => d.name)).not.toContain('Geography');
      (context.module.get(NeoGraphService).readTransaction as jest.Mock).mockReset();
      const overview = (await request(server()).get(`${base}/overview`).set(authHeader(user.accessToken)).expect(200)).body.data;
      expect(overview.domains).toEqual(expect.arrayContaining(['Places']));
    });
  });

  describe('audit rows never hold text', () => {
    it('holds no description, display name or expression, only ids, names and counts', async () => {
      const user = await createMockContributorUser(context);
      await seed(user);
      await post(user, 'domains/assign', { concepts: ['Region'], domain: 'Geography' }).expect(200);
      await post(user, 'domains/rename', { from: 'Geography', to: 'Places' }).expect(200);
      await post(user, 'domains/remove', { domain: 'Places' }).expect(200);
      const rows = audits().filter((a: any) => /business_domain/.test(a.action));
      expect(rows.map((r: any) => r.action)).toEqual(['ontology.business_domain_assigned', 'ontology.business_domain_renamed', 'ontology.business_domain_removed']);
      const text = JSON.stringify(rows);
      for (const secret of ['Products sold by the stores', 'region_id', 'regions', 'knecta:']) expect(text).not.toContain(secret);
      for (const r of rows) for (const v of Object.values(r.meta)) expect(['string', 'number', 'boolean']).toContain(typeof v);
    });
  });

  describe('domains of their own (#1291)', () => {
    const SECRET = 'Money the shop takes in, ask Rosario';
    let user: TestUser;
    let logged: string[];
    let logs: jest.SpyInstance[];

    beforeEach(async () => {
      user = await createMockContributorUser(context);
      logged = [];
      logs = (['log', 'warn', 'error', 'debug'] as const).map((level) =>
        jest.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => void logged.push(JSON.stringify(args))),
      );
    });
    afterEach(() => logs.forEach((l) => l.mockRestore()));

    const version = () => (store.models[0]?.version as number | undefined) ?? 0;
    const send = (path: string, body: unknown, ifMatch: number | null = version()) => post(user, path, body, ifMatch);
    const get = async (path: string) => (await request(server()).get(`${base}${path}`).set(authHeader(user.accessToken)).expect(200)).body.data;
    const domains = async () => (await get('/domains')).domains as { name: string; concepts: number; description: string | null }[];
    const names = async () => (await domains()).map((d) => d.name);
    const listed = () => (store.models[0]?.annotations?.['knecta:domains'] ?? []) as { name: string; description?: string }[];
    const call = (method: 'put' | 'delete', path: string, match: number) =>
      request(server())[method](`${base}/${path}`).set(authHeader(user.accessToken)).set('If-Match', `"${match}"`);
    const concept = (name: string, domain?: string) =>
      request(server())
        .post(`${base}/concepts`)
        .set(authHeader(user.accessToken))
        .send({ name, type: 'EntityType', ...(domain ? { annotations: { 'knecta:domain': domain } } : {}) })
        .expect(201);
    const exported = async (format: 'json' | 'yaml') =>
      (await request(server()).get(`${base}/export?part=ontology&format=${format}`).set(authHeader(user.accessToken)).expect(200)).text;
    const layer = () => context.module.get(BusinessOntologyReadService).loadLayer(ontologyId, { withSemanticModel: true });

    async function useGraph() {
      const graph = fakeBusinessGraph();
      (context.module.get(NeoGraphService).readTransaction as jest.Mock).mockImplementation(graph.readTransaction);
      context.module.get(BusinessSlicesService).invalidate();
      const current = await layer();
      graph.projections.set(ontologyId, buildBusinessProjection({ document: current.document, mappings: current.mappings, semanticModel: current.ontology.semanticModel }));
    }

    it('adds a domain at version 0; GET domains, the model record and the summary have it without any concept', async () => {
      await useGraph();
      const res = await send('domains', { name: ' Finance ', description: SECRET }, 0).expect(201);
      expect(res.body.data).toEqual({ layerVersion: 1, changed: 0, domains: [{ name: 'Finance', concepts: 0, description: SECRET }] });
      expect(await domains()).toEqual(res.body.data.domains);
      expect((await get('')).counts.domains).toBe(1);
      expect((await get('/summary')).domains).toEqual([{ name: 'Finance', concepts: 0, attention: { none: 0, partial: 0, conflicting: 0 } }]);
      // The cache is per layer version: the next domain write is seen
      await send('domains', { name: 'Audit' }).expect(201);
      expect((await get('/summary')).domains.map((d: any) => d.name)).toEqual(['Audit', 'Finance']);

      const [row] = audits('ontology.business_domain_added');
      expect(row.meta).toEqual({ ontologyId, domain: 'Finance', described: true, layerVersion: 1 });
      expect(JSON.stringify([audits(), logged])).not.toContain('Rosario');
      expect(store.versions.map((v) => v.action)).toEqual(expect.arrayContaining(['domain_added']));
    });

    it('refuses a taken name, a bad name or description, a missing or stale If-Match and a viewer', async () => {
      await send('domains', { name: 'Finance' }, 0).expect(201);
      const taken = await send('domains', { name: 'finance' }).expect(409);
      expect(taken.body).toMatchObject({ code: 'DOMAIN_EXISTS', details: { domain: 'Finance' } });
      expect((await send('domains', { name: 'Unassigned' }).expect(422)).body.code).toBe('DOMAIN_NAME_INVALID');
      expect((await send('domains', { name: 'A', description: 'x'.repeat(1001) }).expect(422)).body.code).toBe('DOMAIN_DESCRIPTION_TOO_LONG');
      await send('domains', { name: 'A' }, null).expect(428);
      await send('domains', { name: 'A' }, 0).expect(409);
      const viewer = await createMockViewerUser(context);
      await post(viewer, 'domains', { name: 'A' }, 1).expect(403);
      await post(viewer, 'domains/describe', { domain: 'Finance', description: 'x' }, 1).expect(403);
      expect(await names()).toEqual(['Finance']);
    });

    it('describes a domain; the same text writes nothing; null removes the description', async () => {
      await concept('Order', 'Sales');
      expect(listed()).toEqual([]);
      const first = await send('domains/describe', { domain: 'sales', description: SECRET }).expect(200);
      expect(first.body.data).toEqual({ layerVersion: 2, changed: 0, domains: [{ name: 'Sales', concepts: 1, description: SECRET }] });
      const versions = store.versions.length;
      const again = await send('domains/describe', { domain: 'Sales', description: SECRET }).expect(200);
      expect(again.body.data).toEqual(first.body.data);
      expect(store.versions).toHaveLength(versions);
      await send('domains/describe', { domain: 'Sales', description: null }).expect(200);
      expect(listed()).toEqual([]);
      expect(await domains()).toEqual([{ name: 'Sales', concepts: 1, description: null }]);
      expect((await send('domains/describe', { domain: 'Nowhere', description: 'x' }).expect(404)).body.code).toBe('DOMAIN_NOT_FOUND');
      expect(audits('ontology.business_domain_described').map((a: any) => a.meta.described)).toEqual([true, false]);
      expect(JSON.stringify([audits(), logged])).not.toContain('Rosario');
    });

    describe('a domain stays when its last concept leaves it', () => {
      beforeEach(async () => {
        await concept('Order', 'Sales');
        refreshSpy.mockClear();
      });
      const stays = async () => {
        expect(await domains()).toEqual([{ name: 'Sales', concepts: 0, description: null }, ...(await domains()).filter((d) => d.name !== 'Sales')]);
        expect(listed()).toEqual([{ name: 'Sales' }]);
      };

      it('by assign', async () => {
        await send('domains/assign', { concepts: ['Order'], domain: null }).expect(200);
        await stays();
      });

      it('by compose', async () => {
        const got = await request(server()).get(`${base}/concepts/Order/compose`).set(authHeader(user.accessToken)).expect(200);
        const { displayName, synonyms } = got.body.data;
        await call('put', 'concepts/Order/compose', version()).send({ displayName, synonyms, attributes: [], relationships: [] }).expect(200);
        await stays();
      });

      it('by PUT concept', async () => {
        await call('put', 'concepts/Order', conceptRow('Order').version).send({ name: 'Order', type: 'EntityType' }).expect(200);
        await stays();
      });

      it('by DELETE concept', async () => {
        await call('delete', 'concepts/Order', conceptRow('Order').version).expect((r) => expect([200, 204]).toContain(r.status));
        await stays();
      });

      it('by a merge import', async () => {
        const res = await send('import', {
          mode: 'merge',
          ontology: { version: '0.3.0.dev0', name: 'retail', concepts: [{ name: 'Order', type: 'EntityType' }] },
        }, null).expect((r) => expect([200, 201]).toContain(r.status));
        expect(res.body.data.domains).toEqual({ added: [], changed: [], removed: [] });
        await stays();
      });

      it('by a workbook import', async () => {
        const current = await layer();
        const sheets = sheetsOf(current);
        sheets.concepts[0].cells.domain = null;
        await context.module.get(BusinessOntologyService).importWorkbook(
          ontologyId,
          { workbook: workbookOf(sheets), mode: 'merge', fileName: 'a.xlsx', dryRun: false, onStep: async () => undefined },
          version(),
          user.id,
        );
        expect(conceptRow('Order').domain).toBeNull();
        await stays();
      });
    });

    it('rename, merge and remove leave no old name in the list; a merge keeps the description of the target, or takes the one it lacks', async () => {
      await send('domains', { name: 'Finance', description: 'money' }, 0).expect(201);
      await send('domains', { name: 'Sales' }).expect(201);
      await send('domains/rename', { from: 'Finance', to: 'Money' }).expect(200);
      expect(listed()).toEqual([{ name: 'Money', description: 'money' }, { name: 'Sales' }]);
      await send('domains/rename', { from: 'Money', to: 'sales' }).expect(200);
      expect(listed()).toEqual([{ name: 'Sales', description: 'money' }]);
      await send('domains', { name: 'Ops', description: 'ops' }).expect(201);
      await send('domains/rename', { from: 'Sales', to: 'Ops' }).expect(200);
      expect(listed()).toEqual([{ name: 'Ops', description: 'ops' }]);
      await concept('Order', 'Ops');
      await send('domains/remove', { domain: 'Ops' }).expect(200);
      expect(listed()).toEqual([]);
      expect(await domains()).toEqual([]);
      expect(conceptRow('Order').domain).toBeNull();
      expect((await send('domains/remove', { domain: 'Ops' }).expect(404)).body.code).toBe('DOMAIN_NOT_FOUND');
    });

    it('a replace import drops the old list and reports it, dry run included', async () => {
      await send('domains', { name: 'Old' }, 0).expect(201);
      const ontology = {
        version: '0.3.0.dev0',
        name: 'retail',
        annotations: { 'knecta:domains': [{ name: 'New', description: 'n' }] },
        concepts: [{ name: 'Order', type: 'EntityType' }],
      };
      const dry = await send('import', { mode: 'replace', dryRun: true, ontology }, null).expect((r) => expect([200, 201]).toContain(r.status));
      expect(dry.body.data.domains).toEqual({ added: ['New'], changed: [], removed: ['Old'] });
      expect(await names()).toEqual(['Old']);
      await send('import', { mode: 'replace', ontology }, null).expect((r) => expect([200, 201]).toContain(r.status));
      expect(await domains()).toEqual([{ name: 'New', concepts: 0, description: 'n' }]);
    });

    it.each(['json', 'yaml'] as const)('export and replace import as %s keep domains and descriptions', async (format) => {
      await send('domains', { name: 'Empty', description: 'nothing yet' }, 0).expect(201);
      await concept('Order', 'Sales');
      await send('domains/describe', { domain: 'Sales', description: 'orders' }).expect(200);
      const before = await domains();
      const document = await exported(format);
      await send('domains/remove', { domain: 'Empty' }).expect(200);
      // The layer changed after the export (#1511)
      expect((await send('import', { mode: 'replace', ontology: document }, null).expect(409)).body.code).toBe('FILE_OUTDATED');
      await send('import', { mode: 'replace', ontology: document, acceptOutdated: true }, null).expect((r) => expect([200, 201]).toContain(r.status));
      expect(await domains()).toEqual(before);
    });

    it('a layer whose domains only were worked on still seeds, keeps them, and a rebuild keeps them', async () => {
      await send('domains', { name: 'Finance', description: 'money' }, 0).expect(201);
      await send('domains', { name: 'catalog', description: 'listed spelling' }).expect(201);
      await send('seed', {}, null).expect(201);
      expect(store.concepts.length).toBeGreaterThan(13);
      const after = await domains();
      expect(after.find((d) => d.name === 'Finance')).toEqual({ name: 'Finance', concepts: 0, description: 'money' });
      expect(after.find((d) => d.name === 'catalog')).toEqual({ name: 'catalog', concepts: 2, description: 'listed spelling' });
      await context.module.get(BusinessSeedService).afterRebuild(ontologyId, user.id);
      expect(await domains()).toEqual(after);
      // Seeded now: a second first seed is refused
      await send('seed', {}, null).expect(409);
    });

    it('every slice shows the listed spelling of a domain a concept writes in another case', async () => {
      await concept('Order', 'SALES');
      await concept('Invoice', 'sales');
      await send('domains/describe', { domain: 'Sales', description: 'orders' }).expect(200);
      const [{ name }] = await domains();
      await useGraph();
      expect((await get('/summary')).domains.map((d: any) => [d.name, d.concepts])).toEqual([[name, 2]]);
      expect((await get('/overview')).domains).toEqual([name]);
      const rows = (await get(`/concepts?domain=${encodeURIComponent(name)}`)).items;
      expect(rows.map((r: any) => [r.name, r.domain])).toEqual([['Invoice', name], ['Order', name]]);
    });

    it('an imported name with outer spaces can be renamed and removed', async () => {
      const ontology = { version: '0.3.0.dev0', name: 'retail', annotations: { 'knecta:domains': [{ name: ' Sales ' }, { name: 'Ops  team ' }] }, concepts: [] };
      await send('import', { mode: 'merge', ontology }, null).expect((r) => expect([200, 201]).toContain(r.status));
      expect(await names()).toEqual(['Ops team', 'Sales']);
      await send('domains/rename', { from: 'Sales', to: 'Money' }).expect(200);
      await send('domains/remove', { domain: 'Ops team' }).expect(200);
      expect(await names()).toEqual(['Money']);
    });

    it('a concept that writes a listed name with repeated spaces is in that domain, and does not block writes', async () => {
      await send('domains', { name: 'A B' }, 0).expect(201);
      await concept('Order', 'A  B');
      expect(await domains()).toEqual([{ name: 'A B', concepts: 1, description: null }]);
      await send('domains/assign', { concepts: ['Order'], domain: null }).expect(200);
      expect(await domains()).toEqual([{ name: 'A B', concepts: 0, description: null }]);
    });

    it('does not take a layer for unseeded when part of its history is gone', async () => {
      await concept('Order');
      await call('delete', 'concepts/Order', conceptRow('Order').version).expect((r) => expect([200, 204]).toContain(r.status));
      await send('domains', { name: 'Finance' }).expect(201);
      // Retention: only the version of the domain is left
      store.versions.splice(0, store.versions.length - 1);
      await context.module.get(BusinessSeedService).seedAtCreation(ontologyId, user.id);
      await context.module.get(BusinessSeedService).afterRebuild(ontologyId, user.id);
      expect(store.concepts).toHaveLength(0);
    });

    it('the build seeds a layer that only had domains worked on', async () => {
      await send('domains', { name: 'Finance' }, 0).expect(201);
      await context.module.get(BusinessSeedService).seedAtCreation(ontologyId, user.id);
      expect(store.concepts.length).toBeGreaterThan(13);
      expect(await names()).toContain('Finance');
    });
  });
});
