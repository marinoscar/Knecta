/**
 * #1139 against a real PostgreSQL: the two SQL paths of the description
 * refresh. The bulk insert of the seed stores `seed_description_hash`; the
 * update of `refresh_descriptions` changes the description of an unedited
 * seeded draft and nothing else.
 *
 * Opt-in: runs only when BUSINESS_IT_DATABASE names a database with all
 * migrations applied, on the server given by POSTGRES_HOST / POSTGRES_PORT /
 * POSTGRES_USER / POSTGRES_PASSWORD. It creates its own connection, semantic
 * model and ontologies and deletes them (cascade) at the end. Neo4j is not
 * needed: the graph and the projection are stubs. CI: job "Semantic Model and
 * Ontology Integration".
 *   BUSINESS_IT_DATABASE=appdb POSTGRES_HOST=127.0.0.1 POSTGRES_PORT=5432 POSTGRES_PASSWORD=<password> \
 *     npx jest --config ./test/jest.config.js business-seed-descriptions.pg
 */
import { ConflictException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { PrismaClient } from '@prisma/client';
import { buildOsiModel } from '../src/benchmarks/packs/knecta-fixture/osi-model';
import { OntologyBuildService } from '../src/ontologies/build/ontology-build.service';
import { BusinessOntologyReadService } from '../src/ontologies/business/business-ontology-read.service';
import { BusinessOntologyService } from '../src/ontologies/business/business-ontology.service';
import type { BusinessProjectionService } from '../src/ontologies/business/business-projection.service';
import { seedDescriptionHash } from '../src/ontologies/business/business-seed';
import { BusinessSeedService } from '../src/ontologies/business/business-seed.service';
import { OntologiesService } from '../src/ontologies/ontologies.service';
import type { PrismaService } from '../src/prisma/prisma.service';
import { fakeGraphFence } from './helpers/graph-fence';
import { openAccess } from './helpers/open-access';

const database = process.env.BUSINESS_IT_DATABASE;
const describeIfDb = database ? describe : describe.skip;

describeIfDb('Description refresh of seeded concepts on PostgreSQL (integration)', () => {
  let prisma: PrismaClient;
  let writer: BusinessOntologyService;
  let reader: BusinessOntologyReadService;
  let seeder: BusinessSeedService;
  let ontologies: OntologiesService;
  const connectionId = randomUUID();
  const semanticModelId = randomUUID();
  const userId = randomUUID();

  const neo = {
    loadGraph: jest.fn(async () => ({ nodeCount: 1, relationshipCount: 1 })),
    embedGraph: jest.fn(async () => ({ total: 1, stored: 1, failed: 0, noProvider: false, errorCode: null })),
    fence: fakeGraphFence(),
    deleteGraph: jest.fn(async () => undefined),
  };
  const projection = {
    refresh: jest.fn(async () => ({ embedding: { total: 0, stored: 0, failed: 0, noProvider: false, errorCode: null } })),
  };

  /** The fixture model with the given descriptions: `dataset` or `dataset.field`. */
  const modelWith = (changes: Record<string, string> = {}, without?: string) => {
    const model = JSON.parse(JSON.stringify(buildOsiModel()));
    const def = model.semantic_model[0];
    for (const [path, description] of Object.entries(changes)) {
      const [dataset, field] = path.split('.');
      const d = def.datasets.find((x: any) => x.name === dataset);
      (field ? d.fields.find((f: any) => f.name === field) : d).description = description;
    }
    if (without) {
      def.datasets = def.datasets.filter((d: any) => d.name !== without);
      def.relationships = def.relationships.filter((r: any) => r.from !== without && r.to !== without);
    }
    return model;
  };
  const storeModel = (model: unknown) => prisma.semanticModel.update({ where: { id: semanticModelId }, data: { model: model as any } });

  beforeAll(async () => {
    const user = encodeURIComponent(process.env.POSTGRES_USER || 'postgres');
    const password = encodeURIComponent(process.env.POSTGRES_PASSWORD || '');
    const url = `postgresql://${user}:${password}@${process.env.POSTGRES_HOST || '127.0.0.1'}:${process.env.POSTGRES_PORT || '5432'}/${database}`;
    prisma = new PrismaClient({ datasourceUrl: url });
    const db = prisma as unknown as PrismaService;
    const graph = projection as unknown as BusinessProjectionService;
    reader = new BusinessOntologyReadService(db);
    writer = new BusinessOntologyService(db, reader, graph);
    seeder = new BusinessSeedService(db, writer, reader, graph);
    ontologies = new OntologiesService(db, neo as any, { invalidate: jest.fn() } as any, undefined, undefined, undefined, seeder, graph, undefined, new OntologyBuildService(db));
    Object.assign(ontologies, { access: openAccess(db) });
    await prisma.user.create({ data: { id: userId, email: `descriptions-it-${userId}@example.test` } as any });
    await prisma.dataConnection.create({ data: { id: connectionId, name: 'descriptions-it', dbType: 'postgresql', host: 'localhost', port: 5432 } as any });
    await prisma.semanticModel.create({
      data: { id: semanticModelId, name: 'knecta_benchmark_retail', connectionId, databaseName: 'db', sources: { create: { key: 'main', connectionId, databaseName: 'db', position: 0 } }, status: 'ready', model: buildOsiModel() as any },
    });
  });

  beforeEach(() => storeModel(buildOsiModel()));

  afterAll(async () => {
    // The connection FKs are ON DELETE RESTRICT: ontologies and models go first
    await prisma.ontology.deleteMany({ where: { semanticModelId } }).catch(() => undefined);
    await prisma.semanticModel.deleteMany({ where: { id: semanticModelId } }).catch(() => undefined);
    await prisma.dataConnection.deleteMany({ where: { id: connectionId } }).catch(() => undefined);
    await prisma.auditEvent.deleteMany({ where: { actorUserId: userId } }).catch(() => undefined);
    await prisma.user.deleteMany({ where: { id: userId } }).catch(() => undefined);
    await prisma.$disconnect();
  });

  const create = (name: string) => ontologies.create({ name, description: 'Retail benchmark', semanticModelId } as any, { id: userId, roles: [] }) as Promise<any>;
  const concepts = (ontologyId: string) => prisma.ontologyConcept.findMany({ where: { ontologyId }, orderBy: { name: 'asc' } });
  const conceptRow = async (ontologyId: string, name: string) =>
    (await prisma.ontologyConcept.findFirstOrThrow({ where: { ontologyId, name } }));
  const children = async (ontologyId: string) => ({
    relationships: await prisma.ontologyConceptRelationship.findMany({ where: { concept: { ontologyId } }, orderBy: { id: 'asc' } }),
    mappings: await prisma.ontologyConceptMapping.findMany({ where: { concept: { ontologyId } }, orderBy: { id: 'asc' } }),
  });
  const layerVersion = async (ontologyId: string) => (await prisma.ontologyBusinessModel.findUniqueOrThrow({ where: { ontologyId } })).version;
  const personEdits = async (ontologyId: string, name: string, description: string) => {
    const current = await reader.getConcept(ontologyId, name);
    await writer.replaceConcept(ontologyId, name, { ...current.document, description }, current.version, userId);
  };
  const expectRecorded = async (ontologyId: string) => {
    const rows = await concepts(ontologyId);
    expect(rows.length).toBeGreaterThan(13);
    expect(rows.filter((c) => c.seedDescriptionHash !== seedDescriptionHash(c.description))).toEqual([]);
  };

  it('the seed stores the hash of each description, on add_missing too; a concept a person creates has none', async () => {
    const o = await create('Hashes');
    await expectRecorded(o.id);

    await prisma.ontologyConcept.deleteMany({ where: { ontologyId: o.id, name: { startsWith: 'Inventory' } } });
    const added = await seeder.seedOntology(o.id, 'add_missing', userId);
    expect(added.added).toContain('Inventory');
    await expectRecorded(o.id);

    await writer.createConcept(o.id, { name: 'Extra', type: 'EntityType', description: 'By a person.' }, userId);
    expect((await conceptRow(o.id, 'Extra')).seedDescriptionHash).toBeNull();
  });

  it('refresh changes description, hash, version and editor of unedited seeded drafts only', async () => {
    const o = await create('Refresh');
    await personEdits(o.id, 'Customer', 'By a person.');
    // As seeded before the hash was recorded: never written since, and written since
    await prisma.ontologyConcept.updateMany({ where: { ontologyId: o.id, name: { in: ['Store', 'Employee'] } }, data: { seedDescriptionHash: null } });
    await prisma.ontologyConcept.updateMany({ where: { ontologyId: o.id, name: 'Employee' }, data: { version: 2 } });
    await storeModel(
      modelWith({
        products: 'Products, corrected.',
        'orders.status': 'Order status, corrected.',
        customers: 'Customers, corrected.',
        stores: 'Stores, corrected.',
        employees: 'Employees, corrected.',
      }),
    );

    const before = await concepts(o.id);
    const childrenBefore = await children(o.id);
    const version = await layerVersion(o.id);

    const dry = await seeder.refreshDescriptions(o.id, null, { dryRun: true });
    expect(dry).toMatchObject({ dryRun: true, refreshed: 2, layerVersion: version });
    expect(dry.skipped).toMatchObject({ edited: 1, no_seed_record: 2, reviewed: 0, not_seeded: 0 });
    expect(await concepts(o.id)).toEqual(before);
    expect(await layerVersion(o.id)).toBe(version);

    // A rebuild counts the five and changes none of them
    const rebuilt: any = await ontologies.rebuild(o.id, userId);
    expect(rebuilt.build.report.concepts).toEqual({ checked: before.length, gaps: [], descriptionsBehind: 5 });
    expect(await concepts(o.id)).toEqual(before);

    const outcome = await seeder.refreshDescriptions(o.id, null);
    expect(outcome).toEqual({ ...dry, dryRun: false, layerVersion: version + 1 });
    expect(await layerVersion(o.id)).toBe(version + 1);

    const after = await concepts(o.id);
    const changed = after.filter((c, i) => c.updatedAt.getTime() !== before[i].updatedAt.getTime()).map((c) => c.name);
    expect(changed).toEqual(['OrderStatus', 'Product']);
    for (const [name, description] of [['Product', 'Products, corrected.'], ['OrderStatus', 'Order status, corrected.']]) {
      const was = before.find((c) => c.name === name)!;
      const now = after.find((c) => c.name === name)!;
      expect(now).toEqual({
        ...was,
        description,
        seedDescriptionHash: seedDescriptionHash(description),
        version: was.version + 1,
        updatedByUserId: null,
        updatedAt: now.updatedAt,
      });
    }
    expect(after.filter((c) => !changed.includes(c.name))).toEqual(before.filter((c) => !changed.includes(c.name)));
    // Same rows, not deleted and inserted again
    expect(await children(o.id)).toEqual(childrenBefore);

    // includeUnrecorded takes the one at version 1 only, and records its hash
    const include = await seeder.refreshDescriptions(o.id, userId, { includeUnrecorded: true });
    expect(include).toMatchObject({ refreshed: 1, layerVersion: version + 2 });
    expect(include.skipped).toMatchObject({ edited: 1, no_seed_record: 1 });
    expect(await conceptRow(o.id, 'Store')).toMatchObject({
      description: 'Stores, corrected.',
      seedDescriptionHash: seedDescriptionHash('Stores, corrected.'),
      version: 2,
      updatedByUserId: userId,
    });
    expect((await conceptRow(o.id, 'Employee')).description).not.toBe('Employees, corrected.');
    expect((await conceptRow(o.id, 'Customer')).description).toBe('By a person.');
    expect(await children(o.id)).toEqual(childrenBefore);

    const backfill = await seeder.backfillDescriptions({ dryRun: true });
    expect(backfill.ontologies).toContainEqual(expect.objectContaining({ ontologyId: o.id, refreshed: 0 }));
  });

  it('the write checks again: a concept a person edited after the plan keeps its text', async () => {
    const o = await create('Race');
    await personEdits(o.id, 'Product', 'By a person.');
    const before = await conceptRow(o.id, 'Product');

    const result = await writer.seed(
      o.id,
      { ontology: { concepts: [{ name: 'Product', type: 'EntityType', description: 'Products, corrected.' }] } },
      'refresh_descriptions',
      userId,
    );

    expect(result.diff.changed).toEqual([]);
    expect(await conceptRow(o.id, 'Product')).toEqual(before);
  });

  it('refreshes while the concepts of a removed dataset stay as they are', async () => {
    const o = await create('Removed');
    await storeModel(modelWith({ products: 'Products, corrected.' }, 'inventory'));
    const inventory = await conceptRow(o.id, 'Inventory');

    const outcome = await seeder.refreshDescriptions(o.id, userId);

    expect(outcome.refreshed).toBe(1);
    expect((await conceptRow(o.id, 'Product')).description).toBe('Products, corrected.');
    expect(await conceptRow(o.id, 'Inventory')).toEqual(inventory);
  });

  it('a deleting ontology answers 409 and nothing is written', async () => {
    const o = await create('Deleting');
    await storeModel(modelWith({ products: 'Products, corrected.' }));
    await prisma.ontology.update({ where: { id: o.id }, data: { status: 'deleting' } });
    const before = await concepts(o.id);
    const version = await layerVersion(o.id);

    await expect(seeder.refreshDescriptions(o.id, userId)).rejects.toThrow(ConflictException);

    expect(await concepts(o.id)).toEqual(before);
    expect(await layerVersion(o.id)).toBe(version);
  });
});
