/**
 * SMQ.19 (#482): suggest_domains in the generation graph, with a stubbed chat
 * model and a stubbed discovery service (no warehouse, no paid call).
 */
import { Logger } from '@nestjs/common';
import { COLUMNS, ROWS, runGeneration } from './helpers/generation-stubs';
import { buildAgentGraph } from '../graph';
import { phaseForNode } from '../phase-models';
import { readDomains } from '../../domains/domain-document';
import { validateOssieDocument } from '../osi/ossie-schema-validator';
import { hashSemanticModel } from '../../utils/semantic-model-hash';

const COMMERCE = {
  domains: [
    {
      name: 'Commerce',
      description: 'Buying and selling.',
      datasets: [
        { name: 'orders', reason: 'It records what was bought.' },
        { name: 'customers', reason: 'It records who bought.' },
      ],
    },
  ],
  unassigned: [],
};

function persisted(prisma: any) {
  const model = prisma.semanticModel.create.mock.calls[0]?.[0]?.data;
  const run = prisma.semanticModelRun.update.mock.calls.at(-1)?.[0]?.data;
  return { model, run, report: run?.report, def: model?.model?.semantic_model?.[0] };
}

describe('suggest_domains in the generation graph (SMQ.19)', () => {
  beforeEach(() => {
    for (const level of ['log', 'warn', 'error', 'debug'] as const) jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('stores the domains on the model and on each dataset', async () => {
    const { prisma } = await runGeneration({}, { domains: COMMERCE });
    const { model, run, report, def } = persisted(prisma);
    expect(run.status).toBe('completed');
    const state = readDomains(model.model);
    expect(state.domains).toEqual([{ name: 'Commerce', description: 'Buying and selling.', origin: 'ai', status: 'suggested' }]);
    expect(state.assignments.orders).toEqual({ domain: 'Commerce', reason: 'It records what was bought.' });
    expect(state.assignments.customers.domain).toBe('Commerce');
    // stored where the issue says: custom_extensions of semantic_model[0] and of each dataset
    expect(JSON.stringify(def.custom_extensions)).toContain('domains');
    for (const d of def.datasets) expect(JSON.stringify(d.custom_extensions)).toContain('Commerce');
    expect(report.domains).toMatchObject({ answer: 'suggested', suggested: 1, fromAi: 1, fromSchema: 0, unassignedDatasets: 0 });
    expect(report.outcome).toBe('completed');
    // the stored document still validates and the domains left no trace in the hash
    expect(validateOssieDocument(model.model).valid).toBe(true);
    const { prisma: other } = await runGeneration({}, { generationSettings: { domainsEnabled: false } });
    expect(hashSemanticModel(model.model)).toBe(hashSemanticModel(persisted(other).model.model));
  });

  it('runs suggest_domains after prove_relationships and before propose_metrics', async () => {
    const { prisma } = await runGeneration({}, { domains: COMMERCE });
    const names = persisted(prisma).report.phases.map((p: any) => p.name);
    expect(names.indexOf('suggest_domains')).toBeGreaterThan(names.indexOf('prove_relationships'));
    expect(names.indexOf('suggest_domains')).toBeLessThan(names.indexOf('propose_metrics'));
    expect(persisted(prisma).report.phases.find((p: any) => p.name === 'suggest_domains')).toMatchObject({ status: 'done' });
  });

  it('the node belongs to the `domains` phase', () => {
    expect(phaseForNode('suggest_domains')).toBe('domains');
  });

  it('is skipped when domains.enabled is off: no model call, report skipped, no warning', async () => {
    const { prisma, llm } = await runGeneration({}, { domains: COMMERCE, generationSettings: { domainsEnabled: false } });
    const { report, def, run } = persisted(prisma);
    expect(report.domains).toMatchObject({ answer: 'skipped', skippedReason: 'domains_disabled', suggested: 0 });
    expect(report.outcome).toBe('completed');
    expect(run.status).toBe('completed');
    expect(report.phases.find((p: any) => p.name === 'suggest_domains')).toMatchObject({ status: 'skipped', llmCalls: 0 });
    const asked = (llm.withStructuredOutput as jest.Mock).mock.calls.filter((c: any[]) => c[1]?.name === 'suggest_domains');
    expect(asked).toHaveLength(0);
    expect(JSON.stringify(def.custom_extensions ?? [])).not.toContain('domains');
  });

  it('records a fallback and completes with warnings when the model call fails', async () => {
    const { prisma } = await runGeneration({}, { domains: new Error('provider down') });
    const { report, run, model } = persisted(prisma);
    // one schema (public) only, so there are no schema candidates to fall back on
    expect(report.domains).toMatchObject({ answer: 'failed', fallback: 'llm_error', suggested: 0 });
    expect(report.outcome).toBe('completed_with_warnings');
    expect(run.status).toBe('completed');
    expect(readDomains(model.model).domains).toEqual([]);
    expect(report.phases.find((p: any) => p.name === 'suggest_domains').status).toBe('failed');
  });

  it('falls back to the schema domains of a multi-schema run when the call fails', async () => {
    // Same graph as runGeneration, with the two tables in two schemas
    const { stubPrisma, stubDiscovery, stubLlm, service } = await import('./helpers/generation-stubs');
    const prisma = stubPrisma();
    const discovery = stubDiscovery();
    discovery.listTables.mockImplementation((async () => ({
      data: Object.keys(COLUMNS).map((name) => ({ name, schema: name === 'orders' ? 'Sales' : 'HumanResources', database: 'shop', type: 'TABLE', rowCountEstimate: ROWS[name].length })),
    })) as any);
    const llm = stubLlm({}, undefined, undefined, new Error('down'));
    const graph = buildAgentGraph(llm as any, discovery as any, prisma as any, service as any, 'conn-1', 'user-1', 'shop', ['Sales', 'HumanResources'], ['Sales.orders', 'HumanResources.customers'], 'run-1', jest.fn());
    await graph.invoke({
      connectionId: 'conn-1', userId: 'user-1', databaseName: 'shop', selectedSchemas: ['Sales', 'HumanResources'],
      selectedTables: ['Sales.orders', 'HumanResources.customers'], runId: 'run-1', modelName: 'Shop',
    });
    const { report, model } = persisted(prisma);
    expect(report.domains).toMatchObject({ answer: 'schema_only', fallback: 'llm_error', suggested: 2, fromSchema: 2 });
    expect(report.outcome).toBe('completed_with_warnings');
    const s = readDomains(model.model);
    expect(s.domains.map((d) => [d.name, d.origin])).toEqual([['Sales', 'schema'], ['Human resources', 'schema']]);
  });

  it('puts no sample value and no field name in the domains prompt', async () => {
    const { llm } = await runGeneration({}, { domains: COMMERCE });
    const calls = (llm.withStructuredOutput as jest.Mock).mock.calls
      .map((c: any[], i: number) => ({ name: c[1]?.name, result: (llm.withStructuredOutput as jest.Mock).mock.results[i].value }))
      .filter((c) => c.name === 'suggest_domains');
    expect(calls).toHaveLength(1);
    const messages = (calls[0].result.invoke as jest.Mock).mock.calls[0][0] as Array<{ content: unknown }>;
    const prompt = messages.map((m) => String(m.content)).join('\n');
    expect(prompt).toContain('orders');
    expect(prompt).toContain('orders -> customers');
    // sample values (ROWS) and field names (COLUMNS) of the fixture
    for (const v of ['Customer 1', 'Customer 2', 'open']) expect(prompt).not.toContain(v);
    for (const f of ['customer_id', 'amount', 'status']) expect(prompt).not.toContain(f);
  });
});
