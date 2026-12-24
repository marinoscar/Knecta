/**
 * #675 adversarial review: what breaks under a query dataset must be seen. The
 * stages of the real pipeline over the fixture ontology with one query
 * dataset; only the warehouse is scripted (harness as in query-datasets.spec.ts).
 * A test named "DEFECT: ..." states the behaviour that is wanted and fails today.
 */
import Ajv2020 from 'ajv/dist/2020';
import { Logger } from '@nestjs/common';
import { createHash } from 'crypto';
import { readFileSync } from 'fs';
import { join } from 'path';
import { DEFAULT_ONTOLOGY_DOCTOR_SETTINGS } from '../../../common/schemas/settings.schema';
import { validateReadOnly } from '../../../connections/drivers/read-only-sql';
import { setDatasetQuery } from '../../../semantic-models/sources/dataset-source';
import type { DependencyInput } from '../dependency-index';
import type { DoctorInputs } from '../doctor-inputs.service';
import { DoctorPipeline, quickDeadlineAt, type DoctorRunContext } from '../doctor-pipeline.service';
import { DoctorReadService } from '../doctor-read.service';
import { DoctorAlertService } from '../doctor-alert.service';
import { toReportJson, toReportMarkdown, type DoctorReportRun } from '../doctor-export';
import { FINDING_CATALOGUE, doctorSubject, type DoctorFinding, type DoctorFindingCode } from '../doctor.types';
import { findingCause, findingFingerprint } from '../fingerprint';
import { readQueryDatasets, statementLimitMs } from '../query-dataset-reader';
import type { DoctorTrigger } from '../doctor-run.types';
import { expectedPhysicalCounts } from '../checks/graph-checks';
import { hashSemanticModel } from '../../../semantic-models/utils/semantic-model-hash';
import { prepareFindings, type PreparedFinding } from '../prepare-findings';
import { judgeRun } from '../verdict';
import { dataset, doctorFixture, metric, plainField, relationship } from './doctor-fixture';
import { engineError, fakeClient, proofAnswer, timings } from './fake-examination';
import { catalogReader, dropColumn, setType, ONE_SOURCE, warehouseOf, type Warehouse } from './fake-warehouse';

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

const isDeclaredTarget = (to: any) =>
  ({ sales_regions: 'region_code', customers: 'customer_id', orders: 'order_id' })[String(to.table) as 'orders'] === to.columns[0] || !to.table;

/** The discovery service the pipeline calls, over the same tables as the catalog reader. */
function discoveryOf(w: Warehouse, script: Script = {}) {
  const statements: string[] = [];
  const sessions = { opened: 0, closed: 0 };
  // A clean join on the declared keys; every other column of a target matches nothing
  const client = fakeClient({
    runRelationshipProof: async (_c: string, _d: string, request: any) => ({
      data: proofAnswer(request, request.kind === 'containment' && !isDeclaredTarget(request.to) ? { matchedDistinct: 0 } : {}),
    }),
  });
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

const graphOf = (input: DependencyInput) => ({
  read: async () => ({ reachable: true, physical: expectedPhysicalCounts(input.model) ?? {}, business: { Concept: 0, ConceptRelationship: 0 } }),
});

const inputsOf = (input: DependencyInput, over: Partial<DoctorInputs> = {}): DoctorInputs => ({
  ontology: { id: ONTOLOGY.id, status: 'ready', sourceModelHash: hashSemanticModel(input.model) },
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
  const loader = {
    load: async () => inputsOf(input, inputs),
    loadLastFullRun: async () => store.lastFull,
    loadGraphState: async () => ({
      status: 'ready',
      sourceModelHash: hashSemanticModel(input.model),
      model: input.model,
      business: { Concept: 0, ConceptRelationship: 0 },
      projectionStale: false,
    }),
  };
  const pipeline = new DoctorPipeline(loader as never, reader, d.discovery as never, graphOf(input) as never, {} as never);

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

const CUSTOMERS = 'crm.customers';
const ORDERS = 'sales.orders';
const ACCESS_ALL = [
  { schema: 'crm', table: 'customers' },
  { schema: 'sales', table: 'orders' },
];
/** Reads only tables no dataset of the fixture has: what breaks is seen through the query alone. */
const ONLY_SQL = `SELECT a.customer_id, a.name, a.total FROM crm.archive a JOIN ops.ledger l ON l.id = a.customer_id WHERE a.name <> '${MARKER}'`;
const onlyWarehouse = (w: Warehouse) => {
  w.tables.set('crm.archive', []);
  w.tables.set('ops.ledger', []);
};

/** Without the verified query that names the query dataset, which a quick check-up cannot compare. */
const plain = (sql = SQL, vary?: (input: DependencyInput) => void) =>
  fixture(sql, (i) => {
    i.verifiedQueries = i.verifiedQueries.filter((q) => q.id !== QUERY_ID);
    vary?.(i);
  });

const rowsOf = (prepared: PreparedFinding[]) => ({
  ontologyDoctorRun: { findFirst: jest.fn(async () => ({ id: 'run-1', createdAt: new Date(AT), finishedAt: new Date(AT) })) },
  ontologyDoctorFinding: { findMany: jest.fn(async () => prepared.filter((f) => f.severity === 'breaking')) },
});
const guard = async (prepared: PreparedFinding[]) =>
  (await new DoctorReadService(rowsOf(prepared) as never, {} as never, {} as never).openBreakingSubjects(ONTOLOGY.id))!.subjects.map((x) => `${x.kind} ${x.name}`);

const lines = (prepared: readonly PreparedFinding[]) =>
  prepared.filter((f) => f.code.startsWith('query_')).map((f) => `${f.code} ${f.severity} ${f.subject.key}${f.causedBy ? ' (folded)' : ''}`).sort();

/** The breaking findings a person sees: not folded, not acknowledged. */
const openBreaking = (prepared: readonly PreparedFinding[], acked = new Set<string>()) =>
  prepared.filter((f) => f.severity === 'breaking' && !f.causedBy && !acked.has(f.fingerprint));

const result = (over: Record<string, string | null> = {}, extra: { name: string; dataType: string }[] = []) => [
  ...RESULT.filter((c) => over[c.name] !== null).map((c) => ({ name: c.name, dataType: over[c.name] ?? c.dataType })),
  ...extra,
];

describe('Ontology Doctor, query datasets: adversarial (#675)', () => {
  let logged: string[];
  beforeEach(() => {
    logged = [];
    for (const level of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation(((...args: unknown[]) => void logged.push(args.map(String).join(' '))) as never);
    }
  });
  afterEach(() => jest.restoreAllMocks());

  describe('the baseline of these tests', () => {
    it.each(['quick', 'full'] as const)('is healthy when nothing is broken (%s)', async (tier) => {
      const { prepared, judged } = await setup({ input: plain() }).check(tier);
      expect(prepared.filter((f) => f.severity !== 'info')).toEqual([]);
      expect(judged.verdict).toBe('healthy');
    });

    it('a verified query that names a query dataset is not compared, so the run is not healthy', async () => {
      const { judged, layers } = await setup().check();
      expect(layers.find((l) => l.layer === 'verified_queries')!.notes).toEqual(expect.arrayContaining([expect.stringMatching(/^queries_not_compared/)]));
      expect(judged.verdict).toBe('needs_attention');
    });
  });

  describe('every breakage is seen (quick check-up)', () => {
    const only = () => plain(ONLY_SQL);
    it.each<[string, () => Setup, string, string, string]>([
      ['a table only the query reads is dropped', () => ({ input: only(), warehouse: (w) => { onlyWarehouse(w); w.tables.delete('ops.ledger'); }, script: { describeFault: engineError('gone', '42P01') } }), 'query_table_removed', 'breaking', 'top_customers'],
      ['it is renamed', () => ({ input: only(), warehouse: (w) => { onlyWarehouse(w); w.tables.delete('ops.ledger'); w.tables.set('ops.ledger_v2', []); }, script: { describeFault: engineError('gone', '42P01') } }), 'query_table_removed', 'breaking', 'top_customers'],
      ['it is moved to another schema', () => ({ input: only(), warehouse: (w) => { onlyWarehouse(w); w.tables.delete('ops.ledger'); w.tables.set('archive.ledger', []); }, script: { describeFault: engineError('gone', '42P01') } }), 'query_table_removed', 'breaking', 'top_customers'],
      ['a column the query only reads is gone', () => ({ script: { describeFault: engineError('no column', '42703') } }), 'query_dry_run_failed', 'breaking', 'top_customers'],
      ['a function the query calls is dropped', () => ({ script: { describeFault: engineError('function f() does not exist', '42883') } }), 'query_dry_run_failed', 'breaking', 'top_customers'],
      ['a column it selects leaves the result', () => ({ script: { columns: result({ name: null }) } }), 'query_column_missing', 'breaking', 'top_customers.name'],
      ['a result type changes incompatibly', () => ({ script: { columns: result({ total: 'text' }) } }), 'query_column_type_changed', 'breaking', 'top_customers.total'],
    ])('%s', async (_what, make, code, severity, subject) => {
      const s = setup(make());
      const { prepared, judged } = await s.check();
      const [finding] = of(prepared, code as DoctorFindingCode);
      expect(finding).toMatchObject({ severity, subject: { key: subject } });
      expect(judged.verdict).toBe('needs_treatment');
      // Named to the guard of the Data Agent, with what stands on it
      const open = await guard(prepared);
      expect(open).toContain(code === 'query_column_missing' || code === 'query_column_type_changed' ? `field ${subject}` : 'dataset top_customers');
      // What depends on it is listed
      expect(finding.affects.fields.length + finding.affects.metrics.length + finding.affects.relationships.length).toBeGreaterThan(0);
    });

    it('a column added under SELECT * is information and no more', async () => {
      const s = setup({ input: plain(), script: { columns: result({}, [{ name: 'brand_new', dataType: 'text' }]) } });
      const { prepared, judged } = await s.check();
      expect(lines(prepared)).toEqual(['query_new_column info top_customers']);
      expect(judged.verdict).toBe('healthy');
      expect(await guard(prepared)).toEqual([]);
    });

    it('SELECT on a table the query reads is revoked: not "removed", inconclusive, with a grant', async () => {
      const s = setup({ input: only(), warehouse: onlyWarehouse, script: { access: [{ schema: 'crm', table: 'archive' }, { schema: 'ops', table: 'ledger' }], describeFault: engineError('permission denied', '42501') } });
      // Hidden from the listing, but the catalog still knows it
      s.discovery.listTables.mockResolvedValue({ data: [] });
      const { prepared, judged } = await s.check();
      expect(of(prepared, 'query_table_removed')).toEqual([]);
      expect(of(prepared, 'query_dry_run_inconclusive')[0].evidence.reason).toBe('permission_denied');
      expect(judged.verdict).toBe('needs_attention');
    });

    it('a failing listing and access read do not invent a removed table, nor a healthy one', async () => {
      const s = setup({ input: only(), warehouse: onlyWarehouse, script: { describeFault: engineError('x', '08006') } });
      s.discovery.listTableAccess.mockRejectedValue(new Error(MARKER));
      s.discovery.listTables.mockRejectedValue(new Error(MARKER));
      const { prepared, judged } = await s.check();
      expect(of(prepared, 'query_table_removed')).toEqual([]);
      expect(of(prepared, 'query_dry_run_inconclusive')).toHaveLength(1);
      expect(judged.verdict).toBe('needs_attention');
      expect(logged.join('\n') + JSON.stringify(prepared)).not.toContain(MARKER);
    });

    it.each<[string, unknown]>([
      ['a thrown string', `boom ${MARKER}`],
      ['a thrown object', { message: MARKER }],
      ['an error with no code', new Error(MARKER)],
      ['a Snowflake-like error', Object.assign(new Error(`SQL compilation error: Object '${MARKER}' does not exist`), { code: 2003 })],
    ])('%s from the zero-row run is never healthy and never copied', async (_what, fault) => {
      const s = setup({ input: plain(), script: { describeFault: fault as Error } });
      const { prepared, judged } = await s.check();
      expect(prepared.filter((f) => /^query_dry_run/.test(f.code))).toHaveLength(1);
      expect(judged.verdict).not.toBe('healthy');
      expect(JSON.stringify([prepared, judged]) + logged.join('\n')).not.toContain(MARKER);
    });

    it('an engine that tells no result types leaves a gap, not a healthy run', async () => {
      const s = setup({ input: plain(), script: { columns: RESULT.map((c) => ({ ...c, dataType: 'unknown' })) } });
      const { judged, layers } = await s.check();
      expect(layers.find((l) => l.layer === 'semantic_model')!.notes).toEqual(expect.arrayContaining([expect.stringMatching(/^types_not_compared:/)]));
      expect(judged.verdict).toBe('needs_attention');
    });

    it.each(['mysql', 'databricks', null])('on an engine of type %s nothing is sent and the run is not healthy', async (dbType) => {
      const s = setup({ input: plain(), inputs: { semanticModel: { id: 'model-1', modelVersion: 1, model: plain().model, sources: [{ ...ONE_SOURCE[0], dbType }] } } as never });
      const { judged, prepared } = await s.check();
      expect(s.statements).toEqual([]);
      expect(of(prepared, 'query_dry_run_inconclusive')).toHaveLength(1);
      expect(judged.verdict).not.toBe('healthy');
    });

    it('a dataset past the limit is not checked, and even a broken one there is not healthy', async () => {
      const input = plain(SQL, (i) => void i.model.semantic_model[0].datasets.push(queryDataset('late', `DELETE FROM crm.customers`)));
      const s = setup({ input, settings: (all) => void (all.quick.maxQueryDatasets = 1) });
      const { prepared, judged } = await s.check();
      expect(of(prepared, 'query_not_read_only')).toEqual([]);
      expect(judged.verdict).toBe('needs_attention');
    });

    it('a query nested beyond what the grammar reads does not end the check-up', async () => {
      const deep = `SELECT customer_id, name, 1 AS total FROM crm.customers WHERE ${'('.repeat(6000)}1=1${')'.repeat(6000)}`;
      const s = setup({ input: plain(deep) });
      const { judged, layers } = await s.check();
      expect(judged.verdict).not.toBe('healthy');
      expect(layers.length).toBeGreaterThan(3);
    });

    it.each(['The server does not support SSL connections', 'self-signed certificate in certificate chain'])(
      'DEFECT: a session that cannot open (%s) is inconclusive, not "the query no longer runs"',
      async (message) => {
        const s = setup({ input: plain(), script: { openFault: new Error(message) } });
        const { prepared } = await s.check();
        expect(lines(prepared)).toEqual(['query_dry_run_inconclusive inconclusive top_customers']);
      },
    );

    it('a statement that fails for one query dataset does not stop the others or the other checks', async () => {
      const input = plain(SQL, (i) => void i.model.semantic_model[0].datasets.push(queryDataset('second_query')));
      const s = setup({ input, warehouse: (w) => dropColumn(w, 'finance.invoices', 'total') });
      let n = 0;
      const open = s.discovery.openReadOnlySession.getMockImplementation()!;
      s.discovery.openReadOnlySession.mockImplementation(async () => {
        if (n++ === 0) throw Object.assign(new Error(MARKER), { code: 'ECONNRESET' });
        return open();
      });
      const { prepared } = await s.check();
      expect(of(prepared, 'query_dry_run_inconclusive')).toHaveLength(1);
      expect(of(prepared, 'column_removed').map((f) => f.subject.key)).toEqual(['invoices.total']);
    });
  });

  describe('every breakage is seen (full examination)', () => {
    it('a relationship over the query dataset that stops joining is reported', async () => {
      const s = setup({ input: plain() });
      s.discovery.runRelationshipProof.mockImplementation(async (_c: string, _d: string, request: any) => ({
        data: proofAnswer(request, JSON.stringify(request).includes('relation') ? { hit: false, matchedDistinct: 0, orphanRows: 1000 } : {}),
      }));
      const { prepared, judged } = await s.check('full');
      const failed = prepared.filter((f) => f.code === 'relationship_proof_failed' && f.subject.key === 'top_to_customers');
      expect(failed).toHaveLength(1);
      expect(judged.verdict).not.toBe('healthy');
    });

    it('a metric over the query dataset that fails at run time is reported', async () => {
      const s = setup({ input: plain() });
      const fail = async (...args: unknown[]) => {
        if (String(args[1]).includes('total') && String(args[1]).includes(MARKER)) throw engineError(`division by zero ${MARKER}`, '22012');
        return { data: { columns: ['v'], rows: [[1]], rowCount: 1, truncated: false }, timings };
      };
      s.discovery.executeQuery.mockImplementation(fail as never);
      const { prepared } = await s.check('full');
      expect(prepared.filter((f) => f.subject.key === 'Top total').map((f) => f.code)).toEqual(['metric_dry_run_failed']);
      expect(JSON.stringify(prepared) + logged.join('\n')).not.toContain(MARKER);
    });

    it('a runtime error of the key statement is inconclusive, so the run is not healthy', async () => {
      // Only the key statements: the sample of rows before them is read, so the error says nothing certain of the query
      const s = setup({ input: plain(), script: { rows: (sql) => { if (/HAVING COUNT|IS NULL/.test(sql)) throw engineError(`division by zero ${MARKER}`, '22012'); return []; } } });
      const { prepared, judged } = await s.check('full');
      expect(of(prepared, 'query_dry_run_failed')).toEqual([]);
      expect(of(prepared, 'query_key_inconclusive')[0].evidence.reason).toBe('query_fails');
      expect(judged.verdict).toBe('needs_attention');
    });

    it('a connection that goes away during the key proof is inconclusive', async () => {
      const s = setup({ input: plain(), script: { rows: () => { throw Object.assign(new Error('terminated'), { code: 'ECONNRESET' }); } } });
      const { prepared, judged } = await s.check('full');
      expect(of(prepared, 'query_key_inconclusive')).toHaveLength(1);
      expect(judged.verdict).toBe('needs_attention');
    });

    it('a dataset without a primary key says its key was not proven', async () => {
      const input = plain(SQL, (i) => void delete (i.model.semantic_model[0].datasets.find((d) => d.name === 'top_customers') as any).primary_key);
      const s = setup({ input });
      const { prepared, judged } = await s.check('full');
      expect(of(prepared, 'query_key_inconclusive')[0].evidence.reason).toBe('no_primary_key');
      expect(judged.verdict).not.toBe('healthy');
    });
  });

  describe('nothing is changed, and a broken model does not end the run', () => {
    it('neither tier changes the model, the verified queries or anything else it read', async () => {
      const input = fixture();
      const before = JSON.stringify(input);
      const s = setup({ input, warehouse: (w) => void w.tables.delete(ORDERS), script: { describeFault: engineError('x', '42P01') } });
      await s.check('quick');
      await s.check('full');
      expect(JSON.stringify(input)).toBe(before);
    });

    it.each<[string, (d: any) => void]>([
      ['no fields', (d) => void delete d.fields],
      ['a primary key that is not a list', (d) => void (d.primary_key = 'customer_id')],
      ['a field with no expression', (d) => void delete d.fields[0].expression],
      ['unreadable extensions', (d) => void (d.custom_extensions = [{ vendor_name: 'knecta', data: '{' }])],
    ])('a query dataset with %s: the run completes, the other checks run, never healthy', async (_what, damage) => {
      const input = plain(SQL, (i) => damage(i.model.semantic_model[0].datasets.find((d) => d.name === 'top_customers')));
      const s = setup({ input, warehouse: (w) => dropColumn(w, 'finance.invoices', 'total') });
      const { prepared, judged } = await s.check();
      expect(of(prepared, 'column_removed').map((f) => f.subject.key)).toContain('invoices.total');
      expect(judged.verdict).not.toBe('healthy');
    });
  });

  describe('a model with no query dataset', () => {
    // Recorded from the pipeline of the base commit (before #675), compared whole there
    it.each<[string, ((w: Warehouse) => void) | undefined, string[]]>([
      ['nothing broken', undefined, []],
      ['a column dropped', (w) => dropColumn(w, ORDERS, 'order_date'), ['column_removed breaking orders.order_date f7c1af9bee6e']],
      ['a table dropped', (w) => void w.tables.delete(CUSTOMERS), ['table_removed breaking warehouse.crm.customers 5f82977acdfc']],
      ['a type changed', (w) => setType(w, ORDERS, 'amount', 'text'), ['column_type_changed breaking orders.amount 0bbef59accd6']],
    ])('%s: the findings of before, and no session opened in a quick check-up', async (_what, warehouse, expected) => {
      for (const tier of ['quick', 'full'] as const) {
        const input = doctorFixture();
        input.sources = ONE_SOURCE;
        const s = setup({ input, warehouse });
        const { prepared } = await s.check(tier);
        expect(prepared.map((f) => `${f.code} ${f.severity} ${f.subject.key}${f.causedBy ? ' (folded)' : ''} ${f.fingerprint.slice(0, 12)}`).sort()).toEqual(expected);
        expect(s.statements).toEqual([]);
        if (tier === 'quick') expect(s.sessions.opened).toBe(0);
      }
    });
  });

  describe('identity, acknowledgements and alerts', () => {
    const dropped = (table: string) => ({
      input: plain(ONLY_SQL),
      warehouse: (w: Warehouse) => {
        onlyWarehouse(w);
        w.tables.delete(table);
      },
      script: { describeFault: engineError('gone', '42P01') },
    });

    it('the same breakage keeps its fingerprint across check-ups', async () => {
      const s = setup(dropped('ops.ledger'));
      const a = await s.check();
      const b = await s.check('full');
      for (const code of ['query_table_removed', 'query_dry_run_failed'] as const) {
        expect(of(b.prepared, code)[0].fingerprint).toBe(of(a.prepared, code)[0].fingerprint);
      }
    });

    it('DEFECT: another table gone under the same query dataset is another finding (new fingerprint)', async () => {
      const [ledger, archive] = await Promise.all([setup(dropped('ops.ledger')).check(), setup(dropped('crm.archive')).check()]);
      expect(of(archive.prepared, 'query_table_removed')[0].evidence.tables).toEqual(['crm.archive']);
      expect(of(archive.prepared, 'query_table_removed')[0].fingerprint).not.toBe(of(ledger.prepared, 'query_table_removed')[0].fingerprint);
    });

    it('DEFECT: an acknowledged removed table does not silence a second table that goes later', async () => {
      const first = await setup(dropped('ops.ledger')).check();
      const acked = new Set(first.prepared.filter((f) => f.severity === 'breaking').map((f) => f.fingerprint));
      const both = setup({
        ...dropped('ops.ledger'),
        warehouse: (w) => {
          onlyWarehouse(w);
          w.tables.delete('ops.ledger');
          w.tables.delete('crm.archive');
        },
      });
      const later = await both.check();
      expect(of(later.prepared, 'query_table_removed')[0].evidence.count).toBe(2);
      // What the run views, the guard of home and the alert go by
      expect(judgeRun(later.layers, later.prepared, (f) => acked.has(f)).verdict).toBe('needs_treatment');
    });

    it('DEFECT: a function dropped is not explained by an unrelated column removed from a table the query reads', async () => {
      // The query reads sales.orders, never its order_date column
      const s = setup({
        warehouse: (w) => dropColumn(w, ORDERS, 'order_date'),
        script: { describeFault: engineError('function net(numeric) does not exist', '42883') },
      });
      const { prepared } = await s.check();
      const [column] = of(prepared, 'column_removed');
      const [failed] = of(prepared, 'query_dry_run_failed');
      expect(column.subject.key).toBe('orders.order_date');
      expect(failed.evidence).toMatchObject({ reason: 'query_fails', engineCode: '42883' });
      // Folded under the column, acknowledging the column hides the failure: verdict, alert and list
      expect(failed.causedBy).toBeNull();
    });

    it('a fold never hides a failure from the verdict while its cause is open', async () => {
      const s = setup(dropped('ops.ledger'));
      const { prepared, judged } = await s.check();
      expect(openBreaking(prepared).map((f) => f.code)).toEqual(['query_table_removed']);
      expect(judged.verdict).toBe('needs_treatment');
    });

    it('a write refusal is kept while the model is the same, and dropped with a stale note once the model changes', async () => {
      const write = { rows: () => { throw engineError('read-only transaction', '25006'); } };
      const input = plain();
      const s = setup({ input, script: write });
      await s.check('full');
      expect(of((await s.check()).prepared, 'query_not_read_only')).toHaveLength(1);
      (input.model.semantic_model[0].datasets[0] as any).description = 'edited';
      const after = await s.check();
      expect(of(after.prepared, 'query_not_read_only')).toEqual([]);
      expect(after.layers.find((l) => l.layer === 'semantic_model')!.notes).toEqual(expect.arrayContaining([expect.stringMatching(/^full_results_stale/)]));
    });

    it('a repeating key and an unproven key are both kept by the next quick check-up', async () => {
      for (const script of [{ rows: () => [[1]] }, { rows: () => { throw engineError('timeout', '57014'); } }] as Script[]) {
        const s = setup({ input: plain(), script });
        const full = await s.check('full');
        const code = full.prepared.some((f) => f.code === 'query_key_not_unique') ? 'query_key_not_unique' : 'query_key_inconclusive';
        const quick = await s.check();
        expect(of(quick.prepared, code)[0]).toMatchObject({ fingerprint: of(full.prepared, code)[0].fingerprint, carriedFromRunId: expect.any(String) });
        expect(quick.judged.verdict).toBe('needs_attention');
      }
    });

    it('the alert names codes only, and only for what the run before did not have', async () => {
      const { prepared } = await setup(dropped('ops.ledger')).check();
      const notify = jest.fn(async () => undefined);
      const open = prepared.filter((f) => f.severity === 'breaking' && !f.causedBy);
      const announce = async (before: PreparedFinding[]) => {
        notify.mockClear();
        const prisma = {
          ontology: { findUnique: jest.fn(async () => ({ name: ONTOLOGY.name, doctorSchedule: { emailEnabled: true } })) },
          ontologyDoctorFinding: { findMany: jest.fn(async ({ where }: any) => (where.runId === 'run-1' ? before : open)) },
          ontologyDoctorRun: { findUniqueOrThrow: jest.fn(async () => ({ createdAt: new Date(AT) })), findFirst: jest.fn(async () => ({ id: 'run-1' })) },
          user: { findMany: jest.fn(async () => [{ id: 'u1' }]) },
        };
        const service = new DoctorAlertService(prisma as never, { inForce: async () => new Set() } as never, { getEnabledChannels: () => ['email'], notify } as never, { get: () => 'https://k' } as never);
        await service.announce({ id: 'run-2', ontologyId: ONTOLOGY.id, trigger: 'schedule' });
        return notify.mock.calls;
      };
      const calls = await announce([]);
      expect(JSON.stringify(calls)).toContain('query_table_removed');
      expect(JSON.stringify(calls) + logged.join('\n')).not.toMatch(new RegExp(`${MARKER}|SELECT|ops\\.ledger`));
      expect(await announce(open)).toEqual([]);
    });
  });

  describe('the guard of the Data Agent', () => {
    it.each<[string, Setup]>([
      ['a failing run', { script: { describeFault: engineError('x', '42601') } }],
      ['a write', { input: fixture(`DELETE FROM crm.customers`) }],
    ])('%s names the dataset and what stands on it', async (_what, make) => {
      const open = await guard((await setup(make).check()).prepared);
      expect(open).toEqual(expect.arrayContaining(['dataset top_customers', 'relationship top_to_customers', 'metric Top total']));
    });

    it.each<[string, Setup]>([
      ['a failing run', { script: { describeFault: engineError('x', '42601') } }],
      ['a write', { input: plain(`UPDATE crm.customers SET name = '${MARKER}'`) }],
      ['a missing column', { script: { columns: result({ total: null }) } }],
      ['a removed table', { warehouse: (w) => void w.tables.delete(ORDERS), script: { describeFault: engineError('x', '42P01') } }],
    ])('%s is named; the next healthy check-up names nothing', async (_what, make) => {
      const open = await guard((await setup(make).check()).prepared);
      expect(open.some((x) => x.includes('top_customers') || x === 'dataset orders')).toBe(true);
      expect(open.join()).not.toContain(MARKER);
      expect(await guard((await setup({ input: plain() }).check()).prepared)).toEqual([]);
    });

    it.each<[string, Script]>([
      ['a timeout', { describeFault: engineError('x', '57014') }],
      ['a missing grant', { describeFault: engineError('x', '42501') }],
      ['a connection down', { openFault: Object.assign(new Error('x'), { code: 'ECONNREFUSED' }) }],
    ])('%s is not named', async (_what, script) => {
      expect(await guard((await setup({ input: plain(), script }).check()).prepared)).toEqual([]);
    });
  });

  describe('read-only: hostile stored texts', () => {
    const BASE = 'SELECT c.customer_id, c.name, 1 AS total FROM crm.customers c';
    const WRAP = /^SELECT \* FROM \(\n[\s\S]*\n\) AS "?knecta_relation"? LIMIT 0$/;
    it.each([
      `${BASE}) x; DROP TABLE crm.customers; --`,
      `${BASE}) AS knecta_relation; DELETE FROM crm.customers; SELECT * FROM (${BASE}`,
      `${BASE}) AS knecta_relation, (SELECT 1`,
      `${BASE} -- ) AS knecta_relation`,
      `${BASE} --`,
      `${BASE} /* ) ; DROP TABLE crm.customers; */`,
      `${BASE} /* /* */ ; DROP TABLE crm.customers; -- */`,
      `${BASE} WHERE c.name = $$) ; DROP TABLE crm.customers; $$`,
      `${BASE} WHERE c.name = E'\\'; DROP TABLE crm.customers; --'`,
      `${BASE} WHERE c.name = 'a\\'; DROP TABLE crm.customers; --'`,
      `WITH knecta_relation AS (${BASE}) SELECT * FROM knecta_relation`,
      `WITH d AS (DELETE FROM crm.customers RETURNING *) SELECT customer_id, name, 1 AS total FROM d`,
      `WITH d AS (UPDATE crm.customers SET name = 'x' RETURNING *) SELECT * FROM d`,
      `WITH d AS (INSERT INTO crm.customers DEFAULT VALUES RETURNING *) SELECT * FROM d`,
      `${BASE} FOR UPDATE`,
      `${BASE} FOR SHARE`,
      `${BASE} FOR NO KEY UPDATE`,
      `${BASE} FOR KEY SHARE`,
      `SELECT c.customer_id INTO crm.copy FROM crm.customers c`,
      `${BASE}; SET default_transaction_read_only = off`,
      `SELECT set_config('default_transaction_read_only', 'off', false) AS name, c.customer_id, 1 AS total FROM crm.customers c`,
      `${BASE};`,
      `(${BASE})`,
      `COPY crm.customers TO '/tmp/x'`,
      `TRUNCATE crm.customers`,
      '',
      '   ',
      '-- nothing',
    ])('%j: every statement is one read-only wrapper, or nothing is sent', async (sql) => {
      for (const tier of ['quick', 'full'] as const) {
        const s = setup({ input: plain(sql) });
        const { judged, prepared } = await s.check(tier);
        for (const statement of s.statements) {
          expect(() => validateReadOnly(statement, { dialect: 'postgresql' })).not.toThrow();
        }
        // Either the text was run as a plain select inside its wrapper, or nothing was sent and it is reported
        if (s.statements.length === 0) expect(judged.verdict).not.toBe('healthy');
        else expect(s.statements[0]).toMatch(WRAP);
        if (of(prepared, 'query_not_read_only').length > 0) expect(s.statements).toEqual([]);
      }
    });
  });

  describe('no query text, value or message leaves', () => {
    it('the export drops what is not allowed, whatever a finding holds', async () => {
      const { prepared, judged } = await setup({ input: plain(), script: { columns: result({ total: null }) } }).check();
      const hostile = prepared.map((f) => ({
        ...f,
        evidence: { ...f.evidence, sql: MARKER, query: MARKER, message: MARKER, values: [MARKER], reason: `${MARKER} happened`, engineCode: MARKER, rules: [MARKER, 'writes_data'] },
        treatment: { ...f.treatment, params: { ...f.treatment.params, sql: MARKER, query: MARKER } },
      })) as PreparedFinding[];
      const { out, text, problems } = exported(hostile, judged);
      expect(problems).toEqual([]);
      expect(JSON.stringify(out) + text).not.toContain(MARKER);
    });

    it('every reason a query finding can carry has a sentence and is exported', async () => {
      const reasons = [
        'not_a_select', 'multiple_statements', 'writes_data', 'locks_rows', 'not_parsed', 'query_too_long', 'query_table_not_in_model', 'query_not_read_only',
        'write_refused', 'query_dataset_not_supported_yet', 'unsupported_engine', 'source_unresolved', 'connection_unavailable', 'timeout', 'permission_denied',
        'not_supported', 'query_fails', 'query_column_missing', 'query_table_missing', 'connection_failed', 'no_primary_key', 'key_not_unique', 'key_has_nulls',
        'fails_on_rows', 'time_limit',
      ];
      const serverText = readFileSync(join(__dirname, '../finding-text.ts'), 'utf8');
      const { prepared, judged } = await setup({ input: plain(), script: { describeFault: engineError('x', '42601') } }).check();
      const [template] = of(prepared, 'query_dry_run_failed');
      for (const reason of reasons) {
        // `key_not_unique` is the default sentence of its code
        expect({ reason, sentence: reason === 'key_not_unique' || new RegExp(`\\b${reason}\\b`).test(serverText) }).toEqual({ reason, sentence: true });
        const { out, problems } = exported([{ ...template, evidence: { reason } }], judged);
        expect({ reason, exported: out.findings[0].evidence.reason, problems }).toEqual({ reason, exported: reason, problems: [] });
      }
    });

    it('the CLI has a sentence for every finding code', () => {
      const cli = readFileSync(join(__dirname, '../../../../../../tools/app/src/commands/doctor.ts'), 'utf8');
      const table = cli.slice(cli.indexOf('const CODE_SENTENCES'), cli.indexOf('};', cli.indexOf('const CODE_SENTENCES')));
      const codes = [...table.matchAll(/^\s+([a-z_]+):/gm)].map((m) => m[1]).sort();
      expect(codes).toEqual(Object.keys(FINDING_CATALOGUE).sort());
    });
  });

  describe('the fixes of the review', () => {
    const only = () => plain(ONLY_SQL);
    const sample = (fault: () => never) => ({ rows: (sql: string) => (/LIMIT 1000$/.test(sql) ? fault() : []) });

    describe('identity (defect 1)', () => {
      it('a finding without a cause has the fingerprint it always had, and a cause makes another one', () => {
        const subject = doctorSubject.dataset('top_customers');
        const plainHash = createHash('sha256').update('query_dry_run_failed|dataset:top_customers').digest('hex');
        expect(findingFingerprint({ code: 'query_dry_run_failed', subject })).toBe(plainHash);
        expect(findingFingerprint({ code: 'query_dry_run_failed', subject: { ...subject, cause: '' } })).toBe(plainHash);
        const withCause = findingFingerprint({ code: 'query_dry_run_failed', subject: doctorSubject.queryDataset('top_customers', findingCause(['query_fails', '42883'])) });
        expect(withCause).not.toBe(plainHash);
        expect(withCause).toBe(createHash('sha256').update('query_dry_run_failed|dataset:top_customers|42883,query_fails').digest('hex'));
      });

      it('a cause holds codes and a digest of names: never a message, whatever the order or the case', () => {
        expect(findingCause(['query_fails', `syntax error at or near "${MARKER}"`, null, undefined, 42883])).toBe('42883,query_fails');
        expect(findingCause([], ['ops.Ledger', 'crm.archive'])).toBe(findingCause([], ['CRM.archive', 'ops.ledger', 'ops.ledger']));
        expect(findingCause([], ['ops.ledger'])).not.toBe(findingCause([], ['ops.ledger', 'crm.archive']));
        expect(findingCause([], [MARKER])).not.toContain(MARKER);
        expect(findingCause([null, ''], [])).toBeUndefined();
      });

      it('another failure of the same query is another finding; the same failure keeps its identity', async () => {
        const run = async (code: string) => of((await setup({ input: plain(), script: { describeFault: engineError(MARKER, code) } }).check()).prepared, 'query_dry_run_failed')[0];
        const [syntax, again, fn] = [await run('42601'), await run('42601'), await run('42883')];
        expect(again.fingerprint).toBe(syntax.fingerprint);
        expect(fn.fingerprint).not.toBe(syntax.fingerprint);
        expect(JSON.stringify([syntax, fn])).not.toContain(MARKER);
      });

      it('an acknowledged failure does not silence another failure that comes later', async () => {
        const first = await setup({ input: plain(), script: { describeFault: engineError('x', '42601') } }).check();
        const acked = new Set(first.prepared.filter((f) => f.severity === 'breaking').map((f) => f.fingerprint));
        expect(judgeRun(first.layers, first.prepared, (f) => acked.has(f)).verdict).not.toBe('needs_treatment');
        const later = await setup({ input: plain(), script: { describeFault: engineError('x', '42883') } }).check();
        expect(judgeRun(later.layers, later.prepared, (f) => acked.has(f)).verdict).toBe('needs_treatment');
      });

      it('another rule that refuses the stored query is another finding', async () => {
        const run = async (sql: string) => of((await setup({ input: plain(sql) }).check()).prepared, 'query_not_read_only')[0];
        const [write, lock] = [await run('DELETE FROM crm.customers'), await run('SELECT c.customer_id, c.name, 1 AS total FROM crm.customers c FOR UPDATE')];
        expect(write.fingerprint).not.toBe(lock.fingerprint);
        expect((await run('DELETE FROM crm.customers')).fingerprint).toBe(write.fingerprint);
      });

      it('the restored table leaves a finding for the one still gone, which is not the acknowledged pair', async () => {
        const both = await setup({ input: only(), warehouse: (w) => void w.tables.set('unused.x', []), script: { describeFault: engineError('gone', '42P01') } }).check();
        const one = await setup({ input: only(), warehouse: (w) => void w.tables.set('crm.archive', []), script: { describeFault: engineError('gone', '42P01') } }).check();
        const [pair] = of(both.prepared, 'query_table_removed');
        const [single] = of(one.prepared, 'query_table_removed');
        expect([pair.evidence.count, single.evidence.tables]).toEqual([2, ['ops.ledger']]);
        expect(single.fingerprint).not.toBe(pair.fingerprint);
        // The subject is still the dataset: the guard and the pages name it as before
        expect([pair.subject.key, pair.subject.kind]).toEqual(['top_customers', 'dataset']);
      });
    });

    describe('folding under a removed column (defect 2)', () => {
      const missingColumn = { describeFault: engineError('no column', '42703') };

      it('the query names the removed column of that table and fails for a missing column: folded', async () => {
        const s = setup({ warehouse: (w) => dropColumn(w, ORDERS, 'amount'), script: missingColumn });
        const { prepared } = await s.check();
        const [column] = of(prepared, 'column_removed');
        const [failed] = of(prepared, 'query_dry_run_failed');
        expect(column.evidence.queryDatasets).toEqual(['top_customers']);
        expect(failed.causedBy).toBe(column.fingerprint);
      });

      it('the query fails for a missing column, but does not name the one that was removed: not folded, not listed', async () => {
        const s = setup({ warehouse: (w) => dropColumn(w, ORDERS, 'order_date'), script: missingColumn });
        const { prepared, judged } = await s.check();
        const [column] = of(prepared, 'column_removed');
        expect(column.evidence.queryDatasets).toBeUndefined();
        expect(of(prepared, 'query_dry_run_failed')[0].causedBy).toBeNull();
        expect(judged.verdict).toBe('needs_treatment');
      });

      it('a column the query does not tie to a table (unqualified, in a join) is not known: not folded', async () => {
        const sql = `SELECT c.customer_id, c.name, SUM(amount) AS total FROM crm.customers c JOIN sales.orders o ON o.customer_id = c.customer_id GROUP BY c.customer_id, c.name`;
        const s = setup({ input: fixture(sql), warehouse: (w) => dropColumn(w, ORDERS, 'amount'), script: missingColumn });
        const { prepared } = await s.check();
        expect(of(prepared, 'column_removed')[0].evidence.queryDatasets).toBeUndefined();
        expect(of(prepared, 'query_dry_run_failed')[0].causedBy).toBeNull();
      });

      it('acknowledging the unrelated column leaves the failing query open', async () => {
        const s = setup({ warehouse: (w) => dropColumn(w, ORDERS, 'order_date'), script: { describeFault: engineError('x', '42883') } });
        const { prepared, layers } = await s.check();
        const acked = new Set(of(prepared, 'column_removed').map((f) => f.fingerprint));
        expect(judgeRun(layers, prepared, (f) => acked.has(f)).verdict).toBe('needs_treatment');
        expect(openBreaking(prepared, acked).map((f) => f.code)).toContain('query_dry_run_failed');
      });

      it('a removed table still explains the query that reads it, and only that query', async () => {
        const input = fixture(SQL, (i) => void i.model.semantic_model[0].datasets.push(queryDataset('archive_only', `SELECT a.customer_id, a.name, a.total FROM crm.archive a`)));
        const s = setup({ input, warehouse: (w) => { w.tables.set('crm.archive', []); w.tables.delete(ORDERS); }, script: { describeFault: engineError('x', '42P01') } });
        const { prepared } = await s.check();
        const [table] = of(prepared, 'table_removed');
        expect(table.evidence.queryDatasets).toEqual(['top_customers']);
        const failed = of(prepared, 'query_dry_run_failed');
        expect(failed.find((f) => f.subject.key === 'top_customers')!.causedBy).toBe(table.fingerprint);
        expect(failed.find((f) => f.subject.key === 'archive_only')!.causedBy).toBeNull();
      });
    });

    describe('a query that hangs (defect 3)', () => {
      const hang = () => new Promise<never>(() => undefined);
      const sources = ONE_SOURCE;
      const modelOf = (names: string[]) => plain(SQL, (i) => void i.model.semantic_model[0].datasets.push(...names.map((n) => queryDataset(n)))).model;

      it('gets no more time than the check-up has left, and the datasets after it are not run: nothing rejects', async () => {
        const limits: number[] = [];
        const discovery = {
          listTables: async () => ({ data: [{ name: 'customers' }, { name: 'orders' }] }),
          listTableAccess: async () => ACCESS_ALL,
          openReadOnlySession: jest.fn(async (_c: string, _d: unknown, options: { statementTimeoutMs: number }) => {
            limits.push(options.statementTimeoutMs);
            return { readOnlySession: true, describe: hang, query: hang, close: async () => undefined };
          }),
        };
        const started = Date.now();
        const reads = await readQueryDatasets(discovery as never, {
          model: modelOf(['second', 'third']),
          sources,
          max: 50,
          concurrency: 1,
          unavailable: new Map(),
          signal: new AbortController().signal,
          deadlineAt: started + 1500,
        });
        expect(reads.datasets.map((r) => [r.dataset, r.dryRun.status, (r.dryRun as { reason?: string }).reason])).toEqual([
          ['top_customers', 'inconclusive', 'timeout'],
          ['second', 'inconclusive', 'time_limit'],
          ['third', 'inconclusive', 'time_limit'],
        ]);
        // One session, with the time that was left and not the fixed 30 s
        expect(limits).toHaveLength(1);
        expect(limits[0]).toBeLessThanOrEqual(1500);
        expect(Date.now() - started).toBeLessThan(6000);
      }, 10_000);

      it('a statement is never given more than 30 s, nor started with under a second left', () => {
        expect(statementLimitMs(undefined)).toBe(30_000);
        expect(statementLimitMs(1_000_000, 0)).toBe(30_000);
        expect(statementLimitMs(10_000, 4_000)).toBe(6_000);
        expect(statementLimitMs(10_000, 9_500)).toBeNull();
        expect(statementLimitMs(10_000, 20_000)).toBeNull();
      });

      it('the time of the quick stages ends before the limit of the run, at the shortest limit too', () => {
        const startedAt = new Date(1_000_000);
        const at = (tier: 'quick' | 'full', quick: number, full = 900) => {
          const settings = structuredClone(DEFAULT_ONTOLOGY_DOCTOR_SETTINGS);
          settings.quick.timeoutSeconds = quick;
          settings.full.timeoutSeconds = full;
          return (quickDeadlineAt({ startedAt, settings, run: { id: 'r', ontologyId: 'o', tier, trigger: 'manual' } }) - startedAt.getTime()) / 1000;
        };
        expect(at('quick', 30)).toBe(20);
        expect(at('quick', 120)).toBe(108);
        // A full examination gives its quick stages the time of a quick check-up, and no more than its own
        expect(at('full', 120)).toBe(108);
        expect(at('full', 900, 60)).toBe(50);
      });

      it('datasets not run for lack of time are inconclusive findings: the run completes and is not healthy', async () => {
        const s = setup({ input: plain(), settings: (all) => void (all.quick.timeoutSeconds = 30) });
        // The time of the check-up is spent before the query datasets are read
        const now = jest.spyOn(Date, 'now');
        const real = Date.now();
        now.mockImplementation(() => real + 25_000);
        const { prepared, judged } = await s.check();
        now.mockRestore();
        expect(lines(prepared)).toEqual(['query_dry_run_inconclusive inconclusive top_customers']);
        expect(of(prepared, 'query_dry_run_inconclusive')[0].evidence.reason).toBe('time_limit');
        expect(s.sessions.opened).toBe(0);
        expect(judged.verdict).toBe('needs_attention');
        expect(await guard(prepared)).toEqual([]);
      });
    });

    describe('a session that cannot open (defect 4)', () => {
      it.each<[string, unknown]>([
        ['an error that looks like one of SQL', engineError('syntax error', '42601')],
        ['a missing table by its code', engineError('relation does not exist', '42P01')],
        ['a thrown string', `boom ${MARKER}`],
      ])('%s while opening says nothing of the query', async (_what, fault) => {
        const s = setup({ input: plain(), script: { openFault: fault as Error } });
        const { prepared, judged } = await s.check();
        expect(lines(prepared)).toEqual(['query_dry_run_inconclusive inconclusive top_customers']);
        expect(of(prepared, 'query_dry_run_inconclusive')[0].evidence.reason).toBe('connection_unavailable');
        expect(judged.verdict).toBe('needs_attention');
        expect(JSON.stringify(prepared) + logged.join('\n')).not.toContain(MARKER);
      });

      it('the same error from the statement itself is the query that no longer runs', async () => {
        const s = setup({ input: plain(), script: { describeFault: engineError('syntax error', '42601') } });
        expect(lines((await s.check()).prepared)).toEqual(['query_dry_run_failed breaking top_customers']);
      });

      it('in the full examination a session that opened for the run of zero rows and not for the rows is inconclusive', async () => {
        const s = setup({ input: plain() });
        const open = s.discovery.openReadOnlySession.getMockImplementation()!;
        let n = 0;
        s.discovery.openReadOnlySession.mockImplementation(async () => {
          if (n++ > 0) throw new Error('self-signed certificate in certificate chain');
          return open();
        });
        const { prepared, judged } = await s.check('full');
        expect(lines(prepared)).toEqual(['query_key_inconclusive inconclusive top_customers']);
        expect(of(prepared, 'query_key_inconclusive')[0].evidence.reason).toBe('connection_unavailable');
        expect(judged.verdict).toBe('needs_attention');
      });
    });

    describe('lost permission is judged as for a table (gap 5)', () => {
      it('where the engine tells a hidden table from a removed one: both inconclusive, neither named to the guard', async () => {
        const s = setup({
          input: only(),
          warehouse: (w) => {
            onlyWarehouse(w);
            w.columnErrors.set(ORDERS, new Error('permission denied for table orders'));
          },
          script: { access: [{ schema: 'crm', table: 'archive' }, { schema: 'ops', table: 'ledger' }], describeFault: engineError('permission denied', '42501') },
        });
        const { prepared, judged } = await s.check();
        const [table] = of(prepared, 'table_unreadable');
        const [query] = of(prepared, 'query_dry_run_inconclusive');
        expect([table.severity, table.evidence.reason]).toEqual(['inconclusive', 'permission_denied']);
        expect([query.severity, query.evidence.reason]).toEqual(['inconclusive', 'permission_denied']);
        expect(prepared.filter((f) => f.severity === 'breaking')).toEqual([]);
        expect(judged.verdict).toBe('needs_attention');
        expect(await guard(prepared)).toEqual([]);
        // Both are treated by a grant
        expect([table.treatment.action, query.treatment.action]).toEqual(['grant_read_access', 'grant_read_access']);
      });

      it('where the engine cannot tell: both are "removed or no longer visible", breaking, and named to the guard', async () => {
        const s = setup({
          input: only(),
          warehouse: (w) => {
            w.tables.set('crm.archive', []);
            w.tables.delete(ORDERS);
          },
          script: { access: null, describeFault: engineError('permission denied', '42501') },
        });
        const { prepared } = await s.check();
        const [table] = of(prepared, 'table_removed');
        const [query] = of(prepared, 'query_table_removed');
        expect([table.severity, table.evidence.existenceConfirmed]).toEqual(['breaking', false]);
        expect([query.severity, query.evidence.existenceConfirmed, query.evidence.tables]).toEqual(['breaking', false, ['ops.ledger']]);
        expect(await guard(prepared)).toEqual(expect.arrayContaining(['dataset orders', 'dataset top_customers']));
      });
    });

    describe('errors that only rows show (gap 6)', () => {
      const divides = sample(() => {
        throw engineError(`division by zero ${MARKER}`, '22012');
      });

      it('the quick check-up cannot see it; the full examination reads a sample and reports the query as failing on rows', async () => {
        const s = setup({ input: plain(), script: divides });
        const quick = await s.check();
        expect(lines(quick.prepared)).toEqual([]);
        const { prepared, judged } = await s.check('full');
        expect(lines(prepared)).toEqual(['query_dry_run_failed breaking top_customers']);
        const [failed] = of(prepared, 'query_dry_run_failed');
        expect(failed.evidence).toEqual({ reason: 'fails_on_rows', engineCode: '22012', sampleRows: 1000 });
        expect(failed.layer).toBe('semantic_model');
        expect(judged.verdict).toBe('needs_treatment');
        expect(await guard(prepared)).toEqual(expect.arrayContaining(['dataset top_customers', 'relationship top_to_customers', 'metric Top total']));
        // The sample: one statement, the checked relation with a limit, through the validator, before the key
        const rows = s.statements.filter((sql) => /LIMIT 1000$/.test(sql));
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatch(/^SELECT \* FROM \(\n[\s\S]*\n\) AS "?knecta_relation"? LIMIT 1000$/);
        expect(() => validateReadOnly(rows[0], { dialect: 'postgresql' })).not.toThrow();
        expect(s.statements.filter((sql) => /HAVING COUNT/.test(sql))).toEqual([]);
        expect(JSON.stringify(prepared) + logged.join('\n')).not.toContain(MARKER);
      });

      it('the rows that were read are kept nowhere', async () => {
        const s = setup({ input: plain(), script: { rows: (sql) => (/LIMIT 1000$/.test(sql) ? [[MARKER, 1], [MARKER, 2]] : []) } });
        const { prepared, judged, layers } = await s.check('full');
        expect(judged.verdict).toBe('healthy');
        expect(JSON.stringify([prepared, layers, judged]) + logged.join('\n')).not.toContain(MARKER);
      });

      it('it has a sentence of its own, is exported, and the next quick check-up keeps it while the model is the same', async () => {
        const input = plain();
        const s = setup({ input, script: divides });
        const full = await s.check('full');
        const [failed] = of(full.prepared, 'query_dry_run_failed');
        const { out, text, problems } = exported(full.prepared, full.judged, 'full');
        expect(problems).toEqual([]);
        expect(out.findings.find((f) => f.code === 'query_dry_run_failed')!.evidence).toEqual({ reason: 'fails_on_rows', engineCode: '22012', sampleRows: 1000 });
        expect(text).toContain('fails when rows are read');
        expect(text).not.toContain('no longer runs');

        const quick = await s.check();
        expect(of(quick.prepared, 'query_dry_run_failed')[0]).toMatchObject({ fingerprint: failed.fingerprint, carriedFromRunId: expect.any(String), evidence: { reason: 'fails_on_rows' } });
        expect(quick.judged.verdict).toBe('needs_treatment');

        (input.model.semantic_model[0].datasets[0] as any).description = 'edited';
        const after = await s.check();
        expect(of(after.prepared, 'query_dry_run_failed')).toEqual([]);
        expect(after.layers.find((l) => l.layer === 'semantic_model')!.notes).toEqual(expect.arrayContaining([expect.stringMatching(/^full_results_stale:/)]));
        expect(after.judged.verdict).not.toBe('healthy');
      });

      it('another error on rows is another finding', async () => {
        const run = async (code: string) =>
          of((await setup({ input: plain(), script: sample(() => { throw engineError('x', code); }) }).check('full')).prepared, 'query_dry_run_failed')[0].fingerprint;
        expect(await run('22012')).not.toBe(await run('22P02'));
      });

      it('a dataset without a primary key has its rows read too', async () => {
        const input = plain(SQL, (i) => void delete (i.model.semantic_model[0].datasets.find((d) => d.name === 'top_customers') as any).primary_key);
        const { prepared } = await setup({ input, script: divides }).check('full');
        expect(lines(prepared)).toEqual(['query_dry_run_failed breaking top_customers']);
      });

      it.each<[string, string, string]>([
        ['a timeout', '57014', 'timeout'],
        ['a missing grant', '42501', 'permission_denied'],
      ])('%s while reading rows is inconclusive, never "fails"', async (_what, code, reason) => {
        const { prepared, judged } = await setup({ input: plain(), script: sample(() => { throw engineError('x', code); }) }).check('full');
        expect(lines(prepared)).toEqual(['query_key_inconclusive inconclusive top_customers']);
        expect(of(prepared, 'query_key_inconclusive')[0].evidence.reason).toBe(reason);
        expect(judged.verdict).toBe('needs_attention');
      });
    });

    describe('a verified query over a query dataset (item 7)', () => {
      it('is dry-run through the query of the dataset in the full examination: no "not checked" finding', async () => {
        const { prepared, judged } = await setup().check('full');
        expect(of(prepared, 'verified_query_dry_run_inconclusive')).toEqual([]);
        expect(of(prepared, 'verified_query_dry_run_failed')).toEqual([]);
        expect(exported(prepared, judged, 'full').text).not.toContain('This check does not run such a query yet');
      });

      it('over a dataset whose query reads several connections it stays inconclusive, and its sentence says why', async () => {
        const several = fixture(SQL, (i) => {
          const dataset: any = i.model.semantic_model[0].datasets.find((d) => d.name === 'top_customers');
          setDatasetQuery(dataset, SQL, ['main', 'other']);
        });
        const { prepared, judged } = await setup({ input: several }).check('full');
        const [query] = of(prepared, 'verified_query_dry_run_inconclusive');
        expect(query).toMatchObject({ severity: 'inconclusive', evidence: { reason: 'query_dataset_not_supported_yet' } });
        expect(judged.verdict).toBe('needs_attention');
        expect(exported(prepared, judged, 'full').text).toContain('It reads a dataset whose query reads tables of several connections. This check does not run such a query yet, so it was not checked.');
      });
    });
  });
});
