/** #649: which connection holds a dataset, what crosses, and nothing read with one connection. */
import { twoSourceModel } from '../../semantic-models/sources/__tests__/two-sources.fixture';
import { checkAllQueryJoins } from '../../data-agent/agent/utils/join-check';
import { resolveJoinTree } from '../join-paths/join-path-resolver';
import { AnswerSources, type AnswerSourcesInput, type SourceElement } from './answer-sources';
import { loadAnswerSources } from './load-answer-sources';

const SOURCES = [
  { key: 'ventas', connectionId: 'c-ventas', databaseName: 'erp', dbType: 'postgresql' },
  { key: 'ops', connectionId: 'c-ops', databaseName: 'ops', dbType: 'snowflake' },
];
const make = (over: Partial<AnswerSourcesInput> = {}) => new AnswerSources({ sources: SOURCES, model: twoSourceModel(), elements: [], ...over });
const edge = (relationshipName: string, fromDataset: string, toDataset: string) => ({ relationshipName, fromDataset, toDataset, fromColumns: ['customer_id'], toColumns: ['id'] });
const element = (key: string, over: Partial<SourceElement> = {}): SourceElement => ({
  kind: 'relationship', key, reviewStatus: 'needs_review', checkStatus: 'passed', reasonCode: null, inModel: true, decidedAt: null, ...over,
});

describe('AnswerSources (#649)', () => {
  it('takes the source key of the graph, then the stored model, and never the first source', () => {
    expect(make().sourceKeyOf('ops_orders')).toBe('ops');
    expect(make({ graphSourceKeys: { ops_orders: 'ventas' } }).sourceKeyOf('ops_orders')).toBe('ventas');
    expect(make({ graphSourceKeys: { ops_orders: 'gone' } }).sourceKeyOf('ops_orders')).toBe('ops');
    expect(make().sourceKeyOf('unheard_of')).toBeNull();
    expect(make().forDatasets(['ops_orders', 'unheard_of'])).toEqual({ status: 'unknown', datasets: ['unheard_of'] });
  });

  it('joins within one source, and by a relationship between two only when it may be used', () => {
    const topology = {
      datasets: ['customers', 'ops_customers', 'ops_orders', 'orders'],
      edges: [edge('own', 'orders', 'customers'), edge('across', 'ops_orders', 'customers')],
    };
    const resolve = (elements: SourceElement[]) => resolveJoinTree(make({ elements }).markTopology(topology), ['ops_orders', 'customers']);
    expect(resolve([element('across')]).tree?.edges).toEqual([expect.objectContaining({ relationshipName: 'across', crossSource: true, usable: true })]);
    for (const over of [{ checkStatus: 'inconclusive' }, { checkStatus: 'failed' }, { reviewStatus: 'rejected' }, { inModel: false }] as Partial<SourceElement>[]) {
      const refused = resolve([element('across', over)]);
      expect(refused.status).toBe('not_connected');
      expect(refused.blocked).toEqual([expect.objectContaining({ relationshipName: 'across', usable: false, blockedBy: 'not_checked' })]);
    }
    expect(resolveJoinTree(make().markTopology(topology), ['orders', 'customers']).tree?.edges).toEqual([topology.edges[0]]);
  });

  it('a usable relationship between two sources is still no SQL join', () => {
    const across = { ...edge('across', 'ops_orders', 'customers'), crossSource: true as const, usable: true };
    const violations = checkAllQueryJoins(
      [{ stepId: 1, description: '', fullSql: 'SELECT 1', expectedColumns: [], notes: '', relationshipsUsed: ['across'], datasetsUsed: ['ops_orders', 'customers'] } as any],
      { relevantDatasets: [], joinPaths: [], notes: '', steps: [{ stepId: 1, datasets: ['ops_orders', 'customers'], bridgeDatasets: [], alternatives: [], status: 'ok', tree: { datasets: ['ops_orders', 'customers'], bridgeDatasets: [], edges: [across] } }] } as any,
    );
    expect(violations.join(' ')).toContain('different connections');
  });

  it('reads nothing for a model with one connection', async () => {
    const prisma: any = { semanticModel: { findUniqueOrThrow: jest.fn() }, semanticModelElement: { findMany: jest.fn() } };
    const resolver = { getTopology: jest.fn() };
    const source = { ...SOURCES[0], connectionName: 'Ventas' };
    expect(await loadAnswerSources(prisma, resolver, { ontologyId: 'o', semanticModelId: 'm', sources: [source] })).toBeNull();
    for (const read of [prisma.semanticModel.findUniqueOrThrow, prisma.semanticModelElement.findMany, resolver.getTopology]) expect(read).not.toHaveBeenCalled();
  });
});
