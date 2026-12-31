/**
 * BO.4 against a real PostgreSQL: the business write path (Prisma calls,
 * JSON nulls, bulk inserts, the optimistic layer version, cascades) and a
 * lossless import/export of the Ossie examples.
 *
 * Opt-in: runs only when BUSINESS_IT_DATABASE names a database with all
 * migrations applied, on the server given by POSTGRES_HOST / POSTGRES_PORT /
 * POSTGRES_USER / POSTGRES_PASSWORD. It creates its own connection, semantic
 * model and ontology and deletes them (cascade) at the end.
 *   BUSINESS_IT_DATABASE=appdb POSTGRES_HOST=127.0.0.1 POSTGRES_PORT=5432 POSTGRES_PASSWORD=postgres \
 *     npx jest --config ./test/jest.config.js business-ontology.pg
 */
import { randomUUID } from 'crypto';
import { readFileSync } from 'fs';
import { join } from 'path';
import { load } from 'js-yaml';
import { PrismaClient } from '@prisma/client';
import { BusinessOntologyService } from '../src/ontologies/business/business-ontology.service';
import { BusinessOntologyReadService } from '../src/ontologies/business/business-ontology-read.service';
import { BusinessProjectionService } from '../src/ontologies/business/business-projection.service';
import type { PrismaService } from '../src/prisma/prisma.service';

const database = process.env.BUSINESS_IT_DATABASE;
const describeIfDb = database ? describe : describe.skip;
const FIXTURES = join(__dirname, 'fixtures/ossie');
const text = (f: string) => readFileSync(join(FIXTURES, f), 'utf8');

describeIfDb('Business ontology service on PostgreSQL (integration)', () => {
  let prisma: PrismaClient;
  let service: BusinessOntologyService;
  let reader: BusinessOntologyReadService;
  let connectionId: string;
  let ontologyId: string;

  beforeAll(async () => {
    const user = encodeURIComponent(process.env.POSTGRES_USER || 'postgres');
    const password = encodeURIComponent(process.env.POSTGRES_PASSWORD || '');
    const url = `postgresql://${user}:${password}@${process.env.POSTGRES_HOST || '127.0.0.1'}:${process.env.POSTGRES_PORT || '5432'}/${database}`;
    prisma = new PrismaClient({ datasourceUrl: url });
    reader = new BusinessOntologyReadService(prisma as unknown as PrismaService);
    service = new BusinessOntologyService(prisma as unknown as PrismaService, reader, { refresh: jest.fn().mockResolvedValue(null) } as unknown as BusinessProjectionService);
    connectionId = randomUUID();
    const semanticModelId = randomUUID();
    ontologyId = randomUUID();
    await prisma.dataConnection.create({ data: { id: connectionId, name: 'bo4-it', dbType: 'postgresql', host: 'localhost', port: 5432 } as any });
    await prisma.semanticModel.create({
      data: { id: semanticModelId, name: 'Flights semantic model', connectionId, databaseName: 'db', sources: { create: { key: 'main', connectionId, databaseName: 'db', position: 0 } }, model: load(text('flights.semantic_model.yaml')) as any },
    });
    await prisma.ontology.create({ data: { id: ontologyId, name: 'bo4-it', semanticModelId } });
  });

  afterAll(async () => {
    if (connectionId) {
      // The connection FKs are ON DELETE RESTRICT: ontologies, models and runs go first
      await prisma.semanticModelRun.deleteMany({ where: { connectionId } }).catch(() => undefined);
      await prisma.ontology.deleteMany({ where: { semanticModel: { connectionId } } }).catch(() => undefined);
      await prisma.semanticModel.deleteMany({ where: { connectionId } }).catch(() => undefined);
      await prisma.dataConnection.delete({ where: { id: connectionId } }).catch(() => undefined);
    }
    await prisma?.$disconnect();
  });

  it('imports the flights example and exports it unchanged', async () => {
    const result = await service.importLayer(
      ontologyId,
      { mode: 'replace', ontology: text('flights.ontology.yaml'), mapping: text('flights.mapping.yaml') },
      undefined,
      null as unknown as string,
      async () => true,
    );
    expect(result).toMatchObject({ dryRun: false, valid: true, removed: [], changed: [], layerVersion: 1 });
    const original = load(text('flights.ontology.yaml')) as any;
    const { annotations: { 'knecta:export': _facts, ...annotations } = {} as any, ...exported } = (await reader.exportOntology(ontologyId)) as any;
    expect({ ...exported, ...(Object.keys(annotations).length ? { annotations } : {}) }).toEqual({ ...original, version: '0.3.0.dev0' });
    const mapping = await reader.exportMapping(ontologyId, 'yaml', async () => true);
    const sort = (l: any[]) => [...l].sort((a, b) => a.concept.localeCompare(b.concept));
    expect(sort(mapping.concept_mappings)).toEqual(sort((load(text('flights.mapping.yaml')) as any).concept_mappings));

    const again = await service.importLayer(ontologyId, { mode: 'replace', ontology: original }, undefined, null as unknown as string, async () => true);
    expect(again).toMatchObject({ added: [], changed: [], removed: [], layerVersion: 1 });
    const summary = await reader.getModel(ontologyId);
    expect(summary).toMatchObject({ exists: true, version: 1, name: 'Flights' });
    expect(summary.counts.concepts).toBe(original.concepts.length);
    expect(summary.counts.mappings).toBe(mapping.concept_mappings.length);
  });

  it('renames with references rewritten, refuses a referenced delete, and bumps versions', async () => {
    const airport = await reader.getConcept(ontologyId, 'Airport');
    expect(airport.referencedBy.length).toBeGreaterThan(0);
    await expect(service.deleteConcept(ontologyId, 'Airport', undefined, null as unknown as string)).rejects.toMatchObject({ status: 409 });

    const renamed = await service.replaceConcept(ontologyId, 'Airport', { ...airport.document, name: 'Aerodrome' }, airport.version, null as unknown as string);
    expect(renamed.concept).toMatchObject({ name: 'Aerodrome', version: airport.version + 1 });
    expect(renamed.rewritten.length).toBeGreaterThan(0);
    const doc = JSON.stringify(await reader.exportOntology(ontologyId));
    expect(doc).not.toMatch(/"Airport"|\{Airport[}:]/);
    const mapping = await reader.exportMapping(ontologyId, 'yaml', async () => true);
    expect(mapping.concept_mappings.some((m) => m.concept === 'Aerodrome')).toBe(true);

    await expect(
      service.replaceConcept(ontologyId, 'Aerodrome', { ...airport.document, name: 'Aerodrome' }, airport.version, null as unknown as string),
    ).rejects.toMatchObject({ status: 409 });

    const rows = await prisma.ontologyConcept.count({ where: { ontologyId } });
    await service.createConcept(ontologyId, { name: 'Lounge', type: 'EntityType', annotations: { 'x:y': null } }, null as unknown as string);
    await service.deleteConcept(ontologyId, 'Lounge', 1, null as unknown as string);
    expect(await prisma.ontologyConcept.count({ where: { ontologyId } })).toBe(rows);
  });
});
