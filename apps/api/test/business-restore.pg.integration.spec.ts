/**
 * CH.8 (#1169): restores of a business layer on a real PostgreSQL and Neo4j:
 * the rows, the history and the graph after a restore are those of the version
 * it went back to. Refusals and limits: `business-restore.integration.spec.ts`.
 *
 * Runs only when CHANGE_HISTORY_IT_DATABASE names a throwaway database with
 * all migrations applied. Neo4j: NEO4J_HOST, NEO4J_PORT, NEO4J_USER,
 * NEO4J_PASSWORD; only the nodes of its own ontologies are deleted.
 */
import { randomUUID } from 'crypto';
import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { PrismaClient } from '@prisma/client';
import { buildOsiModel } from '../src/benchmarks/packs/knecta-fixture/osi-model';
import { businessDocumentsOf, businessStateOf, mappingLineage, relationshipLineage } from '../src/change-history/business-history';
import { loadState } from '../src/change-history/change-store';
import { stateHash } from '../src/change-history/rebuild';
import type { EmbeddingService } from '../src/embedding/embedding.service';
import { NeoGraphService } from '../src/neo-graph/neo-graph.service';
import type { NeoVectorService } from '../src/neo-graph/neo-vector.service';
import { BusinessOntologyReadService } from '../src/ontologies/business/business-ontology-read.service';
import { BusinessOntologyController } from '../src/ontologies/business/business-ontology.controller';
import { BusinessOntologyService } from '../src/ontologies/business/business-ontology.service';
import { BusinessProjectionService } from '../src/ontologies/business/business-projection.service';
import { BusinessSeedService } from '../src/ontologies/business/business-seed.service';
import type { PrismaService } from '../src/prisma/prisma.service';
import { openAccess } from './helpers/open-access';

const database = process.env.CHANGE_HISTORY_IT_DATABASE;
const describeIfDb = database ? describe : describe.skip;

describeIfDb('Restore of a business layer (PostgreSQL and Neo4j integration, #1169)', () => {
  jest.setTimeout(120_000);
  let db: PrismaClient;
  let neo: NeoGraphService;
  let reader: BusinessOntologyReadService;
  let projection: BusinessProjectionService;
  let seeder: BusinessSeedService;
  let api: BusinessOntologyController;
  let userId: string;
  let connectionId: string;
  const ontologyIds: string[] = [];
  const reply = { header: () => reply } as any;

  beforeAll(async () => {
    Logger.overrideLogger(['error', 'warn']);
    const user = encodeURIComponent(process.env.POSTGRES_USER || 'postgres');
    const password = encodeURIComponent(process.env.POSTGRES_PASSWORD || 'postgres');
    db = new PrismaClient({
      datasourceUrl: `postgresql://${user}:${password}@${process.env.POSTGRES_HOST || '127.0.0.1'}:${process.env.POSTGRES_PORT || '5432'}/${database}`,
    });
    const env: Record<string, unknown> = {
      'neo4j.host': process.env.NEO4J_HOST || '127.0.0.1',
      'neo4j.port': parseInt(process.env.NEO4J_PORT || '7687', 10),
      'neo4j.user': process.env.NEO4J_USER || 'neo4j',
      'neo4j.password': process.env.NEO4J_PASSWORD || 'neo4j',
    };
    neo = new NeoGraphService({ get: (key: string) => env[key] } as unknown as ConfigService);
    await neo.onModuleInit();
    const prisma = db as unknown as PrismaService;
    const noEmbeddings = {
      getProvider: () => {
        throw new Error('no embedding provider in this test');
      },
    } as unknown as EmbeddingService;
    reader = new BusinessOntologyReadService(prisma);
    projection = new BusinessProjectionService(prisma, neo, {} as NeoVectorService, noEmbeddings);
    const service = new BusinessOntologyService(prisma, reader, projection);
    seeder = new BusinessSeedService(prisma, service, reader, projection);
    api = new BusinessOntologyController(service, reader, seeder, {} as any);
    Object.assign(api, { access: openAccess(prisma) });
    connectionId = (await db.dataConnection.create({ data: { name: `ch1169-${randomUUID()}`, dbType: 'postgresql', host: 'none', port: 1 } })).id;
  });

  // A person of their own per test: the limits count per person
  beforeEach(async () => {
    userId = (await db.user.create({ data: { email: `ch1169-${randomUUID()}@example.test`, displayName: 'Rosario Quesada' } })).id;
  });

  afterAll(async () => {
    for (const id of ontologyIds) await projection.removeAll(id);
    await db.ontology.deleteMany({ where: { id: { in: ontologyIds } } });
    await db.semanticModel.deleteMany({ where: { connectionId } });
    await db.dataConnection.delete({ where: { id: connectionId } });
    const people = { startsWith: 'ch1169-' };
    await db.auditEvent.deleteMany({ where: { actorUser: { email: people } } });
    await db.user.deleteMany({ where: { email: people } });
    await neo.onModuleDestroy();
    await db.$disconnect();
  });

  async function ontology(): Promise<string> {
    const { id: semanticModelId } = await db.semanticModel.create({
      data: { name: `ch1169-${randomUUID()}`, connectionId, databaseName: 'db', status: 'ready', model: buildOsiModel() as any },
    });
    const { id } = await db.ontology.create({ data: { name: 'Ventas', semanticModelId, status: 'ready' } });
    ontologyIds.push(id);
    return id;
  }
  const concept = (name: string, extra: object = {}) => ({ name, type: 'EntityType', ...extra });
  const relationship = (from: string, name: string, to: string) => ({ name, roles: [{ concept: to }], verbalizes: [`{${from}} ${name} {${to}}`] });
  const layer = (id: string) => reader.loadLayer(id);
  const match = async (id: string) => `"${(await layer(id)).model!.version}"`;
  const add = (id: string, body: object) => api.createConcept(id, body as any, userId, reply);
  const put = async (id: string, name: string, body: object) =>
    api.replaceConcept(id, name, body as any, userId, reply, `"${(await reader.loadStoredConcept(id, name))!.version}"`);
  const map = (id: string, name: string) => api.putConceptMapping(id, name, { object_mappings: [{ expression: 'customers.customer_id' }] } as any, userId, undefined);
  const restoreElement = async (id: string, version: number, lineage: string, body: object = {}): Promise<any> =>
    api.restoreElement(id, version, lineage, body as any, userId, await match(id));
  const restoreAll = async (id: string, version: number, body: object = {}): Promise<any> => api.restoreLayer(id, version, body as any, { id: userId, roles: [] } as any, await match(id));
  const documents = async (id: string) => {
    const { document, mappings } = await layer(id);
    return { ontology: document, mappings };
  };
  const lineageOf = async (id: string, name: string) => (await reader.loadStoredConcept(id, name))!.id;

  /** The business nodes and what joins them, without what a refresh stamps. */
  async function graph(id: string) {
    const { records } = await neo.readTransaction((tx) =>
      tx.run(
        `MATCH (n) WHERE n.ontologyId = $id AND (n:Concept OR n:ConceptRelationship)
         OPTIONAL MATCH (n)-[r]->(m)
         RETURN labels(n) AS labels, properties(n) AS node, collect([type(r), coalesce(m.name, '')]) AS links`,
        { id },
      ),
    );
    return records.map((r) => JSON.stringify([r.get('labels'), Object.entries(r.get('node') as object).filter(([k]) => !/At$|version$/i.test(k)).sort(), (r.get('links') as string[][]).map(String).sort()])).sort();
  }

  /** The last version is the layer, and the graph is what projecting the whole layer again gives. */
  async function holds(id: string, version: number, restoredFrom: number) {
    const last = (await db.changeVersion.findFirst({ where: { ontologyId: id }, orderBy: { version: 'desc' } }))!;
    expect(last).toMatchObject({ version, action: 'restored', restoredFromVersion: restoredFrom, actorUserId: userId, untrackedBefore: false });
    const now = await layer(id);
    expect(now.model!.version).toBe(version);
    expect(last.stateHash).toBe(stateHash(businessStateOf(now)));
    expect(await db.changeVersion.findFirst({ where: { ontologyId: id, version: version - 1 } })).toMatchObject({ beforeRestore: true });
    const { ontology: recorded, mappings } = businessDocumentsOf(await loadState(db, { ontologyId: id }, version));
    expect({ ontology: recorded, mappings }).toEqual(await documents(id));

    await projection.whenIdle(id);
    const after = await graph(id);
    expect(after.length).toBeGreaterThan(0);
    await projection.removeAll(id);
    await projection.refresh(id);
    expect(after).toEqual(await graph(id));
  }

  /** v1 Client, v2 mapping, v3 Order naming it, v4 Visit naming it. */
  async function clients() {
    const id = await ontology();
    await add(id, concept('Client', { description: 'Who buys', relationships: [{ name: 'code', roles: [{ concept: 'String' }], verbalizes: ['{Client} has {String}'] }] }));
    await map(id, 'Client');
    await add(id, concept('Order', { relationships: [relationship('Order', 'placed_by', 'Client')] }));
    await add(id, concept('Visit', { relationships: [relationship('Visit', 'made_by', 'Client')] }));
    return id;
  }

  it('a deleted concept comes back as it was, under its lineage, with its mapping and what named it', async () => {
    const id = await clients();
    const [client, before, graphBefore] = [await lineageOf(id, 'Client'), await documents(id), await graph(id)];
    await put(id, 'Order', concept('Order'));
    await put(id, 'Visit', concept('Visit'));
    await api.deleteConcept(id, 'Client', userId);
    expect(await graph(id)).not.toEqual(graphBefore);

    const rows = await db.changeVersion.count({ where: { ontologyId: id } });
    const dry = await api.restoreElement(id, 4, client, { dryRun: true } as any, userId, undefined);
    expect(await db.changeVersion.count({ where: { ontologyId: id } })).toBe(rows);
    expect((await layer(id)).model!.version).toBe(7);

    const done = await restoreElement(id, 4, client);
    expect(done).toMatchObject({ version: 8, element: { lineageId: client, kind: 'concept', key: 'Client' }, impact: (dry as any).impact });
    expect(done.impact.dependents.map((d: any) => d.key).sort()).toEqual(['Order.placed_by', 'Visit.made_by']);
    expect(await lineageOf(id, 'Client')).toBe(client);

    const now = await documents(id);
    const byName = (d: typeof now) => [...d.ontology.concepts].sort((a, b) => a.name.localeCompare(b.name));
    expect(byName(now)).toEqual(byName(before));
    expect(now.mappings).toEqual(before.mappings);
    const items = await db.changeItem.findMany({ where: { version: { ontologyId: id, version: 8 } } });
    expect(items.map((i) => [i.change, i.lineageId]).sort()).toEqual(
      [client, mappingLineage(client), relationshipLineage(client, 'code'), relationshipLineage(await lineageOf(id, 'Order'), 'placed_by'), relationshipLineage(await lineageOf(id, 'Visit'), 'made_by')]
        .map((lineage) => ['added', lineage])
        .sort(),
    );
    await holds(id, 8, 4);
  });

  /** CH.19 (#1214) */
  it('a deleted concept gets back what its deletion cost, linked to data as before, and nothing that an import had replaced', async () => {
    const id = await clients();
    const client = await lineageOf(id, 'Client');
    const subject = { expression: 'orders.order_id' };
    const link = (name: string, to: string) => ({ relationship: name, object_mapping: { concept: to, expression: 'orders.customer_id' } });
    const linked = (...children: object[]) => ({ object_mappings: [subject], link_mappings: [{ object_mapping: subject, children }] });
    const code = { name: 'number', roles: [{ concept: 'String' }], verbalizes: ['{Order} has {String}'] };
    const mapOrder = (mapping: object) => api.putConceptMapping(id, 'Order', mapping as any, userId, undefined);
    // v5: an import puts placed_by in the place of orders_to_customers
    await put(id, 'Order', concept('Order', { relationships: [relationship('Order', 'orders_to_customers', 'Client')] }));
    const { ontology, mappings } = await documents(id);
    const order = concept('Order', { relationships: [relationship('Order', 'placed_by', 'Client'), code] });
    await api.import(
      id,
      {
        mode: 'replace',
        ontology: { ...ontology, concepts: ontology.concepts.map((c) => (c.name === 'Order' ? order : c)) },
        mapping: { version: '0.3.0.dev0', name: 'm', ontology_ref: { name: 'o' }, semantic_model_ref: { name: 's' }, concept_mappings: [...mappings, { concept: 'Order', ...linked(link('placed_by', 'Client'), link('number', 'String')) }] },
      } as any,
      userId,
      await match(id),
    );
    const before = await documents(id);
    expect(before.ontology.concepts.map((c) => c.relationships?.map((r) => r.name))).toEqual([['code'], ['placed_by', 'number'], ['made_by']]);

    // v7 to v10: the link, the relationships and the concept go
    await mapOrder(linked(link('number', 'String')));
    await put(id, 'Order', concept('Order', { relationships: [code] }));
    await put(id, 'Visit', concept('Visit'));
    await api.deleteConcept(id, 'Client', userId);

    const dry: any = await api.restoreElement(id, 6, client, { dryRun: true } as any, userId, undefined);
    const done = await restoreElement(id, 6, client);
    expect(done).toMatchObject({ version: 11, impact: dry.impact });
    expect(dry.impact).toMatchObject({
      dependents: expect.arrayContaining(['Order.placed_by', 'Visit.made_by'].map((key) => ({ kind: 'concept_relationship', key, effect: 'restored' }))),
      warnings: [],
    });
    expect(dry.impact.dependents).toHaveLength(2);
    // The place of a relationship and of the concept is not brought back
    const sorted = ({ ontology: { concepts, ...root }, mappings: all }: typeof before) => ({
      root,
      concepts: concepts.map((c) => ({ ...c, relationships: [...(c.relationships ?? [])].sort((a, b) => a.name.localeCompare(b.name)) })).sort((a, b) => a.name.localeCompare(b.name)),
      mappings: [...all].sort((a, b) => a.concept.localeCompare(b.concept)),
    });
    expect(sorted(await documents(id))).toEqual(sorted(before));
    const items = await db.changeItem.findMany({ where: { version: { ontologyId: id, version: 11 } } });
    expect(items.find((i) => i.lineageId === mappingLineage(items.find((x) => x.key === 'placed_by')!.parentLineageId!))).toMatchObject({ kind: 'mapping', key: 'Order', change: 'changed' });
    expect(items).toHaveLength(dry.changesTotal);
    await holds(id, 11, 6);
    await expect(restoreElement(id, 6, client)).rejects.toMatchObject({ status: 409 });
  });

  it('a renamed concept gets its name, texts and mapping back; what names it follows', async () => {
    const id = await clients();
    const client = await lineageOf(id, 'Client');
    const before = await documents(id);
    await put(id, 'Client', concept('Customer', { description: 'Changed' }));
    await restoreElement(id, 4, client);
    expect(await documents(id)).toEqual(before);
    expect(await lineageOf(id, 'Client')).toBe(client);
    await holds(id, 6, 4);
  });

  it('one relationship, one mapping and the root record, each alone', async () => {
    const id = await clients();
    const [client, order] = [await lineageOf(id, 'Client'), await lineageOf(id, 'Order')];
    const before = await documents(id);
    await put(id, 'Order', concept('Order', { description: 'Kept' }));
    await api.putConceptMapping(id, 'Client', {} as any, userId, undefined);

    await restoreElement(id, 4, relationshipLineage(order, 'placed_by'));
    expect((await reader.loadStoredConcept(id, 'Order'))!.document).toEqual(concept('Order', { description: 'Kept', relationships: [relationship('Order', 'placed_by', 'Client')] }));
    await holds(id, 7, 4);

    await restoreElement(id, 4, mappingLineage(client));
    expect((await documents(id)).mappings).toEqual(before.mappings);
    await holds(id, 8, 4);

    const { document } = await layer(id);
    await api.import(id, { mode: 'merge', ontology: { ...document, description: 'Another text', concepts: [] } } as any, userId, undefined);
    expect((await layer(id)).document.description).toBe('Another text');
    await restoreElement(id, 4, (await layer(id)).model!.id);
    expect((await layer(id)).document.description).toBe(before.ontology.description);
    await holds(id, 10, 4);
  });

  it('the whole layer goes back, names that were swapped included, and forward again', async () => {
    const id = await clients();
    const [client, order] = [await lineageOf(id, 'Client'), await lineageOf(id, 'Order')];
    const [before, graphBefore, hash] = [await documents(id), await graph(id), stateHash(businessStateOf(await layer(id)))];
    await put(id, 'Client', concept('Swap'));
    await put(id, 'Order', concept('Client', { description: 'Was the order' }));
    await put(id, 'Swap', concept('Order'));
    await api.deleteConcept(id, 'Visit', userId);
    await add(id, concept('Store'));
    const later = await documents(id);

    const dry = (await api.restoreLayer(id, 4, { dryRun: true } as any, { id: userId, roles: [] } as any, undefined)) as any;
    expect(dry).toMatchObject({ canRestore: true, nextVersion: 10, undoneTotal: 5 });
    const done = await restoreAll(id, 4, { reason: 'Back to the start' });
    expect(done).toEqual({ version: 10, counts: dry.counts, impact: dry.impact });
    expect(await documents(id)).toEqual(before);
    expect([await lineageOf(id, 'Client'), await lineageOf(id, 'Order')]).toEqual([client, order]);
    expect(stateHash(businessStateOf(await layer(id)))).toBe(hash);
    expect(await graph(id)).toEqual(graphBefore);
    await holds(id, 10, 4);

    await restoreAll(id, 9);
    expect(await documents(id)).toEqual(later);
    await holds(id, 11, 9);
  });

  it('a seeded concept keeps its origin and review status, and refresh_descriptions never takes a restored text', async () => {
    const id = await ontology();
    await seeder.seedAtCreation(id, userId);
    const names = (await layer(id)).concepts.filter((c) => c.origin === 'seeded' && c.document.description).map((c) => c.name);
    const [edited, deleted] = [names[0], names.find((n, i) => i > 0)!];
    const document = async (name: string) => (await reader.loadStoredConcept(id, name))!.document;
    const [seededText, ofDeleted, lineage] = [(await document(edited)).description, await document(deleted), await lineageOf(id, deleted)];

    // A person's text, the seed's again, then the person's text restored
    await put(id, edited, { ...(await document(edited)), description: 'Written by Rosario' });
    const written = (await layer(id)).model!.version;
    await put(id, edited, { ...(await document(edited)), description: seededText });
    await restoreElement(id, written, await lineageOf(id, edited));

    const model = (await db.ontology.findUniqueOrThrow({ where: { id }, include: { semanticModel: true } })).semanticModel!;
    const newTexts = async (what: string) => {
      const changed = JSON.parse(JSON.stringify(model.model));
      for (const dataset of changed.semantic_model[0].datasets) {
        dataset.description = `${what} text of ${dataset.name}`;
        for (const field of dataset.fields) field.description = `${what} text of ${field.name}`;
      }
      await db.semanticModel.update({ where: { id: model.id }, data: { model: changed } });
      return seeder.refreshDescriptions(id, userId, { includeUnrecorded: true });
    };
    // The drafts nobody touched follow the model; the restored text stays
    expect((await newTexts('New')).refreshed).toBeGreaterThan(0);
    expect((await document(edited)).description).toBe('Written by Rosario');
    expect((await document(deleted)).description).not.toBe(ofDeleted.description);

    // Gone with an import, then added again: the rows are new, and nothing says what the seed wrote
    const last = await document(deleted);
    await add(id, concept('Extra'));
    const all = (await layer(id)).model!.version;
    const { document: whole, mappings } = await layer(id);
    const without = { ...whole, concepts: [concept('Extra')] };
    expect(mappings.length).toBeGreaterThan(0);
    await api.import(id, { mode: 'replace', ontology: without } as any, userId, undefined);
    await restoreAll(id, all);

    const row = await db.ontologyConcept.findFirstOrThrow({ where: { ontologyId: id, name: deleted } });
    expect(row).toMatchObject({ id: lineage, origin: 'seeded', reviewStatus: 'draft', seedDescriptionHash: null, version: 2 });
    expect((await document(deleted)).description).toBe(last.description);

    const texts = async () => (await layer(id)).concepts.map((c) => [c.name, c.document.description]);
    const restored = await texts();
    expect((await newTexts('Newer')).refreshed).toBe(0);
    expect(await texts()).toEqual(restored);
  });
});
