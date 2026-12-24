/**
 * #673: what must never hold the query of a query dataset (the prompts of the
 * relationship and metric steps and of the verifier), and the Ontology Doctor
 * (#675): it proves and dry-runs what reads a query dataset through the checked
 * query, keeps nothing of the query in what it reports, and sends nothing for a
 * query that fails the read-only rules or reads several connections.
 */
import { buildCrossSourceRelationshipsPrompt } from '../src/semantic-models/agent/prompts/cross-source-relationships-prompt';
import { buildProposeMetricsPrompt } from '../src/semantic-models/agent/prompts/propose-metrics-prompt';
import { buildVerifierPrompt } from '../src/semantic-models/agent/prompts/verify-prompt';
import { codeCandidates, sourceDatasets } from '../src/semantic-models/agent/relationships/cross-source/candidates';
import { createGenerateRelationshipsNode } from '../src/semantic-models/agent/nodes/generate-relationships';
import { metricPromptDatasets } from '../src/semantic-models/agent/nodes/propose-metrics';
import { compactView } from '../src/semantic-models/agent/verify/verify-findings';
import { setDatasetQuery, setSourceKey } from '../src/semantic-models/sources/dataset-source';
import { runMetricDryRuns } from '../src/ontologies/doctor/checks/full/metric-dry-runs';
import { runRelationshipProofs } from '../src/ontologies/doctor/checks/full/relationship-proofs';
import { runVerifiedQueryDryRuns } from '../src/ontologies/doctor/checks/full/verified-query-dry-runs';
import { validateReadOnly } from '../src/connections/drivers/read-only-sql';
import { doctorFixture, metric, plainField, relationship, dataset } from '../src/ontologies/doctor/__tests__/doctor-fixture';
import { examination, fakeClient } from '../src/ontologies/doctor/__tests__/fake-examination';
import { indexOf } from '../src/ontologies/doctor/__tests__/fake-warehouse';

const MARKER = 'query_marker_673n';
const SQL = `SELECT o.account_code, o.amount FROM sales.orders o WHERE o.note <> '${MARKER}'`;

function queryDataset(): any {
  const d: any = dataset('order_view', 'sales', [plainField('account_code'), plainField('amount', 'amount', 'numeric')]);
  d.primary_key = ['account_code'];
  setDatasetQuery(d, SQL, ['ventas']);
  return d;
}

const accounts = (): any => {
  const d: any = dataset('accounts', 'crm', [plainField('account_code'), plainField('seats', 'seats', 'integer')]);
  d.primary_key = ['account_code'];
  return d;
};

const JOIN = relationship('view_to_accounts', 'order_view', ['account_code'], 'accounts', ['account_code']);

/** True when a value holds the query of the test's query dataset. */
const HOLDS_THE_QUERY = (value: unknown) => JSON.stringify(value).includes(MARKER);

describe('the query of a query dataset is in no prompt (#673)', () => {
  const datasets = () => [queryDataset(), accounts()];
  const document = () => ({ version: '0.1.1', semantic_model: [{ name: 'shop', datasets: datasets(), relationships: [JOIN], metrics: [] }] });

  it('the fixture holds it', () => {
    expect(HOLDS_THE_QUERY(document())).toBe(true);
  });

  it('generate relationships prompt names a query dataset as "a query"', async () => {
    const prompts: string[] = [];
    const answer = async (messages: unknown) => {
      prompts.push(JSON.stringify(messages));
      return { parsed: { selected_candidate_ids: [], proposed_relationships: [] }, raw: { content: '{}' } };
    };
    const llm: any = { withStructuredOutput: () => ({ invoke: answer }), invoke: answer };
    const node = createGenerateRelationshipsNode(llm, { updateRunProgress: jest.fn(async () => undefined) } as never, 'run-1', () => undefined);

    await node({
      modelName: 'shop',
      datasets: datasets(),
      sources: [{ key: 'ventas', connectionId: 'c1', databaseName: 'warehouse', dbType: 'postgresql' }],
      relationshipCandidates: [],
      selectedTables: [],
      failedTables: [],
      tokensUsed: { prompt: 0, completion: 0, total: 0 },
    } as never);

    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain('order_view');
    expect(prompts[0]).toContain('a query');
    expect(prompts[0]).not.toContain(MARKER);
    expect(prompts[0]).not.toContain('sales.orders');
  });

  it('metric proposal prompt', () => {
    const prompt = buildProposeMetricsPrompt({
      modelName: 'shop',
      datasets: metricPromptDatasets(datasets(), [JOIN] as never, []),
      relationships: [],
      maxMetrics: 5,
      engine: 'PostgreSQL',
    });
    expect(prompt).toContain('order_view');
    expect(prompt).not.toContain(MARKER);
    expect(prompt).not.toMatch(/sales\.orders/);
  });

  it('verifier prompt', () => {
    const view = compactView(document());
    const prompt = buildVerifierPrompt({ modelName: 'shop', view, severalConnections: false, knownIssues: [] });
    expect(prompt).toContain('order_view');
    expect(prompt).not.toContain(MARKER);
  });

  it('cross-source relationship prompt (a query dataset is no candidate: it has no table)', () => {
    const [view, other] = datasets();
    setSourceKey(other, 'ops');
    const sources = [
      { key: 'ventas', connectionId: 'c1', databaseName: 'warehouse', dbType: 'postgresql' },
      { key: 'ops', connectionId: 'c2', databaseName: 'ops', dbType: 'postgresql' },
    ];
    const built = sourceDatasets([view, other], [], sources as never);
    const prompt = buildCrossSourceRelationshipsPrompt({
      modelName: 'shop',
      datasets: built,
      candidates: codeCandidates(built),
      max: 5,
    });
    expect(prompt).toContain('accounts');
    expect(prompt).not.toContain('order_view');
    expect(prompt).not.toContain(MARKER);
  });
});

describe('the Ontology Doctor over a query dataset (#675)', () => {
  const QUERY_ID = '55555555-5555-4555-8555-555555555555';
  const VENTAS = { key: 'ventas', connectionId: 'connection-1', connectionName: 'Ventas', databaseName: 'warehouse', dbType: 'postgresql' };
  const OPS = { key: 'ops', connectionId: 'connection-2', connectionName: 'Ops', databaseName: 'ops', dbType: 'postgresql' };

  const fixture = (view: any = queryDataset()) =>
    doctorFixture((i) => {
      const definition = i.model.semantic_model[0];
      const other = accounts();
      setSourceKey(other, 'ventas');
      definition.datasets = [view, other];
      definition.relationships = [JOIN];
      definition.metrics = [metric('view_total', 'SUM(order_view.amount)')];
      i.conceptMappings = [];
      i.verifiedQueries = [{ id: QUERY_ID, status: 'active', sql: 'SELECT account_code, amount FROM order_view' }];
    });
  const refused = () => {
    const d = queryDataset();
    setDatasetQuery(d, `DELETE FROM sales.orders WHERE note = '${MARKER}'`, ['ventas']);
    return d;
  };
  const overTwo = () => {
    const d = queryDataset();
    // In the naming of a query over several sources (#676); this examination is given nothing that opens them
    setDatasetQuery(d, SQL.replace('sales.orders', 'ventas.sales.orders'), ['ventas', 'ops']);
    return d;
  };
  const untouched = () => {
    const calls = jest.fn(async () => {
      throw new Error('no statement may be sent');
    });
    return { calls, client: fakeClient({ runRelationshipProof: calls, validateQuery: calls, executeQuery: calls }) };
  };

  /** The three checks of the full examination that read a dataset, over one scripted warehouse. */
  async function examine(input: ReturnType<typeof fixture>, client: ReturnType<typeof fakeClient>, sources: any[] = [VENTAS]) {
    const index = indexOf(input);
    const ctx = examination(client);
    const proofs = await runRelationshipProofs(ctx, {
      model: input.model,
      sources,
      elements: [],
      index,
      known: new Set(),
      max: 10,
      orphanWarnPercent: 1,
      crossSource: { prove: () => Promise.reject(new Error('one source')) },
    });
    const metrics = await runMetricDryRuns(ctx, { model: input.model, sources, elements: [], index, known: new Set(), max: 10 });
    const queries = await runVerifiedQueryDryRuns(ctx, { model: input.model, sources, queries: input.verifiedQueries, index, known: new Set(), max: 10 });
    ctx.gate.close();
    return { proofs, metrics, queries };
  }

  it('proves the relationship and dry-runs the metric and the verified query through the query, and reports nothing of it', async () => {
    const client = fakeClient();
    const result = await examine(fixture(), client);

    // Proved and dry-run for real: no "not supported yet", and no finding at all on a warehouse that answers
    expect(result.proofs.findings).toEqual([]);
    expect(result.metrics.findings).toEqual([]);
    expect(result.queries.findings).toEqual([]);
    expect(client.runRelationshipProof).toHaveBeenCalled();
    // The query reaches the warehouse, where it is run, and nothing else
    expect(HOLDS_THE_QUERY(client.runRelationshipProof.mock.calls)).toBe(true);
    const dryRuns: string[] = client.validateQuery.mock.calls.map((call: any[]) => String(call[1]));
    expect(dryRuns.length).toBeGreaterThanOrEqual(2);
    for (const sql of dryRuns) {
      expect(sql).toContain(MARKER);
      expect(() => validateReadOnly(sql, { dialect: 'postgresql' })).not.toThrow();
    }
    expect(HOLDS_THE_QUERY(result)).toBe(false);
  });

  it('a failure of the warehouse over the query is reported without the query or the message', async () => {
    const failing = async () => {
      throw Object.assign(new Error(`syntax error at or near "${MARKER}": ${SQL}`), { code: '42601' });
    };
    const client = fakeClient({ runRelationshipProof: failing, validateQuery: failing, executeQuery: failing });
    const result = await examine(fixture(), client);

    expect([...result.proofs.findings, ...result.metrics.findings, ...result.queries.findings].length).toBeGreaterThanOrEqual(3);
    expect(HOLDS_THE_QUERY(result)).toBe(false);
    expect(JSON.stringify(result)).not.toContain('syntax error');
  });

  it.each([
    ['fails the read-only rules', refused, [VENTAS], 'query_not_read_only'],
    ['reads several connections, in an examination that cannot open them', overTwo, [VENTAS, OPS], 'query_dataset_not_supported_yet'],
  ] as const)('sends nothing for a query that %s: every check is inconclusive, never healthy', async (_what, view, sources, reason) => {
    const { calls, client } = untouched();
    const result = await examine(fixture(view()), client, [...sources]);

    expect(calls).not.toHaveBeenCalled();
    expect(result.proofs.findings).toEqual([
      expect.objectContaining({ code: 'relationship_proof_inconclusive', severity: 'inconclusive', evidence: expect.objectContaining({ reason }) }),
    ]);
    expect(result.metrics.findings).toEqual([
      expect.objectContaining({ code: 'metric_dry_run_inconclusive', severity: 'inconclusive', evidence: expect.objectContaining({ reason }) }),
    ]);
    expect(result.queries.findings).toEqual([
      expect.objectContaining({ code: 'verified_query_dry_run_inconclusive', severity: 'inconclusive', evidence: expect.objectContaining({ reason }) }),
    ]);
    expect(HOLDS_THE_QUERY(result)).toBe(false);
  });
});
