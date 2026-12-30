/**
 * CH.4 (#1165): every write of a business layer stores one version, on a real
 * PostgreSQL. The writes go through the controller, the seed service and the
 * ontology build; each version must rebuild to the layer as it was after it.
 *
 * Runs only when CHANGE_HISTORY_IT_DATABASE names a throwaway database with
 * all migrations applied. Neo4j is not needed: the graph is a stub.
 */
import { randomUUID } from 'crypto';
import { PrismaClient } from '@prisma/client';
import { buildOsiModel } from '../src/benchmarks/packs/knecta-fixture/osi-model';
import { businessDocumentsOf, businessStateOf, ensureBusinessHistory } from '../src/change-history/business-history';
import { loadState } from '../src/change-history/change-store';
import { stateHash } from '../src/change-history/rebuild';
import { OntologyBuildService } from '../src/ontologies/build/ontology-build.service';
import { composedConcept, layerContext } from '../src/ontologies/business/business-compose';
import { BusinessOntologyReadService } from '../src/ontologies/business/business-ontology-read.service';
import { BusinessOntologyController } from '../src/ontologies/business/business-ontology.controller';
import { BusinessOntologyService } from '../src/ontologies/business/business-ontology.service';
import type { BusinessProjectionService } from '../src/ontologies/business/business-projection.service';
import { BusinessSeedService } from '../src/ontologies/business/business-seed.service';
import { OntologiesService } from '../src/ontologies/ontologies.service';
import type { PrismaService } from '../src/prisma/prisma.service';
import { writeDomains } from '../src/semantic-models/domains/domain-document';
import { fakeGraphFence } from './helpers/graph-fence';
import { openAccess } from './helpers/open-access';

const database = process.env.CHANGE_HISTORY_IT_DATABASE;
const describeIfDb = database ? describe : describe.skip;

describeIfDb('Change history of a business layer (PostgreSQL integration, #1165)', () => {
  jest.setTimeout(120_000);
  let db: PrismaClient;
  let userId: string;
  let connectionId: string;
  let reader: BusinessOntologyReadService;
  let seeder: BusinessSeedService;
  let ontologies: OntologiesService;
  let api: BusinessOntologyController;
  const reply = { header: () => reply } as any;

  beforeAll(async () => {
    const user = encodeURIComponent(process.env.POSTGRES_USER || 'postgres');
    const password = encodeURIComponent(process.env.POSTGRES_PASSWORD || 'postgres');
    db = new PrismaClient({
      datasourceUrl: `postgresql://${user}:${password}@${process.env.POSTGRES_HOST || '127.0.0.1'}:${process.env.POSTGRES_PORT || '5432'}/${database}`,
    });
    const prisma = db as unknown as PrismaService;
    const embedding = { total: 0, stored: 0, failed: 0, noProvider: false, errorCode: null };
    const projection = { refresh: jest.fn(async () => ({ embedding })) } as unknown as BusinessProjectionService;
    const graph = {
      loadGraph: jest.fn(async () => ({ nodeCount: 1, relationshipCount: 1 })),
      embedGraph: jest.fn(async () => embedding),
      fence: fakeGraphFence(),
      deleteGraph: jest.fn(async () => undefined),
    };
    reader = new BusinessOntologyReadService(prisma);
    const service = new BusinessOntologyService(prisma, reader, projection);
    seeder = new BusinessSeedService(prisma, service, reader, projection);
    ontologies = new OntologiesService(prisma, graph as any, { invalidate: jest.fn() } as any, undefined, undefined, undefined, seeder, projection, undefined, new OntologyBuildService(prisma));
    Object.assign(ontologies, { access: openAccess(prisma) });
    api = new BusinessOntologyController(service, reader, seeder, {} as any);
    Object.assign(api, { access: openAccess(prisma) });
    userId = (await db.user.create({ data: { email: `ch1165-${randomUUID()}@example.test`, displayName: 'Lucía Herrera' } })).id;
    connectionId = (await db.dataConnection.create({ data: { name: `ch1165-${randomUUID()}`, dbType: 'postgresql', host: 'none', port: 1 } })).id;
  });

  afterAll(async () => {
    await db.ontology.deleteMany({ where: { semanticModel: { connectionId } } });
    await db.semanticModel.deleteMany({ where: { connectionId } });
    await db.dataConnection.delete({ where: { id: connectionId } });
    await db.auditEvent.deleteMany({ where: { actorUserId: userId } });
    await db.user.delete({ where: { id: userId } });
    await db.$disconnect();
  });

  const semanticModel = async (model: any = buildOsiModel()) =>
    (await db.semanticModel.create({ data: { name: `ch1165-${randomUUID()}`, connectionId, databaseName: 'db', status: 'ready', model } })).id;
  /** An ontology without a business layer. */
  const ontology = async (model?: any) =>
    (await db.ontology.create({ data: { name: 'Ventas', semanticModelId: await semanticModel(model), status: 'ready' } })).id;
  const versionsOf = (ontologyId: string) =>
    db.changeVersion.findMany({ where: { ontologyId }, orderBy: { version: 'asc' }, include: { items: true, snapshot: { select: { versionId: true } } } });

  /** Runs writes; after each, checks that it stored one version, with the layer as it is now. */
  function recorder(ontologyId: string) {
    const layers = new Map<number, unknown>();
    const written = async () => {
      const layer = await reader.loadLayer(ontologyId);
      layers.set(layer.model!.version, { ontology: layer.document, mappings: layer.mappings });
      return layer;
    };
    return {
      written,
      async step(action: string, write: () => Promise<unknown>, actorUserId: string | null = userId) {
        const count = await db.changeVersion.count({ where: { ontologyId } });
        await write();
        const layer = await written();
        const versions = await versionsOf(ontologyId);
        expect(versions).toHaveLength(count + 1);
        const last = versions.at(-1)!;
        expect(last).toMatchObject({ action, actorUserId, version: layer.model!.version, untrackedBefore: false, stateHash: stateHash(businessStateOf(layer)) });
        return last;
      },
      /** Every version is still the layer it was. */
      async rebuildsAll() {
        for (const [version, documents] of layers) {
          const { ontology, mappings } = businessDocumentsOf(await loadState(db, { ontologyId }, version));
          expect({ ontology, mappings }).toEqual(documents);
        }
        return layers.size;
      },
    };
  }
  const change = (v: { items: { kind: string; key: string; change: string; previousKey: string | null; fields: string[] }[] }) =>
    v.items.map((i) => `${i.change} ${i.kind} ${i.previousKey ? `${i.previousKey} > ` : ''}${i.key} [${i.fields}]`).sort();

  const concept = (name: string, extra: object = {}) => ({ name, type: 'EntityType', ...extra });
  const relationship = (from: string, name: string, to: string) => ({ name, roles: [{ concept: to }], verbalizes: [`{${from}} ${name} {${to}}`] });
  const small = () => ({
    version: '0.3.0.dev0',
    name: 'Ventas',
    description: 'What we sell',
    concepts: [concept('Client', { description: 'Who buys' }), concept('Order', { relationships: [relationship('Order', 'placed_by', 'Client')] }), concept('Store')],
  });
  const match = async (id: string) => `"${(await reader.loadLayer(id)).model!.version}"`;
  const matchConcept = async (id: string, name: string) => `"${(await reader.loadStoredConcept(id, name))!.version}"`;

  it('each write route stores one version, with its action, its person and what changed', async () => {
    const id = await ontology();
    const { step, rebuildsAll } = recorder(id);

    const first = await step('concept_added', () => api.createConcept(id, concept('Client', { description: 'Who buys' }), userId, reply));
    expect(first).toMatchObject({ version: 1, untrackedBefore: false });
    expect(first.snapshot).not.toBeNull();
    expect(change(first)).toEqual(['added concept Client []', 'added root root []']);

    const order = concept('Order', { relationships: [relationship('Order', 'placed_by', 'Client'), relationship('Order', 'shipped_to', 'Client')] });
    const added = await step('concept_added', () => api.createConcept(id, order, userId, reply));
    expect(added.snapshot).toBeNull();
    expect(change(added)).toEqual(['added concept Order []', 'added concept_relationship placed_by []', 'added concept_relationship shipped_to []']);
    const lineage = (key: string) => added.items.find((i) => i.key === key)!;
    expect(lineage('placed_by').parentLineageId).toBe(lineage('Order').lineageId);
    expect(lineage('Order').lineageId).toBe((await reader.loadStoredConcept(id, 'Order'))!.id);

    const mapped = await step('mapping_edited', () => api.putConceptMapping(id, 'Client', { object_mappings: [{ expression: 'customers.customer_id' }] }, userId, undefined));
    expect(change(mapped)).toEqual(['added mapping Client []']);

    const edited = await step('concept_edited', async () =>
      api.replaceConcept(id, 'Order', { ...order, description: 'A sale', relationships: [order.relationships[1], { ...order.relationships[0], description: 'By whom' }] }, userId, reply, await matchConcept(id, 'Order')),
    );
    expect(change(edited)).toEqual(['changed concept Order [description]', 'changed concept_relationship placed_by [description]']);
    // The relationships have new rows, and the same lineage
    expect(edited.items.find((i) => i.key === 'placed_by')!.lineageId).toBe(lineage('placed_by').lineageId);
    expect(edited.listOrder).toEqual({ [`relationships:${lineage('Order').lineageId}`]: [lineage('shipped_to').lineageId, lineage('placed_by').lineageId] });

    const renamed = await step('concept_edited', async () =>
      api.replaceConcept(id, 'Client', concept('Customer', { description: 'Who buys' }), userId, reply, await matchConcept(id, 'Client')),
    );
    expect(change(renamed)).toEqual([
      'changed concept Client > Customer [name]',
      'changed concept_relationship placed_by [other]',
      'changed concept_relationship shipped_to [other]',
      'changed mapping Client > Customer [content]',
    ]);
    expect(renamed.items.find((i) => i.kind === 'concept')!.lineageId).toBe(first.items.find((i) => i.kind === 'concept')!.lineageId);
    expect(renamed.items.find((i) => i.kind === 'mapping')!.lineageId).toBe(mapped.items[0].lineageId);
    expect(renamed.listOrder).toBeNull();

    expect(change(await step('domain_assigned', async () => api.assignDomain(id, { concepts: ['Order'], domain: 'Sales' } as any, userId, await match(id))))).toEqual(['changed concept Order [other]']);
    await step('domain_renamed', async () => api.renameDomain(id, { from: 'Sales', to: 'Commerce' } as any, userId, await match(id)));
    await step('domain_removed', async () => api.removeDomain(id, { domain: 'Commerce' } as any, userId, await match(id)));

    const deleted = await step('concept_deleted', () => api.deleteConcept(id, 'Order', userId, undefined));
    expect(change(deleted)).toEqual(['removed concept Order []', 'removed concept_relationship placed_by []', 'removed concept_relationship shipped_to []']);

    // Added again: the same elements go on, under the row id of the deleted one
    const back = await step('concept_added', () => api.createConcept(id, concept('Order', { relationships: [relationship('Order', 'placed_by', 'Customer')] }), userId, reply));
    expect(back.items.map((i) => i.lineageId).sort()).toEqual([lineage('Order').lineageId, lineage('placed_by').lineageId].sort());
    expect((await reader.loadStoredConcept(id, 'Order'))!.id).toBe(lineage('Order').lineageId);

    expect(await rebuildsAll()).toBe(10);
  });

  it('an import replaces, merges and marks the version before it; a dry run and a refused write store nothing', async () => {
    const id = await ontology();
    const { step, rebuildsAll } = recorder(id);
    await step('imported', () => api.import(id, { mode: 'replace', ontology: small() } as any, { id: userId } as any, undefined));

    const other = { ...small(), description: 'Something else', concepts: [concept('Supplier'), { ...small().concepts[0], description: 'Buys from us' }] };
    await api.import(id, { mode: 'replace', ontology: other, dryRun: true } as any, { id: userId } as any, undefined);
    await api.validate(id, { ontology: other } as any);
    await expect(api.import(id, { mode: 'replace', ontology: { ...other, concepts: [concept('A', { extends: ['Nowhere'] })] } } as any, { id: userId } as any, undefined)).rejects.toMatchObject({ status: 422 });
    await expect(api.assignDomain(id, { concepts: ['Order'], domain: 'Sales' } as any, userId, '"9"')).rejects.toMatchObject({ status: 409 });
    expect(await versionsOf(id)).toHaveLength(1);

    const replaced = await step('imported', () => api.import(id, { mode: 'replace', ontology: other } as any, { id: userId } as any, undefined));
    expect(change(replaced)).toEqual([
      'added concept Supplier []',
      'changed concept Client [description]',
      'changed root root [description]',
      'removed concept Order []',
      'removed concept Store []',
      'removed concept_relationship placed_by []',
    ]);
    const merged = await step('imported', () => api.import(id, { mode: 'merge', ontology: { ...small(), concepts: [small().concepts[1]] } } as any, { id: userId } as any, undefined));
    expect(change(merged)).toEqual(['added concept Order []', 'added concept_relationship placed_by []', 'changed root root [description]']);

    // Nothing differs: nothing is written (OSL.8)
    await api.import(id, { mode: 'merge', ontology: { ...small(), concepts: [small().concepts[1]] } } as any, { id: userId } as any, undefined);
    expect((await versionsOf(id)).map((v) => [v.beforeImport, v.snapshot !== null])).toEqual([[true, true], [true, true], [false, true]]);
    expect(await rebuildsAll()).toBe(3);
  });

  it('the creation of an ontology records version 1 by the person who started it, and every seed mode one version', async () => {
    const semanticModelId = await semanticModel();
    const { id } = (await ontologies.create({ name: 'Ventas', semanticModelId } as any, { id: userId, roles: [] })) as any;
    const [created, ...more] = await versionsOf(id);
    expect(more).toEqual([]);
    expect(created).toMatchObject({ version: 1, action: 'seeded', actorUserId: userId });
    expect(created.items.length).toBeGreaterThan(50);
    expect(created.items.every((i) => i.change === 'added')).toBe(true);
    const { step, written, rebuildsAll } = recorder(id);
    await written();
    // A rebuild changes no concept, so it is no version
    await ontologies.rebuild(id, userId);
    await expect(api.seedModel(id, {} as any, userId)).rejects.toMatchObject({ status: 409 });
    await api.seedModel(id, { mode: 'add_missing' } as any, userId);
    await api.seedModel(id, { mode: 'refresh_descriptions', dryRun: true } as any, userId);
    expect(await versionsOf(id)).toHaveLength(1);

    const model: any = structuredClone(buildOsiModel());
    const datasets: any[] = model.semantic_model[0].datasets;
    datasets.find((d) => d.name === 'stores').description = 'Where we sell';
    datasets.push({ ...structuredClone(datasets.find((d) => d.name === 'stores')), name: 'kiosks', source: 'db.public.kiosks' });
    const withDomains = writeDomains(
      model,
      [{ name: 'Retail', origin: 'user', status: 'reviewed' }],
      Object.fromEntries(datasets.map((d) => [d.name, { domain: 'Retail' }])),
    );
    await db.semanticModel.update({ where: { id: semanticModelId }, data: { model: withDomains as any } });

    const missing = await step('seeded', () => api.seedModel(id, { mode: 'add_missing' } as any, userId));
    expect(missing.items.filter((i) => i.kind === 'concept' && i.change === 'added').length).toBeGreaterThan(0);
    const refreshed = await step('seeded', () => api.seedModel(id, { mode: 'refresh_descriptions' } as any, userId));
    expect(change(refreshed).every((c) => /^changed concept \w+ \[description\]$/.test(c))).toBe(true);
    expect(refreshed.items.length).toBeGreaterThan(0);
    const mapped = (await reader.loadLayer(id)).concepts.find((c) => c.mapping && c.document.type === 'EntityType')!;
    await step('mapping_edited', () => api.putConceptMapping(id, mapped.name, {}, userId, undefined));
    const repaired = await step('seeded', () => api.seedModel(id, { mode: 'map_unmapped' } as any, userId));
    expect(change(repaired)).toEqual([`added mapping ${mapped.name} []`]);

    await step('domain_removed', async () => {
      const [{ name }] = (await reader.getDomains(id)).domains;
      await api.removeDomain(id, { domain: name } as any, userId, await match(id));
    });
    await step('domains_filled', () => api.seedModel(id, { mode: 'fill_domains' } as any, userId));
    expect(await rebuildsAll()).toBe(7);
  });

  it('the one-off backfills write no person', async () => {
    const id = await ontology();
    const { step, rebuildsAll } = recorder(id);
    // Of every ontology of the database: the others here have nothing to do
    await step('seeded', () => seeder.backfill(), null);
    const mapped = (await reader.loadLayer(id)).concepts.find((c) => c.mapping && c.document.type === 'EntityType')!;
    await step('mapping_edited', () => api.putConceptMapping(id, mapped.name, {}, userId, undefined));
    await step('seeded', () => seeder.backfillMappings(), null);
    expect(await rebuildsAll()).toBe(3);
  });

  /** A layer as it was before change history: written, and without versions. */
  async function older(writes = 3) {
    const id = await ontology();
    await api.import(id, { mode: 'replace', ontology: small() } as any, { id: userId } as any, undefined);
    for (let i = 1; i < writes; i++) await api.assignDomain(id, { concepts: ['Order'], domain: `D${i}` } as any, userId, await match(id));
    await db.changeVersion.deleteMany({ where: { ontologyId: id } });
    return id;
  }

  it('the first write of an older layer stores a baseline before it', async () => {
    const id = await older();
    const { written, rebuildsAll } = recorder(id);
    await written();
    await api.deleteConcept(id, 'Store', userId, undefined);
    await written();
    const [baseline, deleted, ...more] = await versionsOf(id);
    expect(more).toEqual([]);
    expect(baseline).toMatchObject({ version: 3, action: 'baseline', actorUserId: null, itemCount: 0 });
    expect(baseline.snapshot).not.toBeNull();
    expect(deleted).toMatchObject({ version: 4, action: 'concept_deleted', actorUserId: userId, untrackedBefore: false, snapshot: null });
    expect(change(deleted)).toEqual(['removed concept Store []']);
    expect(await rebuildsAll()).toBe(2);
  });

  describe('ensureBusinessHistory', () => {
    const ensure = (id: string) => db.$transaction((tx) => ensureBusinessHistory(tx, id));

    it('stores one baseline at the version of the layer, and nothing the second time', async () => {
      const id = await older();
      await Promise.all([ensure(id), ensure(id)]);
      await ensure(id);
      const versions = await versionsOf(id);
      expect(versions).toHaveLength(1);
      expect(versions[0]).toMatchObject({ version: 3, action: 'baseline', actorUserId: null, itemCount: 0, items: [] });
      const state = await loadState(db, { ontologyId: id }, 3);
      expect(stateHash(state)).toBe(stateHash(businessStateOf(await reader.loadLayer(id))));
      // The next write follows it without another
      await api.deleteConcept(id, 'Store', userId, undefined);
      expect((await versionsOf(id)).map((v) => [v.version, v.action, v.untrackedBefore])).toEqual([[3, 'baseline', false], [4, 'concept_deleted', false]]);
    });

    it('does nothing for an ontology without a layer, a missing one and one that is being deleted', async () => {
      const without = await ontology();
      const deleting = await older(1);
      await db.ontology.update({ where: { id: deleting }, data: { status: 'deleting' } });
      for (const id of [without, deleting, randomUUID()]) {
        await ensure(id);
        expect(await versionsOf(id)).toEqual([]);
      }
    });

    it('waits for a write that is going on, and then finds its history', async () => {
      const id = await older();
      let ensured: Promise<void> | undefined;
      let done = false;
      await db.$transaction(async (tx) => {
        await tx.ontologyBusinessModel.update({ where: { ontologyId: id }, data: { projectionStale: false } });
        ensured = ensure(id).then(() => void (done = true));
        await new Promise((resolve) => setTimeout(resolve, 300));
        expect(done).toBe(false);
      });
      await ensured;
      expect(await versionsOf(id)).toHaveLength(1);
    });
  });

  it('writes at the same time store one version each, without a hole', async () => {
    const id = await older(1);
    const results = await Promise.allSettled(['Red', 'Blue', 'Green'].map((name) => api.createConcept(id, concept(name), userId, reply)));
    const saved = results.filter((r) => r.status === 'fulfilled').length;
    expect(saved).toBeGreaterThan(0);
    const versions = await versionsOf(id);
    expect(versions.map((v) => v.version)).toEqual(Array.from({ length: saved + 1 }, (_, i) => i + 1));
    expect(versions.filter((v) => v.action === 'baseline')).toHaveLength(1);
    expect(versions.some((v) => v.untrackedBefore)).toBe(false);
    await loadState(db, { ontologyId: id }, saved + 1);
  });

  it('a layer whose record was removed by hand goes on after its history', async () => {
    const id = await ontology();
    await api.import(id, { mode: 'replace', ontology: small() } as any, { id: userId } as any, undefined);
    await db.ontologyConcept.deleteMany({ where: { ontologyId: id } });
    await db.ontologyBusinessModel.deleteMany({ where: { ontologyId: id } });
    await api.import(id, { mode: 'replace', ontology: small() } as any, { id: userId } as any, undefined);
    expect((await versionsOf(id)).map((v) => [v.version, v.untrackedBefore, v.snapshot !== null])).toEqual([[1, false, true], [2, true, true]]);
    await loadState(db, { ontologyId: id }, 2);
  });

  describe('a concept from a form (#1230)', () => {
    const documents = async (id: string) => {
      const { document, mappings } = await reader.loadLayer(id);
      return { ontology: document, mappings };
    };
    const body = {
      displayName: 'Service contract',
      synonyms: [],
      attributes: [{ displayName: 'Number', valueKind: 'text', identifier: true }],
      relationships: [{ verb: 'is signed by', concept: 'Partner', createIfMissing: true }],
    };

    it('stores one version with every element it touched, and going back gives the layer as it was', async () => {
      const id = await ontology();
      const { step, rebuildsAll } = recorder(id);
      await step('imported', async () => api.import(id, { mode: 'replace', ontology: small() } as any, { id: userId } as any, undefined));
      const before = await documents(id);
      const added = await step('concept_added', async () => api.composeConcept(id, body as any, userId, reply, await match(id)));
      expect(change(added)).toEqual([
        'added concept Partner []',
        'added concept ServiceContract []',
        'added concept ServiceContractNumber []',
        'added concept_relationship is_signed_by_partner []',
        'added concept_relationship number []',
      ]);
      expect(added.items.every((i) => i.before === null && i.after !== null)).toBe(true);

      const shown = await reader.getComposedConcept(id, 'ServiceContract');
      const edit = { ...body, displayName: 'Contract', attributes: [{ ...shown.attributes[0], valueKind: 'integer' }], relationships: [] };
      const edited = await step('concept_edited', async () => api.recomposeConcept(id, 'ServiceContract', edit as any, userId, reply, await match(id)));
      expect(change(edited).map((c) => c.replace(/ \[.*/, ''))).toEqual(expect.arrayContaining(['changed concept ServiceContractNumber', 'removed concept_relationship is_signed_by_partner']));
      expect(edited.items.some((i) => i.key === 'Contract' && i.previousKey === 'ServiceContract')).toBe(true);
      // Every version still rebuilds, and each element comes back on its own
      expect(await rebuildsAll()).toBe(3);
      const lineage = edited.items.find((i) => i.key === 'ServiceContractNumber')!.lineageId;
      await step('restored', async () => api.restoreElement(id, added.version, lineage, {} as any, userId, await match(id)));
      expect((await reader.getComposedConcept(id, 'Contract')).attributes[0].valueKind).toBe('text');
      await step('restored', async () => api.restoreLayer(id, 1, {} as any, { id: userId, roles: [] } as any, await match(id)));
      expect(await documents(id)).toEqual(before);
    });

    it('a refused one and one that changes nothing store nothing', async () => {
      const id = await ontology();
      await api.composeConcept(id, body as any, userId, reply, '"0"');
      const before = await documents(id);
      const shown = await reader.getComposedConcept(id, 'ServiceContract');
      const form = { ...body, attributes: shown.attributes, relationships: shown.relationships };
      await api.recomposeConcept(id, 'ServiceContract', form as any, userId, reply, '"1"');
      await expect(api.recomposeConcept(id, 'ServiceContract', { ...form, displayName: 'Partner' } as any, userId, reply, '"1"')).rejects.toMatchObject({ status: 422 });
      await expect(api.composeConcept(id, body as any, userId, reply, '"0"')).rejects.toMatchObject({ status: 409 });
      expect(await versionsOf(id)).toHaveLength(1);
      expect(await documents(id)).toEqual(before);
    });

    it('reads every concept of the seeded sample as the whole layer gives it', async () => {
      const id = await ontology();
      await seeder.seedOntology(id, 'initial', userId);
      const { document, mappings, model } = await reader.loadLayer(id);
      for (const concept of document.concepts.filter((c) => c.type === 'EntityType')) {
        expect(await reader.getComposedConcept(id, concept.name)).toEqual({ ...composedConcept(concept, layerContext(document, mappings, concept)), layerVersion: model!.version });
      }
    });
  });

  it('audit rows and versions name what changed, never its text', async () => {
    const id = await ontology();
    await api.createConcept(id, concept('Client', { description: 'secret-description' }), userId, reply);
    const [version] = await versionsOf(id);
    expect(JSON.stringify(version.summary)).not.toContain('secret-description');
    const audits = await db.auditEvent.findMany({ where: { targetId: id } });
    expect(audits.length).toBeGreaterThan(0);
    expect(JSON.stringify(audits)).not.toContain('secret-description');
  });
});
