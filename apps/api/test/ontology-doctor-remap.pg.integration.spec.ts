/**
 * OD.16 (#584) on a real PostgreSQL: a column is renamed in the warehouse and
 * the field is pointed at it. The application tables and the warehouse are two
 * throwaway databases on one server.
 *
 * Opt-in (test/helpers/doctor-pg.helper.ts):
 *   ONTOLOGY_DOCTOR_IT=1 npx jest --config ./test/jest.config.js 'ontology-doctor-remap\.pg' -w 1
 */
import { randomBytes, randomUUID } from 'crypto';
import { PrismaClient } from '@prisma/client';
import {
  createFreshDatabase,
  describeDoctorPg,
  dropDatabase,
  migrateDatabase,
  openClient,
  pgSettings,
} from './helpers/doctor-pg.helper';
import { encrypt, getEncryptionKey } from '../src/common/utils/encryption.util';
import { DiscoveryService } from '../src/discovery/discovery.service';
import { CatalogReader } from '../src/ontologies/doctor/catalog-reader.service';
import { runWarehouseChecks } from '../src/ontologies/doctor/checks/warehouse-checks';
import { buildDependencyIndex } from '../src/ontologies/doctor/dependency-index';
import { checkOssieDocument } from '../src/semantic-models/agent/osi/ossie-document';
import { setKnectaValues } from '../src/semantic-models/agent/osi/knecta-extensions';
import { validateAndFixModel } from '../src/semantic-models/agent/validation/structural-validator';
import { FieldRemapService } from '../src/semantic-models/elements/field-remap.service';
import { RelationshipRecheckService } from '../src/semantic-models/elements/relationship-recheck.service';
import { SemanticModelElementsService } from '../src/semantic-models/elements/semantic-model-elements.service';
import type { PrismaService } from '../src/prisma/prisma.service';
import { asAdmin } from './helpers/people';

const APP_DB = `knecta_doctor_e2e_remap_${process.pid}`;
const WAREHOUSE_DB = `knecta_doctor_e2e_remap_wh_${process.pid}`;

const expr = (e: string) => ({ dialects: [{ dialect: 'ANSI_SQL', expression: e }] });
const field = (name: string, type: string) => {
  const out: Record<string, any> = { name, expression: expr(name), label: name, description: `About ${name}` };
  setKnectaValues(out, { data_type: type, is_primary_key: false });
  return out;
};

/** The model as generated before the warehouse renamed `region_code` to `sales_region`. */
function staleModel(): any {
  return {
    version: '0.1.1',
    semantic_model: [
      {
        name: 'sales',
        datasets: [
          {
            name: 'regions',
            source: `${WAREHOUSE_DB}.public.regions`,
            primary_key: ['region_code'],
            fields: [{ ...field('region_code', 'text'), ai_context: { synonyms: ['zone'] } }, field('country', 'text')],
          },
          {
            name: 'customers',
            source: `${WAREHOUSE_DB}.public.customers`,
            primary_key: ['customer_id'],
            fields: [field('customer_id', 'integer'), field('region_code', 'text')],
          },
        ],
        relationships: [
          { name: 'customers_to_regions', from: 'customers', to: 'regions', from_columns: ['region_code'], to_columns: ['region_code'] },
        ],
        metrics: [
          { name: 'regions_count', expression: expr('COUNT(DISTINCT regions.region_code)'), description: 'Regions' },
          { name: 'customers_count', expression: expr('COUNT(customers.customer_id)'), description: 'Customers' },
        ],
      },
    ],
  };
}

const CUSTOMER_METRIC = 'customers_count';
const VERIFIED_SQL = 'SELECT r.region_code, COUNT(*) FROM public.regions r GROUP BY 1';

describeDoctorPg('Remap a field on PostgreSQL (integration, OD.16)', () => {
  let prisma: PrismaClient;
  let discovery: DiscoveryService;
  let elements: SemanticModelElementsService;
  let service: FieldRemapService;
  let userId: string;
  let modelId: string;
  let ontologyId: string;
  const previousKey = process.env.ENCRYPTION_KEY;

  const stored = () => prisma.semanticModel.findUniqueOrThrow({ where: { id: modelId } });
  const row = (kind: 'field' | 'relationship' | 'metric', key: string) =>
    prisma.semanticModelElement.findUniqueOrThrow({ where: { semanticModelId_kind_key: { semanticModelId: modelId, kind, key } } });
  const audits = () => prisma.auditEvent.findMany({ where: { targetId: modelId, action: 'semantic_model.field_remapped' } });
  const user = () => ({ ...asAdmin(userId), canReadOntologies: true });

  /** The verified queries as PostgreSQL holds them, every column. */
  async function verifiedQueryRows(): Promise<string> {
    const client = await openClient(APP_DB);
    try {
      const res = await client.query('SELECT q::text AS row FROM data_agent_verified_queries q WHERE ontology_id = $1 ORDER BY id', [ontologyId]);
      return res.rows.map((r) => r.row).join('\n');
    } finally {
      await client.end();
    }
  }

  /** The `column_removed` findings of the warehouse checks, on a catalog that was really read. */
  async function removedColumns() {
    const model = await stored();
    const catalog = await new CatalogReader(prisma as unknown as PrismaService, discovery).read(model);
    expect(catalog.connectionAvailable).toBe(true);
    expect([...catalog.tables.keys()].sort()).toEqual(['public.customers', 'public.regions']);
    const index = buildDependencyIndex({
      model: model.model as any,
      dialect: 'postgresql',
      conceptMappings: [],
      verifiedQueries: [],
      valueIndexFields: [],
    });
    return runWarehouseChecks({ model: model.model, catalog, index, renameSuggestion: true })
      .findings.filter((f) => f.code === 'column_removed')
      .map((f) => f.subject);
  }

  beforeAll(async () => {
    process.env.ENCRYPTION_KEY = randomBytes(16).toString('hex');
    await createFreshDatabase(APP_DB);
    migrateDatabase(APP_DB);
    await createFreshDatabase(WAREHOUSE_DB);
    const warehouse = await openClient(WAREHOUSE_DB);
    try {
      await warehouse.query('CREATE TABLE public.regions (sales_region text PRIMARY KEY, country text)');
      await warehouse.query('CREATE TABLE public.customers (customer_id integer PRIMARY KEY, region_code text)');
      await warehouse.query("INSERT INTO public.regions VALUES ('N', 'CR'), ('S', 'CR')");
      await warehouse.query("INSERT INTO public.customers VALUES (1, 'N'), (2, 'S'), (3, 'S')");
    } finally {
      await warehouse.end();
    }
    const credentials = `${encodeURIComponent(pgSettings.user)}:${encodeURIComponent(pgSettings.password)}`;
    prisma = new PrismaClient({ datasourceUrl: `postgresql://${credentials}@${pgSettings.host}:${pgSettings.port}/${APP_DB}` });
    discovery = new DiscoveryService(prisma as unknown as PrismaService);
    elements = new SemanticModelElementsService(prisma as unknown as PrismaService);
    service = new FieldRemapService(prisma as unknown as PrismaService, discovery, elements);
  }, 120_000);

  afterAll(async () => {
    await prisma?.$disconnect();
    await dropDatabase(APP_DB);
    await dropDatabase(WAREHOUSE_DB);
    if (previousKey === undefined) delete process.env.ENCRYPTION_KEY;
    else process.env.ENCRYPTION_KEY = previousKey;
  }, 60_000);

  beforeEach(async () => {
    userId = randomUUID();
    modelId = randomUUID();
    ontologyId = randomUUID();
    await prisma.user.create({ data: { id: userId, email: `lucia.herrera-${userId}@example.com` } });
    const connection = await prisma.dataConnection.create({
      data: {
        name: `wh-${modelId}`,
        dbType: 'postgresql',
        host: pgSettings.host,
        port: pgSettings.port,
        databaseName: WAREHOUSE_DB,
        username: pgSettings.user,
        encryptedCredential: encrypt(pgSettings.password, getEncryptionKey()),
      },
    });
    const raw = staleModel();
    expect(validateAndFixModel(raw).isValid).toBe(true);
    const checked = checkOssieDocument(raw);
    expect(checked.schema.valid).toBe(true);
    await prisma.semanticModel.create({
      data: {
        id: modelId,
        name: 'sales',
        connectionId: connection.id,
        databaseName: WAREHOUSE_DB,
        sources: { create: { connectionId: connection.id, databaseName: WAREHOUSE_DB, key: 'shop', position: 0 } },
        status: 'ready',
        model: checked.document as any,
        createdByUserId: userId,
      },
    });
    await elements.ensureRows(modelId);
    // As after a review and a check: accepted and passed
    await prisma.semanticModelElement.updateMany({ where: { semanticModelId: modelId }, data: { checkStatus: 'passed', reviewStatus: 'accepted' } });
    await prisma.ontology.create({ data: { id: ontologyId, name: 'sales', semanticModelId: modelId, status: 'ready' } });
    await prisma.ontologyBusinessModel.create({ data: { ontologyId, name: 'sales' } });
    const concept = await prisma.ontologyConcept.create({ data: { ontologyId, name: 'Region', type: 'entity' } });
    await prisma.ontologyConceptMapping.create({
      data: { ontologyId, conceptId: concept.id, objectMappings: [{ expression: 'regions.region_code' }] },
    });
    await prisma.dataAgentVerifiedQuery.create({ data: { ontologyId, question: 'Customers by region?', sql: VERIFIED_SQL } });
  });

  it('the dry run lists what follows and writes nothing', async () => {
    const target = await row('field', 'regions.region_code');
    const before = JSON.stringify([await stored(), await prisma.semanticModelElement.findMany({ where: { semanticModelId: modelId }, orderBy: { id: 'asc' } })]);

    const result = await service.remap(modelId, target.id, { toColumn: 'sales_region', dryRun: true }, undefined, user());

    expect(result).toMatchObject({ modelVersion: 1, from: 'region_code', to: 'sales_region', typeChange: 'compatible' });
    expect(result.dependents.relationships.map((r) => r.key)).toEqual(['customers_to_regions']);
    expect(result.dependents.metrics).toEqual([expect.objectContaining({ key: 'regions_count', rewritten: true, needsEdit: false })]);
    expect(result.dependents.concepts.map((c) => c.name)).toEqual(['Region']);
    expect(result.dependents.verifiedQueries).toHaveLength(1);
    expect(JSON.stringify([await stored(), await prisma.semanticModelElement.findMany({ where: { semanticModelId: modelId }, orderBy: { id: 'asc' } })])).toBe(before);
    expect(await audits()).toEqual([]);
  });

  it('applies in one version step, resets the dependents, keeps the review status and leaves verified queries byte-identical', async () => {
    const target = await row('field', 'regions.region_code');
    const queries = await verifiedQueryRows();
    expect(queries).toContain(VERIFIED_SQL);

    const result = await service.remap(modelId, target.id, { toColumn: 'sales_region' }, 1, user());

    expect(result.modelVersion).toBe(2);
    const model = await stored();
    expect(model.modelVersion).toBe(2);
    expect(model.specValid).toBe(true);
    const definition = (model.model as any).semantic_model[0];
    expect(definition.datasets[0].fields[0]).toMatchObject({ name: 'region_code', expression: expr('sales_region') });
    expect(definition.datasets[0].fields[0].ai_context.synonyms).toEqual(['zone']);
    expect(definition.relationships[0]).toMatchObject({ from_columns: ['region_code'], to_columns: ['region_code'] });
    expect(definition.metrics[0].expression).toEqual(expr('COUNT(DISTINCT regions.sales_region)'));

    for (const dependent of [await row('relationship', 'customers_to_regions'), await row('metric', 'regions_count')]) {
      expect(dependent).toMatchObject({ checkStatus: 'not_checked', reasonCode: null, reviewStatus: 'accepted', evidence: { fieldRemapped: true } });
    }
    expect(await row('metric', CUSTOMER_METRIC)).toMatchObject({ checkStatus: 'passed', reviewStatus: 'accepted' });
    expect(await row('field', 'regions.region_code')).toMatchObject({ reviewStatus: 'accepted', editedByUser: true });
    expect(await verifiedQueryRows()).toBe(queries);
    expect((await audits()).map((a) => a.meta)).toEqual([
      {
        semanticModelId: modelId,
        elementId: target.id,
        dataset: 'regions',
        field: 'region_code',
        fromColumn: 'region_code',
        toColumn: 'sales_region',
        modelVersion: 2,
      },
    ]);
  });

  it('after the remap the warehouse checks no longer report column_removed, and the join proves on the new column', async () => {
    expect(await removedColumns()).toEqual([expect.objectContaining({ dataset: 'regions', field: 'region_code' })]);
    const target = await row('field', 'regions.region_code');

    await service.remap(modelId, target.id, { toColumn: 'sales_region' }, 1, user());

    expect(await removedColumns()).toEqual([]);
    const relationship = await row('relationship', 'customers_to_regions');
    await new RelationshipRecheckService(prisma as unknown as PrismaService, discovery, { getSettings: async () => ({}) } as any).recheck(modelId, relationship.id, 2, asAdmin(userId));
    expect(await row('relationship', 'customers_to_regions')).toMatchObject({ checkStatus: 'passed' });
    expect(((await stored()).model as any).semantic_model[0].relationships[0].to_columns).toEqual(['region_code']);
  });

  it('announces an applied remap when the new version is readable, and a dry run not at all (#614)', async () => {
    const seen: Promise<unknown>[] = [];
    const events = { emit: jest.fn(() => (seen.push(stored().then((m) => m.modelVersion)), true)) };
    const announcing = new FieldRemapService(prisma as unknown as PrismaService, discovery, elements, events as never);
    const target = await row('field', 'regions.region_code');

    await announcing.remap(modelId, target.id, { toColumn: 'sales_region', dryRun: true }, undefined, user());
    expect(events.emit).not.toHaveBeenCalled();
    await announcing.remap(modelId, target.id, { toColumn: 'sales_region' }, 1, user());

    expect(events.emit.mock.calls).toEqual([['semantic_model.changed', { semanticModelId: modelId, userId }]]);
    expect(await Promise.all(seen)).toEqual([2]);
  });

  it('two applies on the same version have one winner', async () => {
    const target = await row('field', 'regions.region_code');

    const results = await Promise.allSettled(
      ['sales_region', 'SALES_REGION'].map((toColumn) => service.remap(modelId, target.id, { toColumn }, 1, user())),
    );

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const lost = results.find((r): r is PromiseRejectedResult => r.status === 'rejected')!;
    expect(lost.reason).toMatchObject({ status: 409, response: { code: 'MODEL_VERSION_STALE' } });
    expect((await stored()).modelVersion).toBe(2);
    expect(await audits()).toHaveLength(1);
  });
});
