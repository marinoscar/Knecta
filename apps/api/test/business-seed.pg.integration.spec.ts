/**
 * BO.5 against a real PostgreSQL: the seed of the benchmark fixture model,
 * create → edit → rebuild, a removed dataset, add_missing and the backfill.
 *
 * Opt-in: runs only when BUSINESS_IT_DATABASE names a database with all
 * migrations applied, on the server given by POSTGRES_HOST / POSTGRES_PORT /
 * POSTGRES_USER / POSTGRES_PASSWORD. It creates its own connection, semantic
 * model and ontologies and deletes them (cascade) at the end. Neo4j is not
 * needed: the graph service is a stub. With SEED_EXPORT_FILE set, the seeded
 * ontology and mapping YAML of the fixture are written there.
 *   BUSINESS_IT_DATABASE=appdb POSTGRES_HOST=127.0.0.1 POSTGRES_PORT=5432 POSTGRES_PASSWORD=postgres \
 *     npx jest --config ./test/jest.config.js business-seed.pg
 */
import { randomUUID } from 'crypto';
import { writeFileSync } from 'fs';
import { PrismaClient } from '@prisma/client';
import { BusinessOntologyService } from '../src/ontologies/business/business-ontology.service';
import { BusinessOntologyReadService, serializeDocument } from '../src/ontologies/business/business-ontology-read.service';
import { BusinessProjectionService } from '../src/ontologies/business/business-projection.service';
import { BusinessSeedService } from '../src/ontologies/business/business-seed.service';
import { validateBusinessModel } from '../src/ontologies/business/business-validator';
import { OntologyBuildService } from '../src/ontologies/build/ontology-build.service';
import { OntologiesService } from '../src/ontologies/ontologies.service';
import type { PrismaService } from '../src/prisma/prisma.service';
import { buildOsiModel } from '../src/benchmarks/packs/knecta-fixture/osi-model';
import { fakeGraphFence } from './helpers/graph-fence';
import { openAccess } from './helpers/open-access';

const database = process.env.BUSINESS_IT_DATABASE;
const describeIfDb = database ? describe : describe.skip;

describeIfDb('Business seed on PostgreSQL (integration)', () => {
  let prisma: PrismaClient;
  let writer: BusinessOntologyService;
  let reader: BusinessOntologyReadService;
  let seeder: BusinessSeedService;
  let ontologies: OntologiesService;
  let projection: BusinessProjectionService;
  let connectionId: string;
  let semanticModelId: string;
  let userId: string;

  const neo = {
    loadGraph: jest.fn(async () => ({ nodeCount: 1, relationshipCount: 1 })),
    embedGraph: jest.fn(async () => ({ total: 1, stored: 1, failed: 0, noProvider: false, errorCode: null })),
    fence: fakeGraphFence(),
    deleteGraph: jest.fn(async () => undefined),
  };

  beforeAll(async () => {
    const user = encodeURIComponent(process.env.POSTGRES_USER || 'postgres');
    const password = encodeURIComponent(process.env.POSTGRES_PASSWORD || '');
    const url = `postgresql://${user}:${password}@${process.env.POSTGRES_HOST || '127.0.0.1'}:${process.env.POSTGRES_PORT || '5432'}/${database}`;
    prisma = new PrismaClient({ datasourceUrl: url });
    const db = prisma as unknown as PrismaService;
    // No Neo4j: the projection is a stub that stores every vector.
    projection = {
      refresh: jest.fn(async () => ({ embedding: { total: 0, stored: 0, failed: 0, noProvider: false, errorCode: null } })),
    } as unknown as BusinessProjectionService;
    reader = new BusinessOntologyReadService(db);
    writer = new BusinessOntologyService(db, reader, projection);
    seeder = new BusinessSeedService(db, writer, reader, projection);
    ontologies = new OntologiesService(db, neo as any, { invalidate: jest.fn() } as any, undefined, undefined, undefined, seeder, projection, undefined, new OntologyBuildService(db));
    Object.assign(ontologies, { access: openAccess(db) });
    connectionId = randomUUID();
    semanticModelId = randomUUID();
    userId = randomUUID();
    await prisma.user.create({ data: { id: userId, email: `bo5-it-${userId}@example.test` } as any });
    await prisma.dataConnection.create({ data: { id: connectionId, name: 'bo5-it', dbType: 'postgresql', host: 'localhost', port: 5432 } as any });
    await prisma.semanticModel.create({
      data: { id: semanticModelId, name: 'knecta_benchmark_retail', connectionId, databaseName: 'db', sources: { create: { key: 'main', connectionId, databaseName: 'db', position: 0 } }, status: 'ready', model: buildOsiModel() as any },
    });
  });

  afterAll(async () => {
    if (connectionId) {
      // The connection FKs are ON DELETE RESTRICT: ontologies, models and runs go first
      await prisma.semanticModelRun.deleteMany({ where: { connectionId } }).catch(() => undefined);
      await prisma.ontology.deleteMany({ where: { semanticModel: { connectionId } } }).catch(() => undefined);
      await prisma.semanticModel.deleteMany({ where: { connectionId } }).catch(() => undefined);
      await prisma.dataConnection.delete({ where: { id: connectionId } }).catch(() => undefined);
    }
    if (userId) {
      await prisma.auditEvent.deleteMany({ where: { actorUserId: userId } }).catch(() => undefined);
      await prisma.user.delete({ where: { id: userId } }).catch(() => undefined);
    }
    await prisma?.$disconnect();
  });

  const create = (name = 'Retail') => ontologies.create({ name, description: 'Retail benchmark', semanticModelId } as any, { id: userId, roles: [] }) as Promise<any>;
  const yaml = async (id: string) => ({
    ontology: serializeDocument(await reader.exportOntology(id), 'yaml').body,
    mapping: serializeDocument(await reader.exportMapping(id, 'yaml', async () => true), 'yaml').body,
  });

  it('seeds the fixture at creation: valid, drafts, deterministic', async () => {
    const a = await create();
    const b = await create();
    expect(a.status).toBe('ready');
    expect(a.businessSeed).toMatchObject({ status: 'seeded' });

    const ya = await yaml(a.id);
    const yb = await yaml(b.id);
    // Only what an export says about itself differs: which ontology, and when
    const said = (text: string) => text.replace(/(ontology_id|exported_at): .*/g, '$1:');
    expect(said(ya.ontology)).toBe(said(yb.ontology));
    expect(said(ya.mapping)).toBe(said(yb.mapping));
    if (process.env.SEED_EXPORT_FILE) {
      writeFileSync(process.env.SEED_EXPORT_FILE, `# ontology\n${ya.ontology}---\n# mapping\n${ya.mapping}`);
    }

    const { problems } = validateBusinessModel({
      ontology: await reader.exportOntology(a.id),
      mapping: await reader.exportMapping(a.id, 'yaml', async () => true),
      semanticModel: buildOsiModel(),
    });
    expect(problems.filter((p) => p.severity === 'error')).toEqual([]);
    const rows = await prisma.ontologyConcept.findMany({ where: { ontologyId: a.id } });
    expect(rows.every((r) => r.origin === 'seeded' && r.reviewStatus === 'draft')).toBe(true);
    expect(rows.filter((r) => r.type === 'entity')).toHaveLength(13);
  });

  it('create → edit → rebuild keeps the edit; a removed dataset keeps its concept and is reported', async () => {
    const o = await create('Retail edit');
    const customer = await reader.getConcept(o.id, 'Customer');
    await writer.replaceConcept(o.id, 'Customer', { ...customer.document, description: 'Edited by a person.' }, customer.version, userId);

    const rebuilt: any = await ontologies.rebuild(o.id, userId);
    // The person's Customer differs from the dataset's text, so the report counts it (#1139).
    const checked = await prisma.ontologyConcept.count({ where: { ontologyId: o.id } });
    expect(rebuilt.build.report.concepts).toEqual({ checked, gaps: [], descriptionsBehind: 1 });
    expect((await reader.getConcept(o.id, 'Customer')).document.description).toBe('Edited by a person.');

    // The semantic model loses the inventory dataset.
    const model = JSON.parse(JSON.stringify(buildOsiModel()));
    model.semantic_model[0].datasets = model.semantic_model[0].datasets.filter((d: any) => d.name !== 'inventory');
    model.semantic_model[0].relationships = model.semantic_model[0].relationships.filter((r: any) => r.from !== 'inventory');
    await prisma.semanticModel.update({ where: { id: semanticModelId }, data: { model } });
    try {
      const before = await prisma.ontologyConcept.findMany({ where: { ontologyId: o.id }, orderBy: { name: 'asc' } });
      const again: any = await ontologies.rebuild(o.id, userId);
      expect(again.build.report.concepts).toEqual({ checked: before.length, gaps: ['Inventory'], descriptionsBehind: 1 });
      const after = await prisma.ontologyConcept.findMany({ where: { ontologyId: o.id }, orderBy: { name: 'asc' } });
      expect(after.map((c) => [c.name, c.version, c.updatedAt.toISOString()])).toEqual(before.map((c) => [c.name, c.version, c.updatedAt.toISOString()]));
      expect((await reader.getConceptMapping(o.id, 'Inventory')).mapping).not.toBeNull();

      // add_missing with every remaining dataset mapped adds nothing.
      const none = await seeder.seedOntology(o.id, 'add_missing', userId);
      expect(none.added).toEqual([]);
    } finally {
      await prisma.semanticModel.update({ where: { id: semanticModelId }, data: { model: buildOsiModel() as any } });
    }
  });

  it('add_missing adds only the concepts of unmapped datasets; backfill seeds only ontologies without a model', async () => {
    const o = await create('Retail add');
    // Drop the Inventory concept (and its value types) as a person would.
    await prisma.ontologyConcept.deleteMany({ where: { ontologyId: o.id, name: { startsWith: 'Inventory' } } });
    const result = await seeder.seedOntology(o.id, 'add_missing', userId);
    expect(result.added.filter((n) => !n.startsWith('Inventory'))).toEqual([]);
    expect(result.added).toContain('Inventory');

    const bare = await prisma.ontology.create({ data: { name: 'bo5-backfill', semanticModelId, status: 'ready' } });
    const dry = await seeder.backfill({ dryRun: true });
    expect(dry.candidates.map((c) => c.ontologyId)).toContain(bare.id);
    expect(await prisma.ontologyBusinessModel.count({ where: { ontologyId: bare.id } })).toBe(0);
    const run = await seeder.backfill();
    expect(run.seeded.map((s) => s.ontologyId)).toContain(bare.id);
    expect(run.seeded.map((s) => s.ontologyId)).not.toContain(o.id);
    expect(await prisma.ontologyConcept.count({ where: { ontologyId: bare.id, origin: 'seeded' } })).toBeGreaterThan(13);
  });
});
