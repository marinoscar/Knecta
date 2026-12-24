/**
 * QDS.9 (#675): the dry run of a verified query of a model with query datasets,
 * through the wrapping of #674. Every outcome of `runVerifiedQueryDryRuns`;
 * only the warehouse is scripted.
 *
 * `top_customers` is a dataset from a query over crm.customers and sales.orders.
 */
import { validateReadOnly } from '../../../connections/drivers/read-only-sql';
import { matchBreakingSubjects } from '../../../data-agent/agent/utils/source-changes';
import { setDatasetQuery } from '../../../semantic-models/sources/dataset-source';
import { runVerifiedQueryDryRuns } from '../checks/full/verified-query-dry-runs';
import type { DependencyInput } from '../dependency-index';
import { toReportJson, toReportMarkdown, type DoctorReportRun } from '../doctor-export';
import { DoctorReadService } from '../doctor-read.service';
import { doctorSubject, type DoctorFinding, type RawFinding } from '../doctor.types';
import { findingText, treatmentText } from '../finding-text';
import { findingCause } from '../fingerprint';
import { prepareFindings } from '../prepare-findings';
import { judgeRun } from '../verdict';
import { dataset, doctorFixture, plainField } from './doctor-fixture';
import { engineError, examination, fakeClient, timings } from './fake-examination';
import { indexOf, ONE_SOURCE } from './fake-warehouse';

/** In the stored query of the dataset, and nowhere a finding may reach. */
const MARKER = 'query_marker_675v';
const DATASET_SQL = `SELECT c.customer_id, c.name, SUM(o.amount) AS total FROM crm.customers c JOIN sales.orders o ON o.customer_id = c.customer_id WHERE c.name <> '${MARKER}' GROUP BY c.customer_id, c.name`;
/** In the messages of the fake warehouse. */
const SECRET = 'Lucía Hernández';
const ID = '55555555-5555-4555-8555-555555555555';
const OVER_DATASET = 'SELECT name, total FROM top_customers ORDER BY total DESC';
const OTHER_SOURCE = { key: 'other', connectionId: 'connection-2', connectionName: 'Other', databaseName: 'support', dbType: 'postgresql' };
const AT = '2026-12-20T08:30:05.000Z';

function queryDataset(sql = DATASET_SQL, keys = ['main']) {
  const d: any = dataset('top_customers', 'placeholder', [plainField('customer_id', 'customer_id', 'integer'), plainField('name'), plainField('total', 'total', 'numeric')], {
    primary_key: ['customer_id'],
  });
  setDatasetQuery(d, sql, keys);
  return d;
}

function fixture(sql: string, vary?: (input: DependencyInput) => void): DependencyInput {
  return doctorFixture((input) => {
    input.model.semantic_model[0].datasets.push(queryDataset());
    input.verifiedQueries = [{ id: ID, status: 'active', sql }];
    vary?.(input);
  });
}

async function dryRun(
  client: ReturnType<typeof fakeClient>,
  input: DependencyInput,
  { sources = ONE_SOURCE, known = new Set<string>() }: { sources?: typeof ONE_SOURCE; known?: Set<string> } = {},
) {
  const ctx = examination(client);
  const result = await runVerifiedQueryDryRuns(ctx, { model: input.model, sources, queries: input.verifiedQueries, index: indexOf(input), known, max: 50 });
  ctx.gate.close();
  // Nothing of the query of the dataset, of the SQL of the verified query or of a warehouse message
  const text = JSON.stringify(result);
  expect(text).not.toContain(MARKER);
  expect(text).not.toContain(SECRET);
  expect(text).not.toContain('ORDER BY');
  expect(text).not.toContain('FETCH FIRST');
  return result;
}

const sent = (client: ReturnType<typeof fakeClient>): string[] => client.validateQuery.mock.calls.map((call: any[]) => String(call[1]));

/** A dry run the database refuses at a place of the sent statement. */
const refusedAt = (place: (sql: string) => number, code: string, message: string) =>
  fakeClient({
    validateQuery: async (_c: string, sql: string) => ({ data: { ok: false, error: `${message} ${SECRET}`, code, position: place(sql) + 1 }, timings }),
  });

const prepare = (findings: RawFinding[], input: DependencyInput) =>
  prepareFindings({ findings, firstSeen: new Map(), now: new Date(AT), treatment: { index: indexOf(input), connection: { dbType: 'postgresql' } } });

describe('runVerifiedQueryDryRuns over a model of tables only (#736)', () => {
  const plain = (sql: string) => doctorFixture((input) => void (input.verifiedQueries = [{ id: ID, status: 'active', sql }]));

  it('a query over a table that is no dataset is breaking, with a reason and no SQL; nothing is sent', async () => {
    const client = fakeClient();
    const input = plain('SELECT s.pay FROM hr.salaries s');
    const result = await dryRun(client, input);
    expect(result.findings).toEqual([
      expect.objectContaining({ code: 'verified_query_dry_run_failed', severity: 'breaking', evidence: { reason: 'table_not_a_dataset' } }),
    ]);
    expect(client.validateQuery).not.toHaveBeenCalled();
    const [prepared] = prepare(result.findings, input);
    expect(prepared.treatment).toMatchObject({ action: 'edit_verified_query' });
    expect(findingText(prepared).sentence).not.toContain('SELECT');
  });

  it('a query over its datasets is sent as written', async () => {
    const client = fakeClient();
    const sql = 'SELECT name FROM crm.customers';
    expect((await dryRun(client, plain(sql))).findings).toEqual([]);
    expect(sent(client)).toEqual([sql]);
  });
});

describe('runVerifiedQueryDryRuns over a model with query datasets (#675)', () => {
  it('a query over a query dataset that runs raises nothing: sent once with the checked query in front, read-only, dry run only', async () => {
    const client = fakeClient();
    const result = await dryRun(client, fixture(OVER_DATASET));

    expect(result.findings).toEqual([]);
    expect(result.layer).toEqual({ layer: 'verified_queries', status: 'ok', checked: 1 });
    const [statement] = sent(client);
    expect(sent(client)).toHaveLength(1);
    expect(statement).toMatch(/^WITH top_customers AS \(/);
    expect(statement).toContain(MARKER);
    expect(statement.endsWith(OVER_DATASET)).toBe(true);
    expect(() => validateReadOnly(statement, { dialect: 'postgresql' })).not.toThrow();
    expect(client.executeQuery).not.toHaveBeenCalled();
    expect(client.runRelationshipProof).not.toHaveBeenCalled();
  });

  it('a query over table datasets of such a model is sent as written', async () => {
    const client = fakeClient();
    const sql = 'SELECT name FROM crm.customers';
    const result = await dryRun(client, fixture(sql));
    expect(result.findings).toEqual([]);
    expect(sent(client)).toEqual([sql]);
  });

  it('a statement the database refuses is breaking, with the engine code only', async () => {
    const client = refusedAt((sql) => sql.indexOf('ORDER BY'), '42703', 'column "totl" does not exist near');
    const result = await dryRun(client, fixture(OVER_DATASET));

    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({ code: 'verified_query_dry_run_failed', severity: 'breaking', subject: { kind: 'verified_query', key: ID } });
    expect(result.findings[0].evidence).toEqual({ reason: 'query_failed', engineCode: '42703' });
  });

  describe('the query of the dataset fails (QUERY_DATASET_FAILS)', () => {
    const client = () => refusedAt((sql) => sql.indexOf('crm.customers'), '42P01', 'relation "crm.customers" does not exist near');

    it('is breaking with a reason that names the dataset, and the treatment is the query of the dataset', async () => {
      const input = fixture(OVER_DATASET);
      const result = await dryRun(client(), input);

      expect(result.findings).toHaveLength(1);
      expect(result.findings[0]).toMatchObject({ code: 'verified_query_dry_run_failed', severity: 'breaking', subject: { key: ID } });
      expect(result.findings[0].evidence).toEqual({ reason: 'query_dataset_fails', datasets: ['top_customers'], engineCode: '42P01' });

      const [prepared] = prepare(result.findings, input);
      expect(prepared.causedBy).toBeNull();
      expect(prepared.treatment).toMatchObject({ action: 'edit_query', params: { dataset: 'top_customers' }, alternatives: [{ action: 'edit_verified_query', params: { queryId: ID } }] });
      const text = findingText(prepared);
      expect(text.title).toBe('A verified query reads a dataset whose query fails');
      expect(text.sentence).toContain('The query of dataset top_customers fails on the warehouse');
      expect(treatmentText(prepared.treatment, prepared)).toBe('Edit the query of dataset top_customers, test it, then run the check-up again.');
    });

    it.each([
      ['a table its query reads is gone', 'query_table_removed', 'warehouse', findingCause([], ['crm.customers'])],
      ['its query no longer runs', 'query_dry_run_failed', 'warehouse', findingCause(['query_fails', '42P01'])],
      ['its query is no longer read-only', 'query_not_read_only', 'semantic_model', findingCause(['writes_data'])],
    ] as const)('is folded under the open finding of the dataset: %s', async (_what, code, layer, cause) => {
      const input = fixture(OVER_DATASET);
      const result = await dryRun(client(), input);
      // The finding about the dataset does not name the verified query: it is folded by the dataset
      const ofDataset: RawFinding = {
        code,
        severity: 'breaking',
        layer,
        subject: doctorSubject.queryDataset('top_customers', cause),
        concepts: [],
        affects: { fields: [], relationships: [], metrics: [], concepts: [], verifiedQueries: [], valueIndexFields: [] },
        evidence: {},
      };
      const prepared = prepare([ofDataset, ...result.findings], input);
      const root = prepared.find((f) => f.code === code)!;
      const query = prepared.find((f) => f.code === 'verified_query_dry_run_failed')!;
      expect(root.causedBy).toBeNull();
      expect(query.causedBy).toBe(root.fingerprint);
    });

    it('is not folded under a finding about another dataset', async () => {
      const input = fixture(OVER_DATASET);
      const result = await dryRun(client(), input);
      const other: RawFinding = {
        code: 'query_dry_run_failed',
        severity: 'breaking',
        layer: 'warehouse',
        subject: doctorSubject.queryDataset('another_query', findingCause(['query_fails'])),
        concepts: [],
        affects: { fields: [], relationships: [], metrics: [], concepts: [], verifiedQueries: [], valueIndexFields: [] },
        evidence: {},
      };
      const prepared = prepare([other, ...result.findings], input);
      expect(prepared.find((f) => f.code === 'verified_query_dry_run_failed')!.causedBy).toBeNull();
    });

    it('a query whose failure is known already is not run at all', async () => {
      const c = client();
      const result = await dryRun(c, fixture(OVER_DATASET), { known: new Set([ID]) });
      expect(result.findings).toEqual([]);
      expect(c.validateQuery).not.toHaveBeenCalled();
    });
  });

  describe('a statement that can no longer be validated as written', () => {
    it.each([
      ['reads a table that is no dataset', 'SELECT * FROM sales.secret_ledger', 'table_not_a_dataset'],
      ['declares a CTE with the name of the dataset', 'WITH top_customers AS (SELECT 1 AS total) SELECT total FROM top_customers', 'dataset_name_redefined'],
      ['names the dataset with a schema in front', 'SELECT total FROM sales.top_customers', 'dataset_reference_not_supported'],
      ['no grammar reads for certain', 'SELECT name FROM top_customers FETCH FIRST 5 ROWS ONLY', 'statement_not_read'],
    ])('a statement that %s is breaking with its own reason, and nothing is sent', async (_what, sql, reason) => {
      const client = fakeClient();
      const input = fixture(sql);
      const result = await dryRun(client, input);

      expect(client.validateQuery).not.toHaveBeenCalled();
      expect(result.findings).toHaveLength(1);
      expect(result.findings[0]).toMatchObject({ code: 'verified_query_dry_run_failed', severity: 'breaking', subject: { key: ID } });
      expect(result.findings[0].evidence).toEqual({ reason });
      // Not the sentence of the refusal, which names the tables of the statement
      expect(JSON.stringify(result)).not.toContain('secret_ledger');

      const [prepared] = prepare(result.findings, input);
      expect(prepared.treatment).toMatchObject({ action: 'edit_verified_query', params: { queryId: ID } });
      expect(findingText(prepared).sentence).toContain('can no longer be validated as written');
      expect(judgeRun([result.layer], prepared ? [prepared] : []).verdict).toBe('needs_treatment');
    });
  });

  describe('what no check can run stays inconclusive', () => {
    it('a dataset whose query reads several connections: not supported yet, nothing sent', async () => {
      const client = fakeClient();
      const input = fixture(OVER_DATASET, (i) => {
        i.model.semantic_model[0].datasets = i.model.semantic_model[0].datasets.filter((d) => d.name !== 'top_customers');
        i.model.semantic_model[0].datasets.push(queryDataset(DATASET_SQL, ['main', 'other']));
      });
      const result = await dryRun(client, input, { sources: [...ONE_SOURCE, OTHER_SOURCE] });

      expect(client.validateQuery).not.toHaveBeenCalled();
      expect(result.findings[0]).toMatchObject({ code: 'verified_query_dry_run_inconclusive', severity: 'inconclusive' });
      expect(result.findings[0].evidence).toEqual({ reason: 'query_dataset_not_supported_yet', datasets: ['top_customers'] });
      expect(result.layer.status).toBe('inconclusive');
    });

    it('a dataset whose query is on another connection than the statement: nothing sent', async () => {
      const client = fakeClient();
      const input = fixture(OVER_DATASET, (i) => {
        i.model.semantic_model[0].datasets = i.model.semantic_model[0].datasets.filter((d) => d.name !== 'top_customers');
        i.model.semantic_model[0].datasets.push(queryDataset(DATASET_SQL, ['other']));
      });
      // No decision given: the statement is placed on the first source, where the dataset is not
      const result = await dryRun(client, input, { sources: [...ONE_SOURCE, OTHER_SOURCE] });

      expect(client.validateQuery).not.toHaveBeenCalled();
      expect(result.findings[0]).toMatchObject({ code: 'verified_query_dry_run_inconclusive', severity: 'inconclusive' });
      expect(result.findings[0].evidence).toEqual({ reason: 'verified_query_cross_source', datasets: ['top_customers'] });
    });

    it('an engine that runs no dataset query: nothing sent', async () => {
      const client = fakeClient();
      const result = await dryRun(client, fixture(OVER_DATASET), { sources: [{ ...ONE_SOURCE[0], dbType: 'mysql' }] });

      expect(client.validateQuery).not.toHaveBeenCalled();
      expect(result.findings[0]).toMatchObject({ code: 'verified_query_dry_run_inconclusive', severity: 'inconclusive' });
      expect(result.findings[0].evidence).toEqual({ reason: 'unsupported_engine', datasets: ['top_customers'] });
    });

    it('a dataset whose query no longer passes the read-only rules: nothing sent, and the dataset is named', async () => {
      const client = fakeClient();
      const input = fixture(OVER_DATASET, (i) => {
        i.model.semantic_model[0].datasets = i.model.semantic_model[0].datasets.filter((d) => d.name !== 'top_customers');
        i.model.semantic_model[0].datasets.push(queryDataset(`DELETE FROM crm.customers WHERE name = '${MARKER}'`));
      });
      const result = await dryRun(client, input);

      expect(client.validateQuery).not.toHaveBeenCalled();
      expect(client.executeQuery).not.toHaveBeenCalled();
      expect(result.findings[0]).toMatchObject({ code: 'verified_query_dry_run_inconclusive', severity: 'inconclusive' });
      expect(result.findings[0].evidence).toEqual({ reason: 'query_not_read_only', datasets: ['top_customers'] });
    });

    it.each([
      ['a timeout', engineError(`canceling statement due to statement timeout ${SECRET}`, '57014'), 'timeout'],
      ['a missing grant', engineError(`permission denied for table orders ${SECRET}`, '42501'), 'permission_denied'],
      ['a connection that fails', Object.assign(new Error(`connect ECONNREFUSED ${SECRET}`), { code: 'ECONNREFUSED' }), 'connection_failed'],
    ])('%s is inconclusive, never a failure of the query', async (_what, error, reason) => {
      const client = fakeClient({
        validateQuery: async () => {
          throw error;
        },
      });
      const result = await dryRun(client, fixture(OVER_DATASET));

      expect(result.findings).toHaveLength(1);
      expect(result.findings[0]).toMatchObject({ code: 'verified_query_dry_run_inconclusive', severity: 'inconclusive', evidence: { reason } });
      expect(result.layer.status).toBe('inconclusive');
    });

    it('a missing grant answered by the dry run is inconclusive too', async () => {
      const client = refusedAt((sql) => sql.indexOf('crm.customers'), '42501', 'permission denied for table customers');
      const result = await dryRun(client, fixture(OVER_DATASET));
      expect(result.findings[0]).toMatchObject({ code: 'verified_query_dry_run_inconclusive', evidence: { reason: 'permission_denied', engineCode: '42501' } });
    });
  });

  it('the export holds the reason and the dataset, and nothing of the statement or of the query', async () => {
    const input = fixture(OVER_DATASET);
    const failing = await dryRun(refusedAt((sql) => sql.indexOf('crm.customers'), '42P01', 'relation does not exist near'), input);
    const refusedInput = fixture('SELECT * FROM sales.secret_ledger');
    const refused = await dryRun(fakeClient(), refusedInput);
    const prepared = [...prepare(failing.findings, input), ...prepare(refused.findings, refusedInput).map((f) => ({ ...f, subject: { ...f.subject, key: '66666666-6666-4666-8666-666666666666' } }))];
    const findings = prepared.map(
      (f, n): DoctorFinding => ({
        ...f,
        id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
        firstSeenAt: f.firstSeenAt.toISOString(),
        carriedFromRunId: null,
        carriedFromCheckedAt: null,
        acknowledged: null,
      }),
    );
    const judged = judgeRun([failing.layer], prepared);
    const run = { id: '33333333-3333-4333-8333-333333333333', tier: 'full', trigger: 'manual', finishedAt: AT, durationMs: 10, ...judged } as DoctorReportRun;
    const ontology = { id: '99999999-9999-4999-8999-999999999999', name: 'Commercial operations' };
    const json = JSON.stringify(toReportJson(run, findings, ontology));
    const markdown = toReportMarkdown(run, findings, ontology);

    expect(json).toContain('"reason":"query_dataset_fails"');
    expect(json).toContain('"datasets":["top_customers"]');
    expect(json).toContain('"reason":"table_not_a_dataset"');
    expect(markdown).toContain('The query of dataset top_customers fails on the warehouse');
    expect(markdown).toContain('can no longer be validated as written');
    for (const text of [json, markdown]) {
      expect(text).not.toContain(MARKER);
      expect(text).not.toContain(SECRET);
      expect(text).not.toContain('secret_ledger');
      expect(text).not.toContain('ORDER BY');
    }
  });

  it('the source changes guard gets no subject from these findings: a verified query is nothing a question needs', async () => {
    const input = fixture(OVER_DATASET);
    const failing = await dryRun(refusedAt((sql) => sql.indexOf('crm.customers'), '42P01', 'relation does not exist near'), input);
    const refusedInput = fixture('SELECT * FROM sales.secret_ledger');
    const refused = await dryRun(fakeClient(), refusedInput);
    const prepared = [...prepare(failing.findings, input), ...prepare(refused.findings, refusedInput)];
    expect(prepared.map((f) => f.severity)).toEqual(['breaking', 'breaking']);
    for (const f of prepared) expect(f.affects).toEqual({ fields: [], relationships: [], metrics: [], concepts: [], verifiedQueries: [], valueIndexFields: [] });

    const prisma = {
      ontologyDoctorRun: { findFirst: jest.fn(async () => ({ id: 'run-1', createdAt: new Date(AT), finishedAt: new Date(AT) })) },
      ontologyDoctorFinding: { findMany: jest.fn(async () => prepared) },
    };
    const open = (await new DoctorReadService(prisma as never, {} as never, {} as never).openBreakingSubjects('99999999-9999-4999-8999-999999999999'))!;
    // Not the dataset named in the evidence either: its own finding names it when its query is known to fail
    expect(open.subjects).toEqual([]);
    expect(matchBreakingSubjects(open.subjects, { datasets: ['top_customers'], fields: [], relationships: [], metrics: [] } as never)).toEqual([]);
  });
});
