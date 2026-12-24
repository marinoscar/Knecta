/**
 * #673: what must never hold the query of a query dataset (the prompts of the
 * relationship and metric steps and of the verifier), and the Ontology Doctor,
 * which gives the proof and the dry run no sources until #675 and so sends
 * nothing over a query dataset.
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

describe('the Ontology Doctor over a query dataset, until #675', () => {
  const fixture = () =>
    doctorFixture((i) => {
      const definition = i.model.semantic_model[0];
      definition.datasets = [queryDataset(), accounts()];
      definition.relationships = [JOIN];
      definition.metrics = [metric('view_total', 'SUM(order_view.amount)')];
      i.conceptMappings = [];
      i.verifiedQueries = [];
    });
  const untouched = () => {
    const calls = jest.fn(async () => {
      throw new Error('no statement may be sent');
    });
    return { calls, client: fakeClient({ runRelationshipProof: calls, validateQuery: calls, executeQuery: calls }) };
  };

  it('proves no relationship of a query dataset and sends nothing', async () => {
    const { calls, client } = untouched();
    const input = fixture();
    const ctx = examination(client);
    const result = await runRelationshipProofs(ctx, {
      model: input.model,
      elements: [],
      index: indexOf(input),
      known: new Set(),
      max: 10,
      orphanWarnPercent: 1,
      crossSource: { prove: () => Promise.reject(new Error('one source')) },
    });
    ctx.gate.close();

    expect(calls).not.toHaveBeenCalled();
    expect(result.findings).toEqual([
      expect.objectContaining({
        code: 'relationship_proof_inconclusive',
        severity: 'inconclusive',
        evidence: expect.objectContaining({ reason: 'QUERY_DATASET_NOT_SUPPORTED_YET' }),
      }),
    ]);
    expect(JSON.stringify(result)).not.toContain(MARKER);
  });

  it('dry-runs no metric of a query dataset and sends nothing', async () => {
    const { calls, client } = untouched();
    const input = fixture();
    const ctx = examination(client);
    const result = await runMetricDryRuns(ctx, { model: input.model, elements: [], index: indexOf(input), known: new Set(), max: 10 });
    ctx.gate.close();

    expect(calls).not.toHaveBeenCalled();
    expect(result.findings).toEqual([
      expect.objectContaining({
        code: 'metric_dry_run_inconclusive',
        severity: 'inconclusive',
        evidence: expect.objectContaining({ reason: 'QUERY_DATASET_NOT_SUPPORTED_YET' }),
      }),
    ]);
    expect(JSON.stringify(result)).not.toContain(MARKER);
  });
});
