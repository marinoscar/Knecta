/**
 * OD.5 (#573): what the Ontology Doctor loads from a real PostgreSQL, and that
 * loading and checking write nothing.
 *
 * Opt-in: ONTOLOGY_DOCTOR_IT=1 npx jest --config ./test/jest.config.js ontology-doctor -w 1
 * (see test/helpers/doctor-pg.helper.ts).
 */
import { randomUUID } from 'crypto';
import { NotFoundException } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import type { Client } from 'pg';
import { BusinessOntologyReadService } from '../src/ontologies/business/business-ontology-read.service';
import { runOntologyChecks } from '../src/ontologies/doctor/checks/ontology-checks';
import { runVerifiedQueryChecks } from '../src/ontologies/doctor/checks/verified-query-checks';
import { buildDependencyIndex } from '../src/ontologies/doctor/dependency-index';
import { DoctorInputs, DoctorInputsService, dependencyInputOf } from '../src/ontologies/doctor/doctor-inputs.service';
import { datasetIn, doctorFixture } from '../src/ontologies/doctor/__tests__/doctor-fixture';
import type { PrismaService } from '../src/prisma/prisma.service';
import {
  createFreshDatabase,
  describeDoctorPg,
  dropDatabase,
  migrateDatabase,
  openClient,
  pgSettings,
} from './helpers/doctor-pg.helper';

const DATABASE = `od_573_inputs_${process.pid}`;

const QUESTION = 'QUESTION_TEXT how many customers per region';
const SQL = "SELECT region_code, COUNT(*) AS n FROM crm.customers WHERE name <> 'SQL_LITERAL' GROUP BY region_code";
const ERROR_TEXT = 'ERROR_TEXT column region_code does not exist';
const VALUE = 'INDEXED_VALUE_Gonzalez';
const EXPRESSION = "CASE WHEN ghosts.id = 'EXPRESSION_LITERAL' THEN ghosts.id END";
const SECRETS = /QUESTION_TEXT|SQL_LITERAL|ERROR_TEXT|INDEXED_VALUE|EXPRESSION_LITERAL|SELECT|CASE WHEN/;

describeDoctorPg('DoctorInputsService on PostgreSQL (integration)', () => {
  let client: Client;
  let prisma: PrismaClient;
  let service: DoctorInputsService;
  const ids = {
    connection: randomUUID(),
    model: randomUUID(),
    ontology: randomUUID(),
    empty: randomUUID(),
    activeQuery: randomUUID(),
    disabledQuery: randomUUID(),
  };

  const model = doctorFixture((i) => {
    datasetIn(i, 'customers').description = 'DESCRIPTION';
  }).model;

  /** Every row of every table, so that any insert, update or delete shows. */
  async function databaseState(): Promise<Record<string, unknown>> {
    const tables = await client.query(`SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename`);
    const state: Record<string, unknown> = {};
    for (const { tablename } of tables.rows as { tablename: string }[]) {
      const r = await client.query(
        `SELECT count(*)::int AS n, md5(coalesce(string_agg(t::text, '|' ORDER BY t::text), '')) AS h FROM "${tablename}" t`,
      );
      state[tablename] = r.rows[0];
    }
    return state;
  }

  beforeAll(async () => {
    await createFreshDatabase(DATABASE);
    migrateDatabase(DATABASE);
    const { user, password, host, port } = pgSettings;
    prisma = new PrismaClient({ datasourceUrl: `postgresql://${user}:${password}@${host}:${port}/${DATABASE}` });
    client = await openClient(DATABASE);
    const db = prisma as unknown as PrismaService;
    service = new DoctorInputsService(db, new BusinessOntologyReadService(db));

    await prisma.dataConnection.create({
      data: { id: ids.connection, name: 'od5', dbType: 'postgresql', host: 'localhost', port: 5432 },
    });
    await prisma.semanticModel.create({
      data: {
        id: ids.model,
        name: 'retail',
        connectionId: ids.connection,
        databaseName: 'warehouse',
        modelVersion: 3,
        model: model as object,
        // As every migrated model has: the row of its first source
        sources: { create: { connectionId: ids.connection, databaseName: 'warehouse', key: 'od5', position: 0 } },
      },
    });
    await prisma.ontology.create({
      data: { id: ids.ontology, name: 'retail', semanticModelId: ids.model, status: 'ready', sourceModelHash: 'stale-hash' },
    });
    await prisma.ontology.create({ data: { id: ids.empty, name: 'empty', semanticModelId: ids.model } });
    await prisma.ontologyBusinessModel.create({ data: { ontologyId: ids.ontology, name: 'retail', projectionStale: true } });
    const concept = async (name: string, expression: string | null, position: number) => {
      const row = await prisma.ontologyConcept.create({
        data: {
          ontologyId: ids.ontology,
          name,
          type: 'entity',
          domain: 'Sales',
          annotations: { 'knecta:domain': 'Sales' },
          position,
        },
      });
      if (expression === null) return;
      await prisma.ontologyConceptMapping.create({
        data: { ontologyId: ids.ontology, conceptId: row.id, objectMappings: [{ expression }] },
      });
    };
    await concept('Customer', 'customers.region_code', 0);
    await concept('Ghost', EXPRESSION, 1);
    await concept('Unmapped', null, 2);
    await prisma.ontologyFieldValueStat.createMany({
      data: [
        { ontologyId: ids.ontology, datasetName: 'sales_regions', fieldName: 'region_name', indexed: true },
        { ontologyId: ids.ontology, datasetName: 'customers', fieldName: 'name', indexed: false, reasonSkipped: 'values_failed' },
      ],
    });
    await prisma.ontologyFieldValue.create({
      data: {
        ontologyId: ids.ontology,
        datasetName: 'sales_regions',
        fieldName: 'region_name',
        value: VALUE,
        valueNormalized: VALUE.toLowerCase(),
      },
    });
    await prisma.dataAgentVerifiedQuery.createMany({
      data: [
        { id: ids.activeQuery, ontologyId: ids.ontology, question: QUESTION, sql: SQL, status: 'active' },
        {
          id: ids.disabledQuery,
          ontologyId: ids.ontology,
          question: QUESTION,
          sql: SQL,
          status: 'disabled',
          lastValidationError: ERROR_TEXT,
        },
      ],
    });
    const element = (kind: 'relationship' | 'metric' | 'dataset', key: string, extra: object = {}) => ({
      semanticModelId: ids.model,
      kind,
      key,
      ...extra,
    });
    await prisma.semanticModelElement.createMany({
      data: [
        element('relationship', 'orders_to_customers', { checkStatus: 'failed', reasonCode: 'join_empty' }),
        element('metric', 'Revenue by region', { reviewStatus: 'accepted', checkStatus: 'passed' }),
        element('metric', 'Rejected metric', { reviewStatus: 'rejected' }),
        element('relationship', 'gone', { inModel: false }),
        element('dataset', 'customers'),
      ],
    });
  }, 180_000);

  afterAll(async () => {
    await prisma?.$disconnect();
    await client?.end();
    await dropDatabase(DATABASE);
  });

  let inputs: DoctorInputs;

  it('loads everything the checks need', async () => {
    inputs = await service.load(ids.ontology);
    expect(inputs.ontology).toEqual({ id: ids.ontology, status: 'ready', sourceModelHash: 'stale-hash' });
    expect(inputs.semanticModel).toEqual({
      id: ids.model,
      connectionId: ids.connection,
      databaseName: 'warehouse',
      modelVersion: 3,
      model,
      sources: [{ key: 'od5', connectionId: ids.connection, connectionName: 'od5', dbType: 'postgresql', databaseName: 'warehouse' }],
    });
    expect(inputs.dialect).toBe('postgresql');
    expect(inputs.conceptMappings.map((m) => m.concept)).toEqual(['Customer', 'Ghost']);
    expect(inputs.dependencyConcepts).toEqual([
      { concept: 'Customer', domain: 'Sales', datasets: ['customers'], fields: [{ dataset: 'customers', field: 'region_code' }] },
      { concept: 'Ghost', domain: 'Sales', datasets: ['ghosts'], fields: [{ dataset: 'ghosts', field: 'id' }] },
    ]);
    expect(inputs.projectionStale).toBe(true);
    expect(inputs.valueIndexStats).toEqual([
      { dataset: 'customers', field: 'name', indexed: false, reasonSkipped: 'values_failed' },
      { dataset: 'sales_regions', field: 'region_name', indexed: true, reasonSkipped: null },
    ]);
    expect([...inputs.verifiedQueries].sort((a, b) => a.status.localeCompare(b.status))).toEqual([
      { id: ids.activeQuery, sql: SQL, status: 'active', hasValidationError: false, updatedAt: expect.any(Date) },
      { id: ids.disabledQuery, sql: SQL, status: 'disabled', hasValidationError: true, updatedAt: expect.any(Date) },
    ]);
    expect(inputs.elements).toEqual([
      {
        kind: 'relationship',
        key: 'orders_to_customers',
        checkStatus: 'failed',
        reasonCode: 'join_empty',
        reviewStatus: 'needs_review',
        origin: 'generated',
        updatedAt: expect.any(Date),
        inModel: true,
      },
      { kind: 'metric', key: 'Revenue by region', checkStatus: 'passed', reasonCode: null, reviewStatus: 'accepted', origin: 'generated', updatedAt: expect.any(Date), inModel: true },
    ]);
    // Neither question text, error text nor value-index values are loaded
    expect(JSON.stringify(inputs)).not.toMatch(/QUESTION_TEXT|ERROR_TEXT|INDEXED_VALUE/);
  });

  it('builds the input of the dependency index, with indexed value fields only', () => {
    expect(dependencyInputOf(inputs).valueIndexFields).toEqual([{ dataset: 'sales_regions', field: 'region_name' }]);
  });

  it('answers 404 for an unknown ontology', async () => {
    await expect(service.load(randomUUID())).rejects.toThrow(NotFoundException);
  });

  it('loads an ontology without a business model, queries or stats', async () => {
    const empty = await service.load(ids.empty);
    expect(empty).toMatchObject({
      ontology: { status: 'creating', sourceModelHash: null },
      conceptMappings: [],
      dependencyConcepts: [],
      projectionStale: false,
      valueIndexStats: [],
      verifiedQueries: [],
    });
  });

  it('creates no element rows for a model that has none', async () => {
    await prisma.semanticModelElement.deleteMany();
    expect((await service.load(ids.ontology)).elements).toEqual([]);
    expect(await prisma.semanticModelElement.count()).toBe(0);
  });

  it('loads and checks without writing anything, and no finding holds text', async () => {
    const before = await databaseState();

    const loaded = await service.load(ids.ontology);
    await service.load(ids.empty);
    const index = buildDependencyIndex(dependencyInputOf(loaded));
    const ontology = runOntologyChecks({
      ontology: loaded.ontology,
      model: loaded.semanticModel.model,
      conceptMappings: loaded.conceptMappings,
      projectionStale: loaded.projectionStale,
      valueIndexStats: loaded.valueIndexStats,
      index,
    });
    // region_code was dropped in the warehouse
    const queries = runVerifiedQueryChecks({
      model: loaded.semanticModel.model,
      databaseName: loaded.semanticModel.databaseName,
      catalog: {
        engineSupported: true,
        connectionAvailable: true,
        tables: new Map([['crm.customers', [{ name: 'customer_id' }, { name: 'name' }]]]),
        missingTables: [],
        missingIsCertain: true,
        hiddenColumns: new Map(),
      },
      index,
      queries: loaded.verifiedQueries,
    });

    expect(ontology.findings.map((f) => f.code)).toEqual([
      'concept_mapping_broken',
      'ontology_out_of_date',
      'projection_stale',
      'value_index_field_failed',
    ]);
    expect(ontology.findings[0].evidence).toEqual({ missingDatasets: ['ghosts'], missingFields: [] });
    expect(queries.findings.map((f) => [f.code, f.subject.key])).toEqual([
      ['verified_query_disabled', ids.disabledQuery],
      ['verified_query_will_fail', ids.activeQuery],
    ]);
    expect(JSON.stringify([ontology, queries])).not.toMatch(SECRETS);

    expect(await databaseState()).toEqual(before);
    const query = await prisma.dataAgentVerifiedQuery.findUniqueOrThrow({ where: { id: ids.activeQuery } });
    expect(query).toMatchObject({ status: 'active', lastValidationError: null, lastValidatedAt: null });
    const business = await prisma.ontologyBusinessModel.findUniqueOrThrow({ where: { ontologyId: ids.ontology } });
    expect(business.projectionStale).toBe(true);
  });
});
