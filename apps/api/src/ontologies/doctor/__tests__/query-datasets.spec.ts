/**
 * QDS.9 (#675): the Ontology Doctor checks the datasets whose source is a
 * query. The stages of the real pipeline over the fixture ontology with one
 * query dataset; only the warehouse is scripted.
 *
 * `top_customers` reads crm.customers and sales.orders, has a relationship to
 * `customers`, a metric and a verified query.
 */
import Ajv2020 from 'ajv/dist/2020';
import { Logger } from '@nestjs/common';
import { readFileSync } from 'fs';
import { join } from 'path';
import { DEFAULT_ONTOLOGY_DOCTOR_SETTINGS } from '../../../common/schemas/settings.schema';
import { validateReadOnly } from '../../../connections/drivers/read-only-sql';
import { matchBreakingSubjects } from '../../../data-agent/agent/utils/source-changes';
import { setDatasetQuery } from '../../../semantic-models/sources/dataset-source';
import { doctorReason } from '../checks/check-helpers';
import { runQueryDatasetChecks } from '../checks/query-dataset-checks';
import type { QueryDatasetRead } from '../query-dataset-reader';
import { buildDependencyIndex, type DependencyInput } from '../dependency-index';
import type { DoctorInputs } from '../doctor-inputs.service';
import { DoctorPipeline, type DoctorRunContext } from '../doctor-pipeline.service';
import { DoctorReadService } from '../doctor-read.service';
import { toReportJson, toReportMarkdown, type DoctorReportRun } from '../doctor-export';
import type { DoctorFinding, DoctorFindingCode } from '../doctor.types';
import type { DoctorTrigger } from '../doctor-run.types';
import { prepareFindings, type PreparedFinding } from '../prepare-findings';
import { judgeRun } from '../verdict';
import { dataset, doctorFixture, metric, plainField, relationship } from './doctor-fixture';
import { engineError, fakeClient, proofAnswer } from './fake-examination';
import { catalogReader, dropColumn, ONE_SOURCE, warehouseOf, type Warehouse } from './fake-warehouse';

/** In the stored query, and nowhere else: no finding, log line or export may hold it. */
const MARKER = 'query_marker_675';
const SQL = `SELECT c.customer_id, c.name, SUM(o.amount) AS total FROM crm.customers c JOIN sales.orders o ON o.customer_id = c.customer_id WHERE c.name <> '${MARKER}' GROUP BY c.customer_id, c.name`;
const QUERY_ID = '55555555-5555-4555-8555-555555555555';
const ONTOLOGY = { id: '99999999-9999-4999-8999-999999999999', name: 'Commercial operations' };
const AT = '2026-12-20T08:30:05.000Z';
const RESULT = [
  { name: 'customer_id', dataType: 'integer' },
  { name: 'name', dataType: 'text' },
  { name: 'total', dataType: 'numeric' },
];

const validate = new Ajv2020({ strict: false, allErrors: true }).compile(
  JSON.parse(readFileSync(join(__dirname, '../../../../../../docs/specs/schemas/doctor-report-v1.schema.json'), 'utf8')),
);

function queryDataset(name = 'top_customers', sql = SQL, keys = ['main']) {
  const d: any = dataset(name, 'placeholder', [plainField('customer_id', 'customer_id', 'integer'), plainField('name'), plainField('total', 'total', 'numeric')], {
    primary_key: ['customer_id'],
  });
  setDatasetQuery(d, sql, keys);
  return d;
}

function fixture(sql = SQL, vary?: (input: DependencyInput) => void): DependencyInput {
  return doctorFixture((input) => {
    const def = input.model.semantic_model[0];
    def.datasets.push(queryDataset('top_customers', sql));
    def.relationships!.push(relationship('top_to_customers', 'top_customers', ['customer_id'], 'customers', ['customer_id']));
    def.metrics!.push(metric('Top total', 'SUM(top_customers.total)'));
    input.verifiedQueries = [...input.verifiedQueries, { id: QUERY_ID, status: 'active', sql: 'SELECT name, total FROM top_customers ORDER BY total DESC' }];
    vary?.(input);
  });
}

interface Script {
  /** Result columns of the zero-row run. */
  columns?: { name: string; dataType: string }[];
  /** Thrown by the zero-row run. */
  describeFault?: Error;
  openFault?: Error;
  /** Answer of a statement that reads rows (the key statements). */
  rows?: (sql: string) => unknown[][];
  /** What `listTableAccess` answers; null = the engine cannot tell. */
  access?: { schema: string; table: string }[] | null;
}

/** The discovery service the pipeline calls, over the same tables as the catalog reader. */
function discoveryOf(w: Warehouse, script: Script = {}) {
  const statements: string[] = [];
  const sessions = { opened: 0, closed: 0 };
  const client = fakeClient();
  const discovery = {
    ...client,
    listTables: jest.fn(async (_c: string, _d: string, schema: string) => ({
      data: [...w.tables.keys()].filter((k) => k.startsWith(`${schema.toLowerCase()}.`)).map((k) => ({ name: k.split('.')[1], schema, database: 'warehouse', type: 'TABLE' as const })),
    })),
    listTableAccess: jest.fn(async () => (script.access === undefined ? null : script.access)),
    openReadOnlySession: jest.fn(async () => {
      if (script.openFault) throw script.openFault;
      sessions.opened += 1;
      return {
        readOnlySession: true,
        describe: async (sql: string) => {
          statements.push(sql);
          if (script.describeFault) throw script.describeFault;
          return script.columns ?? RESULT;
        },
        query: async (sql: string) => {
          statements.push(sql);
          const rows = script.rows?.(sql) ?? [];
          return { columns: ['v'], rows, rowCount: rows.length, truncated: false };
        },
        close: async () => void (sessions.closed += 1),
      };
    }),
  };
  return { discovery, statements, sessions, client };
}

const inputsOf = (input: DependencyInput, over: Partial<DoctorInputs> = {}): DoctorInputs => ({
  ontology: { id: ONTOLOGY.id, status: 'ready', sourceModelHash: 'older' },
  semanticModel: { id: 'model-1', modelVersion: 1, model: input.model, sources: ONE_SOURCE },
  dialect: 'postgresql',
  conceptMappings: [],
  dependencyConcepts: input.conceptMappings,
  projectionStale: false,
  valueIndexStats: [],
  verifiedQueries: input.verifiedQueries.map((q) => ({ ...q, hasValidationError: false, updatedAt: new Date('2026-12-01T00:00:00.000Z') })),
  elements: [],
  ...over,
});

interface Setup {
  input?: DependencyInput;
  script?: Script;
  warehouse?: (w: Warehouse) => void;
  inputs?: Partial<DoctorInputs>;
  settings?: (s: DoctorRunContext['settings']) => void;
}

function setup({ input = fixture(), script, warehouse, inputs = {}, settings }: Setup = {}) {
  const w = warehouseOf(input, warehouse);
  const { reader } = catalogReader(w);
  const d = discoveryOf(w, script);
  const store = { lastFull: null as unknown };
  const loader = { load: async () => inputsOf(input, inputs), loadLastFullRun: async () => store.lastFull };
  const pipeline = new DoctorPipeline(loader as never, reader, d.discovery as never, {} as never, {} as never);

  async function check(tier: 'quick' | 'full' = 'quick', trigger: DoctorTrigger = 'manual') {
    const all = structuredClone(DEFAULT_ONTOLOGY_DOCTOR_SETTINGS);
    settings?.(all);
    const ctx = pipeline.createContext({
      run: { id: tier === 'full' ? '33333333-3333-4333-8333-333333333333' : '22222222-2222-4222-8222-222222222222', tier, ontologyId: ONTOLOGY.id, trigger },
      settings: all,
      signal: new AbortController().signal,
      startedAt: new Date(),
      progress: async () => undefined,
    });
    for (const stage of pipeline.stagesOf(tier)) await stage.run(ctx);
    ctx.gate?.close();
    await pipeline.takeOverFullResults(ctx);
    const prepared = prepareFindings({
      findings: ctx.findings,
      firstSeen: new Map(),
      now: new Date(AT),
      treatment: { index: ctx.source!.index, connection: { dbType: 'postgresql' } },
    });
    const layers = [...ctx.layers.values()];
    const judged = judgeRun(layers, prepared);
    if (tier === 'full') {
      store.lastFull = { run: { id: ctx.run.id, modelHash: ctx.source!.modelHash, startedAt: new Date(AT), finishedAt: new Date(AT) }, findings: prepared.map((f) => ({ ...f })) };
    }
    return { prepared, layers, judged, ctx };
  }
  return { ...d, w, check, input };
}

const of = (findings: readonly PreparedFinding[], code: DoctorFindingCode) => findings.filter((f) => f.code === code);
const queryCodes = (findings: readonly PreparedFinding[]) => [...new Set(findings.map((f) => f.code).filter((c) => c.startsWith('query_')))].sort();
const keys = (refs: readonly { key: string }[]) => refs.map((r) => r.key).sort();

function exported(prepared: PreparedFinding[], judged: ReturnType<typeof judgeRun>, tier: 'quick' | 'full' = 'quick') {
  const findings = prepared.map(
    (f, n): DoctorFinding => ({
      ...f,
      id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
      firstSeenAt: f.firstSeenAt.toISOString(),
      carriedFromRunId: f.carriedFromRunId ?? null,
      carriedFromCheckedAt: f.carriedFromCheckedAt?.toISOString() ?? null,
      acknowledged: null,
    }),
  );
  const run = { id: '22222222-2222-4222-8222-222222222222', tier, trigger: 'manual', finishedAt: AT, durationMs: 4200, ...judged } as DoctorReportRun;
  const out = toReportJson(run, findings, ONTOLOGY);
  const text = toReportMarkdown(run, findings, ONTOLOGY);
  const valid = validate(JSON.parse(JSON.stringify(out)));
  return { out, text, problems: valid ? [] : validate.errors };
}

describe('Ontology Doctor: datasets from a query (#675)', () => {
  let logged: string[];
  beforeEach(() => {
    logged = [];
    for (const level of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation(((...args: unknown[]) => void logged.push(args.map(String).join(' '))) as never);
    }
  });
  afterEach(() => jest.restoreAllMocks());

  describe('the quick check-up', () => {
    it('a healthy query dataset raises nothing: one zero-row statement in a read-only session, closed', async () => {
      const s = setup();
      const { prepared, layers } = await s.check();

      expect(queryCodes(prepared)).toEqual([]);
      expect(of(prepared, 'table_unreadable')).toEqual([]);
      // Its verified query is not reported as failing because the warehouse has no table of the dataset's name
      expect(of(prepared, 'verified_query_will_fail')).toEqual([]);
      const warehouse = layers.find((l) => l.layer === 'warehouse')!;
      expect(warehouse.status).toBe('ok');
      // The query dataset is not reported as a dataset without a table
      expect(warehouse.notes ?? []).not.toEqual(expect.arrayContaining([expect.stringMatching(/^dataset_without_table/)]));
      expect(s.statements).toHaveLength(1);
      expect(s.statements[0]).toMatch(/LIMIT 0$/);
      expect(() => validateReadOnly(s.statements[0], { dialect: 'postgresql' })).not.toThrow();
      expect(s.discovery.openReadOnlySession).toHaveBeenCalledWith('connection-1', 'warehouse', { statementTimeoutMs: 30_000 });
      expect(s.sessions).toEqual({ opened: 1, closed: 1 });
    });

    it.each([
      ['a statement that writes', `DELETE FROM crm.customers WHERE name = '${MARKER}'`],
      ['a write after a read', `SELECT customer_id, name, 1 AS total FROM crm.customers WHERE name <> '${MARKER}'; DROP TABLE crm.customers`],
      ['a row lock', `SELECT customer_id, name, 1 AS total FROM crm.customers WHERE name <> '${MARKER}' FOR UPDATE`],
    ])('%s is breaking, and nothing reaches the warehouse', async (_what, sql) => {
      const s = setup({ input: fixture(sql) });
      const { prepared, judged } = await s.check();

      const [finding, ...rest] = of(prepared, 'query_not_read_only');
      expect(rest).toEqual([]);
      expect(finding).toMatchObject({ severity: 'breaking', layer: 'semantic_model', subject: { kind: 'dataset', key: 'top_customers' } });
      expect(finding.evidence.reason).toEqual(expect.stringMatching(/^[a-z_]+$/));
      expect(finding.treatment).toMatchObject({ action: 'edit_query', params: { dataset: 'top_customers' } });
      expect(keys(finding.affects.relationships)).toEqual(['top_to_customers']);
      expect(keys(finding.affects.metrics)).toEqual(['Top total']);
      expect(keys(finding.affects.verifiedQueries)).toEqual([QUERY_ID]);
      expect(judged.verdict).toBe('needs_treatment');
      // Zero statements, zero sessions, and not even a listing for it
      expect(s.discovery.openReadOnlySession).not.toHaveBeenCalled();
      expect(s.discovery.listTables).not.toHaveBeenCalled();
      expect(s.discovery.listTableAccess).not.toHaveBeenCalled();
      expect(s.statements).toEqual([]);
    });

    it('a table the model has no source for is breaking with its own reason', async () => {
      const s = setup({ input: fixture(`SELECT id AS customer_id, name, 1 AS total FROM other_db.crm.customers WHERE name <> '${MARKER}'`) });
      const { prepared } = await s.check();
      const found = [...of(prepared, 'query_not_read_only'), ...of(prepared, 'query_table_removed'), ...of(prepared, 'query_dry_run_failed')];
      expect(found.length).toBeGreaterThan(0);
      expect(found.every((f) => f.severity === 'breaking' && f.subject.key === 'top_customers')).toBe(true);
    });

    it('a table the query reads is gone: breaking, naming dataset and table; the failed run and the dependents are folded under it', async () => {
      const s = setup({
        warehouse: (w) => w.tables.delete('sales.orders'),
        script: { describeFault: engineError(`relation "sales.orders" does not exist near ${MARKER}`, '42P01'), access: [{ schema: 'crm', table: 'customers' }] },
      });
      const { prepared, judged } = await s.check();

      // The table is a dataset's own: the table finding is the root, and names the query dataset
      const [table] = of(prepared, 'table_removed');
      expect(table.evidence.queryDatasets).toEqual(['top_customers']);
      expect(keys(table.affects.relationships)).toEqual(expect.arrayContaining(['top_to_customers', 'orders_to_customers']));
      expect(keys(table.affects.metrics)).toEqual(expect.arrayContaining(['Top total']));
      const [removed] = of(prepared, 'query_table_removed');
      expect(removed).toMatchObject({
        severity: 'breaking',
        layer: 'warehouse',
        subject: { kind: 'dataset', key: 'top_customers' },
        evidence: { tables: ['sales.orders'], count: 1, existenceConfirmed: true },
        causedBy: table.fingerprint,
      });
      const [failed] = of(prepared, 'query_dry_run_failed');
      expect(failed).toMatchObject({ severity: 'breaking', evidence: { reason: 'query_table_missing', engineCode: '42P01' }, causedBy: table.fingerprint });
      expect(judged.verdict).toBe('needs_treatment');
    });

    it('a table only the query reads is gone: the query finding is the root', async () => {
      const input = fixture(`SELECT a.customer_id, a.name, a.total FROM crm.archive a WHERE a.name <> '${MARKER}'`);
      const s = setup({ input, script: { describeFault: engineError('relation does not exist', '42P01') } });
      const { prepared } = await s.check();

      const [removed] = of(prepared, 'query_table_removed');
      expect(removed).toMatchObject({ causedBy: null, evidence: { tables: ['crm.archive'], existenceConfirmed: false } });
      expect(removed.treatment).toMatchObject({ action: 'edit_query', params: { dataset: 'top_customers' } });
      expect(of(prepared, 'query_dry_run_failed')[0].causedBy).toBe(removed.fingerprint);
      expect(of(prepared, 'table_removed')).toEqual([]);
    });

    it('a column of a table it reads is gone and the query no longer runs: the column finding names the dataset and explains it', async () => {
      const s = setup({
        warehouse: (w) => dropColumn(w, 'sales.orders', 'amount'),
        script: { describeFault: engineError(`column o.amount does not exist near ${MARKER}`, '42703') },
      });
      const { prepared } = await s.check();

      const [column] = of(prepared, 'column_removed');
      expect(column.subject.key).toBe('orders.amount');
      expect(column.evidence.queryDatasets).toEqual(['top_customers']);
      expect(keys(column.affects.metrics)).toEqual(expect.arrayContaining(['Top total']));
      expect(of(prepared, 'query_dry_run_failed')[0]).toMatchObject({ evidence: { reason: 'query_column_missing', engineCode: '42703' }, causedBy: column.fingerprint });
    });

    it('the result lost a column a field reads: breaking, with the likely new name', async () => {
      const s = setup({ script: { columns: [RESULT[0], RESULT[1], { name: 'revenue', dataType: 'numeric' }] } });
      const { prepared, judged } = await s.check();

      const [missing] = of(prepared, 'query_column_missing');
      expect(missing).toMatchObject({
        severity: 'breaking',
        layer: 'semantic_model',
        subject: { kind: 'column', key: 'top_customers.total', dataset: 'top_customers', field: 'total' },
        evidence: { fields: ['top_customers.total'], storedType: 'numeric', renameCandidates: ['revenue'] },
      });
      expect(missing.treatment).toMatchObject({ action: 'remap_field', params: { dataset: 'top_customers', field: 'total', toColumn: 'revenue' } });
      expect(missing.treatment.alternatives).toEqual([{ action: 'edit_query', params: { dataset: 'top_customers' } }]);
      expect(keys(missing.affects.metrics)).toEqual(['Top total']);
      // The candidate is not also reported as a new column
      expect(of(prepared, 'query_new_column')).toEqual([]);
      expect(judged.verdict).toBe('needs_treatment');
    });

    it('a changed type is rated as for a table, and a new column is information', async () => {
      const s = setup({ script: { columns: [{ name: 'customer_id', dataType: 'bigint' }, RESULT[1], { name: 'total', dataType: 'text' }, { name: 'city', dataType: 'text' }] } });
      const { prepared } = await s.check();

      const changed = of(prepared, 'query_column_type_changed');
      expect(changed.map((f) => [f.subject.key, f.severity, f.evidence.change]).sort()).toEqual([
        ['top_customers.customer_id', 'info', 'compatible'],
        ['top_customers.total', 'breaking', 'breaking'],
      ]);
      expect(of(prepared, 'query_new_column')[0]).toMatchObject({ severity: 'info', evidence: { count: 1, columns: ['city'] } });
    });

    it.each([
      ['a timeout', { describeFault: engineError('canceling statement due to statement timeout', '57014') }, 'timeout'],
      ['a missing grant', { describeFault: engineError('permission denied for table orders', '42501') }, 'permission_denied'],
      ['a connection that does not open', { openFault: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }) }, 'connection_unavailable'],
    ] as [string, Script, string][])('%s is inconclusive, never healthy', async (_what, script, reason) => {
      const s = setup({ script });
      const { prepared, judged } = await s.check();

      const [finding] = of(prepared, 'query_dry_run_inconclusive');
      expect(finding).toMatchObject({ severity: 'inconclusive', layer: 'warehouse', subject: { key: 'top_customers' }, evidence: { reason } });
      expect(judged.verdict).toBe('needs_attention');
      if (reason === 'permission_denied') {
        // The grant names every table the query reads
        expect(finding.treatment.action).toBe('grant_read_access');
        expect(finding.treatment.params.tables).toEqual(['crm.customers', 'sales.orders']);
        expect(finding.treatment.params.statement).toContain('GRANT SELECT ON "crm"."customers" TO <role>;');
        expect(finding.treatment.params.statement).toContain('GRANT SELECT ON "sales"."orders" TO <role>;');
      }
    });

    it('more query datasets than the limit: the rest is not checked, and the run says so', async () => {
      const input = fixture(SQL, (i) => void i.model.semantic_model[0].datasets.push(queryDataset('second_query')));
      const s = setup({ input, settings: (all) => void (all.quick.maxQueryDatasets = 1) });
      const { prepared, judged } = await s.check();

      expect(s.statements).toHaveLength(1);
      expect(of(prepared, 'examination_incomplete')[0]).toMatchObject({ layer: 'warehouse', evidence: { notChecked: 1, reason: 'over_limit' } });
      expect(judged.verdict).toBe('needs_attention');
    });

    it('a check-up after a model change examines the query dataset (#675, triggers)', async () => {
      const s = setup({ input: fixture(`UPDATE crm.customers SET name = '${MARKER}'`) });
      const { prepared, ctx } = await s.check('quick', 'model_change');
      expect(ctx.run.trigger).toBe('model_change');
      expect(of(prepared, 'query_not_read_only')).toHaveLength(1);
    });
  });

  describe('the full examination', () => {
    it('proves the key, the relationship and the metric of a query dataset for real, and dry-runs its verified query through the query', async () => {
      const s = setup();
      const { prepared, judged } = await s.check('full');

      expect(queryCodes(prepared)).toEqual([]);
      // Rows first: one sample of the dataset through its relation, to see that reading rows works
      expect(s.statements.filter((sql) => /\) AS "?knecta_relation"? LIMIT 1000$/.test(sql))).toHaveLength(1);
      // The key: duplicates and nulls, each one row at most, each through the validator
      const keyStatements = s.statements.filter((sql) => !/LIMIT (?:0|1000)$/.test(sql));
      expect(keyStatements).toHaveLength(2);
      for (const sql of s.statements) expect(() => validateReadOnly(sql, { dialect: 'postgresql' })).not.toThrow();
      // The proof read the dataset through its query: no "not supported yet"
      const reasons = prepared.filter((f) => f.subject.key === 'top_to_customers').map((f) => f.evidence.reason);
      expect(reasons).not.toContain('query_dataset_not_supported_yet');
      expect(s.discovery.runRelationshipProof.mock.calls.some(([, , request]: any[]) => JSON.stringify(request).includes('relation'))).toBe(true);
      expect(prepared.filter((f) => f.subject.key === 'Top total').map((f) => f.evidence.reason)).not.toContain('query_dataset_not_supported_yet');
      // Its verified query is dry-run with the checked query of the dataset in front (#674), and passes
      expect(prepared.filter((f) => f.subject.key === QUERY_ID)).toEqual([]);
      const wrapped = s.discovery.validateQuery.mock.calls.map(([, sql]: any[]) => String(sql)).filter((sql: string) => /top_customers ORDER BY total DESC$/.test(sql));
      expect(wrapped).toHaveLength(1);
      expect(wrapped[0]).toMatch(/^WITH top_customers AS \(/);
      expect(() => validateReadOnly(wrapped[0], { dialect: 'postgresql' })).not.toThrow();
      expect(prepared.map((f) => f.evidence.reason)).not.toContain('query_dataset_not_supported_yet');
      // The catalog comparison could not compare it (no table of that name); its dry run judged it, so no gap is left
      const queries = judged.layers.find((l) => l.layer === 'verified_queries')!;
      expect([queries.status, queries.notes ?? []]).toEqual(['ok', []]);
      expect((await s.check('quick')).judged.layers.find((l) => l.layer === 'verified_queries')).toMatchObject({ status: 'inconclusive', notes: ['queries_not_compared:1'] });
    });

    it.each([
      ['repeats', (sql: string) => (/HAVING/i.test(sql) ? [[1]] : []), 'key_not_unique'],
      ['has empty values', (sql: string) => (/IS NULL/i.test(sql) ? [[1]] : []), 'key_has_nulls'],
    ] as [string, (sql: string) => unknown[][], string][])('a primary key that %s is degraded', async (_what, rows, reason) => {
      const s = setup({ script: { rows } });
      const { prepared } = await s.check('full');

      const [key] = of(prepared, 'query_key_not_unique');
      expect(key).toMatchObject({ severity: 'degraded', layer: 'semantic_model', subject: { key: 'top_customers' }, evidence: { columns: ['customer_id'], reason } });
      expect(key.treatment).toMatchObject({ action: 'choose_key', params: { dataset: 'top_customers' } });
    });

    it('a function that writes is stopped by the read-only session: breaking, and a later quick check-up keeps it', async () => {
      const s = setup({
        script: {
          rows: () => {
            throw engineError(`cannot execute INSERT in a read-only transaction near ${MARKER}`, '25006');
          },
        },
      });
      const full = await s.check('full');

      const [refused] = of(full.prepared, 'query_not_read_only');
      expect(refused).toMatchObject({ severity: 'breaking', subject: { key: 'top_customers' }, evidence: { reason: 'write_refused' } });
      expect(full.judged.verdict).toBe('needs_treatment');

      const quick = await s.check('quick');
      const [kept] = of(quick.prepared, 'query_not_read_only');
      expect(kept).toMatchObject({ evidence: { reason: 'write_refused' }, carriedFromRunId: '33333333-3333-4333-8333-333333333333' });
      expect(quick.judged.verdict).toBe('needs_treatment');
    });

    it('a key check that cannot run is inconclusive', async () => {
      const s = setup({
        script: {
          rows: () => {
            throw engineError('canceling statement due to statement timeout', '57014');
          },
        },
      });
      const { prepared } = await s.check('full');
      expect(of(prepared, 'query_key_inconclusive')[0]).toMatchObject({ severity: 'inconclusive', evidence: { reason: 'timeout' } });
      expect(of(prepared, 'query_key_not_unique')).toEqual([]);
    });

    it('does not prove what a refused query breaks, and runs nothing for it', async () => {
      const s = setup({ input: fixture(`DELETE FROM crm.customers WHERE name = '${MARKER}'`) });
      const { prepared } = await s.check('full');

      expect(s.discovery.openReadOnlySession).not.toHaveBeenCalled();
      expect(prepared.filter((f) => f.subject.key === 'top_to_customers' && f.code.startsWith('relationship_proof'))).toEqual([]);
      expect(JSON.stringify(s.discovery.runRelationshipProof.mock.calls)).not.toContain(MARKER);
      expect(JSON.stringify([s.discovery.validateQuery.mock.calls, s.discovery.executeQuery.mock.calls])).not.toContain(MARKER);
    });
  });

  it('no finding, log line or export holds the query', async () => {
    const scripts: Setup[] = [
      {},
      { input: fixture(`DELETE FROM crm.customers WHERE name = '${MARKER}'`) },
      { warehouse: (w) => void w.tables.delete('sales.orders'), script: { describeFault: engineError(`relation missing near ${MARKER}: ${SQL}`, '42P01') } },
      { script: { describeFault: engineError(`syntax error near ${MARKER}: ${SQL}`, '42601') } },
      { script: { columns: [RESULT[0]] } },
      { script: { rows: () => [[MARKER]] } },
      {
        script: {
          rows: () => {
            throw engineError(`read-only transaction: ${SQL}`, '25006');
          },
        },
      },
    ];
    const seen = new Set<string>();
    for (const tier of ['quick', 'full'] as const) {
      for (const script of scripts) {
        const s = setup(script);
        const { prepared, judged, layers } = await s.check(tier);
        const { out, text, problems } = exported(prepared, judged, tier);
        expect(problems).toEqual([]);
        // Every finding the run raised is in the export, with its evidence whole
        expect(out.findings).toHaveLength(prepared.length);
        for (const f of prepared) {
          const at = out.findings.find((e) => e.fingerprint === f.fingerprint)!;
          expect({ code: f.code, evidence: at.evidence, treatment: at.treatment }).toEqual({ code: f.code, evidence: f.evidence, treatment: f.treatment });
          seen.add(f.code);
        }
        const everything = JSON.stringify([prepared, layers, judged, out]) + text + logged.join('\n');
        expect(everything).not.toContain(MARKER);
        expect(everything).not.toMatch(/SELECT c\.customer_id|DELETE FROM/);
      }
    }
    expect([...seen].filter((c) => c.startsWith('query_')).sort()).toEqual([
      'query_column_missing',
      'query_dry_run_failed',
      'query_key_not_unique',
      'query_not_read_only',
      'query_table_removed',
    ]);
  });

  describe('a query no check can run', () => {
    const read = (refusal: QueryDatasetRead['refusal']): QueryDatasetRead => ({
      dataset: 'top_customers',
      sourceKey: null,
      refusal,
      reads: [],
      missingTables: [],
      existenceConfirmed: false,
      dryRun: { status: 'not_run' },
    });
    const checked = (refusal: QueryDatasetRead['refusal']) => {
      const input = fixture();
      const index = buildDependencyIndex({ ...input, sources: ONE_SOURCE } as never);
      const out = runQueryDatasetChecks({ model: input.model, sources: ONE_SOURCE, reads: { datasets: [read(refusal)], overLimit: 0 }, index, renameSuggestion: true });
      return [...out.warehouse.findings, ...out.semanticModel.findings];
    };

    it.each([
      ['several_sources', 'query_dataset_not_supported_yet'],
      ['unsupported_engine', 'unsupported_engine'],
      ['source_unresolved', 'source_unresolved'],
    ] as const)('%s is inconclusive with the reason %s', (kind, reason) => {
      expect(checked({ kind, rules: [] })).toEqual([
        expect.objectContaining({ code: 'query_dry_run_inconclusive', severity: 'inconclusive', layer: 'warehouse', evidence: { reason } }),
      ]);
    });

    it('names the table, its connection and the column of an outcome that is about one (#676)', () => {
      const input = fixture();
      const index = buildDependencyIndex({ ...input, sources: ONE_SOURCE } as never);
      const across = (dryRun: QueryDatasetRead['dryRun']): QueryDatasetRead => ({
        ...read(null),
        sourceKeys: ['sales', 'ops'],
        reads: ['shop.orders', 'crm.accounts'],
        readSources: ['sales', 'ops'],
        existenceConfirmed: true,
        dryRun,
      });
      const evidenceOf = (dryRun: QueryDatasetRead['dryRun']) => {
        const out = runQueryDatasetChecks({ model: input.model, sources: ONE_SOURCE, reads: { datasets: [across(dryRun)], overLimit: 0 }, index, renameSuggestion: true });
        expect(out.semanticModel.findings).toEqual([]);
        expect(out.warehouse.findings).toHaveLength(1);
        return out.warehouse.findings[0];
      };
      const at = { sourceKey: 'ops', table: 'crm.accounts' };

      expect(evidenceOf({ status: 'inconclusive', reason: 'input_type_not_supported', input: { ...at, column: 'billing_period' } })).toMatchObject({
        code: 'query_dry_run_inconclusive',
        evidence: { reason: 'input_type_not_supported', tables: ['crm.accounts'], tableSources: ['ops'], sourceKey: 'ops', columns: ['billing_period'], sourceKeys: ['sales', 'ops'] },
      });
      // An outcome about the table as a whole names no column
      expect(evidenceOf({ status: 'inconclusive', reason: 'input_too_large', input: at }).evidence).toEqual({
        reason: 'input_too_large',
        tables: ['crm.accounts'],
        tableSources: ['ops'],
        sourceKey: 'ops',
        sourceKeys: ['sales', 'ops'],
      });
      expect(evidenceOf({ status: 'failed', reason: 'query_fails', input: { ...at, column: 'billing_period' } })).toMatchObject({
        code: 'query_dry_run_failed',
        evidence: { tables: ['crm.accounts'], tableSources: ['ops'], columns: ['billing_period'] },
      });
    });

    it('a statement that cannot be read is inconclusive, not a verdict', () => {
      expect(checked({ kind: 'unreadable', rules: ['not_parsed'] })).toEqual([
        expect.objectContaining({ code: 'query_unreadable', severity: 'inconclusive', layer: 'semantic_model', evidence: { reason: 'not_parsed' } }),
      ]);
    });

    it('the reasons of the authoring routes are held in lower case', () => {
      expect(doctorReason('QUERY_NOT_READ_ONLY')).toBe('query_not_read_only');
      expect(doctorReason('QUERY_DATASET_NOT_SUPPORTED_YET')).toBe('query_dataset_not_supported_yet');
      expect(doctorReason('join_empty')).toBe('join_empty');
      expect(doctorReason('parse_error: near x')).toBe('parse_error: near x');
    });
  });

  describe('what else reads the findings', () => {
    it('the dependency index knows the tables a query dataset reads, in both directions', () => {
      const input = fixture();
      const index = buildDependencyIndex({ ...input, sources: ONE_SOURCE } as never);
      expect(index.tablesOfQueryDataset('top_customers').map((t) => `${t.schema}.${t.table}`).sort()).toEqual(['crm.customers', 'sales.orders']);
      expect(index.queryDatasetsOfTable('sales.orders')).toEqual(['top_customers']);
      expect(index.queryDatasetsOfTable('finance.invoices')).toEqual([]);
      expect(keys(index.impactOfDataset('orders').metrics)).toContain('Top total');
      // Without sources nothing is a query dataset, as before
      expect(buildDependencyIndex(doctorFixture()).queryDatasetsOfTable('sales.orders')).toEqual([]);
    });

    it('the source changes guard is told the query dataset, its fields, its relationship and its metric', async () => {
      const s = setup({ input: fixture(`DELETE FROM crm.customers WHERE name = '${MARKER}'`) });
      const { prepared } = await s.check();
      const rows = prepared.filter((f) => f.severity === 'breaking');
      const prisma = {
        ontologyDoctorRun: { findFirst: jest.fn(async () => ({ id: 'run-1', createdAt: new Date(AT), finishedAt: new Date(AT) })) },
        ontologyDoctorFinding: { findMany: jest.fn(async () => rows) },
      };
      const read = new DoctorReadService(prisma as never, {} as never, {} as never);

      const open = (await read.openBreakingSubjects(ONTOLOGY.id))!;
      const listed = open.subjects.map((x) => `${x.kind} ${x.name}`);
      expect(listed).toEqual(expect.arrayContaining(['dataset top_customers', 'field top_customers.total', 'relationship top_to_customers', 'metric Top total']));
      expect(open.subjects.find((x) => x.kind === 'dataset' && x.name === 'top_customers')!.findingCode).toBe('query_not_read_only');
      expect(JSON.stringify(open)).not.toContain(MARKER);
      // A question that needs the dataset is matched; one about another dataset is not
      expect(matchBreakingSubjects(open.subjects, { datasets: ['top_customers'], fields: [], relationships: [], metrics: [] } as never).length).toBeGreaterThan(0);
      expect(matchBreakingSubjects(open.subjects, { datasets: ['invoices'], fields: [], relationships: [], metrics: [] } as never)).toEqual([]);
    });

    it('a removed table names the query datasets that read it to the guard', async () => {
      const s = setup({ warehouse: (w) => void w.tables.delete('sales.orders'), script: { describeFault: engineError('gone', '42P01') } });
      const { prepared } = await s.check();
      const prisma = {
        ontologyDoctorRun: { findFirst: jest.fn(async () => ({ id: 'run-1', createdAt: new Date(AT), finishedAt: new Date(AT) })) },
        ontologyDoctorFinding: { findMany: jest.fn(async () => of(prepared, 'table_removed')) },
      };
      const open = (await new DoctorReadService(prisma as never, {} as never, {} as never).openBreakingSubjects(ONTOLOGY.id))!;
      expect(open.subjects.map((x) => `${x.kind} ${x.name}`)).toEqual(expect.arrayContaining(['dataset orders', 'dataset top_customers']));
    });
  });
});
