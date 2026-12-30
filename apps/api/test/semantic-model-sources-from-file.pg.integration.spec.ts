/**
 * #958 against a real PostgreSQL: a model made from a file (model, sources,
 * element rows and audit in one write), read back and exported as the file was,
 * the name check, and that a failed write leaves nothing. The connections are
 * never reached: table listings come from a stub discovery service.
 *
 * Opt-in (see helpers/semantic-sources-pg.helper.ts; the spec makes and drops a
 * database of its own):
 *   SEMANTIC_SOURCES_IT=1 npx jest --config ./test/jest.config.js semantic-model-sources-from-file.pg
 */
import { randomUUID } from 'crypto';
import { readFileSync } from 'fs';
import { join } from 'path';
import * as jsYaml from 'js-yaml';
import type { PrismaClient } from '@prisma/client';
import { createFreshDatabase, describeSourcesPg, dropDatabase, migrateDatabase, prismaFor } from './helpers/semantic-sources-pg.helper';
import { SemanticModelsService } from '../src/semantic-models/semantic-models.service';
import { SemanticModelElementsService } from '../src/semantic-models/elements/semantic-model-elements.service';
import { SemanticModelInterchangeService } from '../src/semantic-models/interchange/semantic-model-interchange.service';
import { ModelFromFileService } from '../src/semantic-models/interchange/model-from-file.service';
import { exportToOssie03 } from '../src/semantic-models/agent/osi/ossie-03';
import type { PrismaService } from '../src/prisma/prisma.service';
import type { DiscoveryService } from '../src/discovery/discovery.service';
import { asAdmin } from './helpers/people';

const DATABASE = 'knecta_958_from_file';
const KIT = readFileSync(join(__dirname, '../../../examples/adventure-works/semantic-model.yaml'), 'utf8');
const parse = (text: string): any => jsYaml.load(text, { schema: jsYaml.CORE_SCHEMA });

/** The extension `data` strings are JSON: compared as values, not as text. */
function canonical(value: any): any {
  if (Array.isArray(value)) return value.map(canonical);
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([k, v]) => [k, k === 'data' && typeof v === 'string' && v.startsWith('{') ? canonical(JSON.parse(v)) : canonical(v)]),
  );
}

describeSourcesPg('A semantic model from a file on PostgreSQL (integration)', () => {
  let prisma: PrismaClient;
  let models: SemanticModelsService;
  let elements: SemanticModelElementsService;
  let fromFile: ModelFromFileService;
  const connectionId = randomUUID();
  const userId = randomUUID();
  const listTables = jest.fn(async (_connection: string, _database: string, _schema: string) => ({
    data: parse(KIT)
      .semantic_model[0].datasets.map((d: any) => d.source)
      .filter((s: string) => s.startsWith('adventureworks.main.'))
      .map((s: string) => ({ name: s.split('.')[2] })),
  }));

  const one = { connectionId, database: 'adventureworks' };
  const kit = (name: string, document: string = KIT) => ({ name, document, sourceMap: { adventureworks: one, 'adventure-works': one } });
  const counts = async () => ({
    models: await prisma.semanticModel.count(),
    sources: await prisma.semanticModelSource.count(),
    elements: await prisma.semanticModelElement.count(),
    audits: await prisma.auditEvent.count(),
  });
  const exported = async (id: string, spec: '0.1.1' | '0.3') => parse((await models.exportDocument(id, { format: 'yaml', spec }, userId)).body);

  beforeAll(async () => {
    await createFreshDatabase(DATABASE);
    migrateDatabase(DATABASE);
    prisma = prismaFor(DATABASE);
    const db = prisma as unknown as PrismaService;
    models = new SemanticModelsService(db);
    elements = new SemanticModelElementsService(db);
    fromFile = new ModelFromFileService(db, models, new SemanticModelInterchangeService(db, { listTables } as unknown as DiscoveryService));
    await prisma.user.create({ data: { id: userId, email: `from-file-${userId}@example.test` } as any });
    await prisma.dataConnection.create({
      data: { id: connectionId, name: 'Adventure Works', dbType: 'postgresql', host: 'localhost', port: 5432, lastTestResult: true } as any,
    });
  }, 180_000);

  afterAll(async () => {
    await prisma?.$disconnect();
    await dropDatabase(DATABASE);
  }, 60_000);

  it('a dry run writes nothing', async () => {
    const before = await counts();
    const result = await fromFile.create({ ...kit('Ventas Año'), dryRun: true }, asAdmin(userId));
    expect(result).toMatchObject({ valid: true, semanticModel: null, sources: { status: 'checked', missing: [] } });
    expect(await counts()).toEqual(before);
  });

  it('creates the model, reads it back with a row per element and exports the file, in 0.1.1', async () => {
    const result = await fromFile.create(kit('Ventas Año'), asAdmin(userId));
    const id = result.semanticModel!.id;
    const stored = await prisma.semanticModel.findUniqueOrThrow({ where: { id }, include: { sources: true } });
    expect(stored).toMatchObject({ name: 'Ventas Año', status: 'ready', connectionId, databaseName: 'adventureworks', specValid: true, createdByUserId: userId });
    expect(stored.sources).toEqual([expect.objectContaining({ connectionId, databaseName: 'adventureworks', key: 'adventure-works', position: 0 })]);

    const rows = await prisma.semanticModelElement.findMany({ where: { semanticModelId: id } });
    const total = Object.values(result.counts!).reduce((a, b) => a + b, 0);
    expect(rows).toHaveLength(total);
    expect(rows).toHaveLength(stored.tableCount + stored.fieldCount + stored.relationshipCount + stored.metricCount);
    expect(rows.every((r) => r.origin === 'imported' && r.reviewStatus === 'needs_review' && r.checkStatus === 'not_checked' && r.inModel)).toBe(true);
    // Reading the review screen adds or changes none of them
    await elements.summary(id);
    expect(await prisma.semanticModelElement.findMany({ where: { semanticModelId: id } })).toEqual(expect.arrayContaining(rows));
    expect(await prisma.semanticModelElement.count({ where: { semanticModelId: id } })).toBe(total);

    expect(canonical(await exported(id, '0.1.1'))).toEqual(canonical(parse(KIT)));
    const audit = await prisma.auditEvent.findMany({ where: { targetId: id, action: 'semantic_model.created_from_file' } });
    expect(audit).toHaveLength(1);
    expect(JSON.stringify(audit[0].meta)).not.toMatch(/salesorder|SalesPersonQuota|SELECT|WITH quota/i);
  });

  it('creates from a 0.3 file and exports it in 0.3', async () => {
    const file = exportToOssie03(parse(KIT), [{ key: 'adventure-works', connectionId, databaseName: 'adventureworks' }]).document as any;
    const result = await fromFile.create(kit('Ventas 0.3', jsYaml.dump(file)), asAdmin(userId));
    expect(result).toMatchObject({ specVersion: '0.3.0.dev0', lossy: [] });
    expect(canonical(await exported(result.semanticModel!.id, '0.3'))).toEqual(canonical(JSON.parse(JSON.stringify(file))));
  });

  it('a taken name is 409 in any letter case, on a dry run too, and writes nothing', async () => {
    const before = await counts();
    for (const name of ['Ventas Año', 'VENTAS AÑO', '  ventas año  ']) {
      for (const dryRun of [true, false]) {
        await expect(fromFile.create({ ...kit(name), dryRun }, asAdmin(userId))).rejects.toMatchObject({ response: { code: 'SEMANTIC_MODEL_NAME_TAKEN' } });
      }
    }
    expect(await counts()).toEqual(before);
  });

  it('a write that fails at the element rows leaves no model, source or audit row', async () => {
    const before = await counts();
    await prisma.$executeRawUnsafe(`CREATE FUNCTION refuse_element() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'refused'; END $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`CREATE TRIGGER refuse_element BEFORE INSERT ON semantic_model_elements FOR EACH ROW EXECUTE FUNCTION refuse_element()`);
    try {
      await expect(fromFile.create(kit('Ventas fallida'), asAdmin(userId))).rejects.toThrow();
    } finally {
      await prisma.$executeRawUnsafe(`DROP TRIGGER refuse_element ON semantic_model_elements`);
      await prisma.$executeRawUnsafe(`DROP FUNCTION refuse_element()`);
    }
    expect(await counts()).toEqual(before);
  });
});
