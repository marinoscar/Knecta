/** #1348: with no usage to tell, the prompts that could tell it are byte for byte what they are without it. */
import { inView, usageOf } from '../../../evidence/__tests__/usage-fixtures';
import { tableId } from '../../../evidence/claims';
import { usageByTable } from '../../../evidence/observed-usage';
import { buildDescribeDatasetPrompt } from '../describe-dataset-prompt';
import { buildGenerateRelationshipsPrompt } from '../generate-relationships-prompt';
import { describeUsageBlock, metricUsageBlock } from '../observed-usage-block';
import { buildProposeMetricsPrompt } from '../propose-metrics-prompt';

const ORDERS = tableId({ sourceKey: 'shop', database: 'shopdb', schema: 'sales', table: 'orders' });
const profile = {
  table: 'sales.orders', schema: 'sales', name: 'orders', type: 'TABLE', comment: null, rowCountEstimate: 10, sampledRows: 10, declaredUniqueKeys: [], foreignKeys: [],
  columns: [{ name: 'order_id', dataType: 'integer', nativeType: 'int4', nullable: false, comment: null, isPrimaryKey: true, status: 'profiled', sampleValues: [] }],
} as never as { columns: never[] };

describe('prompts without observed usage (#1348)', () => {
  const describePrompt = (usage?: string) => buildDescribeDatasetPrompt({ profile, databaseName: 'shopdb', modelName: 'm', batch: { index: 1, count: 1, columns: profile.columns }, usage } as never);
  const metrics = (usage?: string) => buildProposeMetricsPrompt({ modelName: 'm', datasets: [{ name: 'purchases', source: 'shopdb.sales.orders', fields: [{ name: 'total', dataType: 'integer', flags: [] }] }], relationships: [], maxMetrics: 5, usage } as never);
  const relationships = (usage?: { statements: number; fingerprints: number }) =>
    buildGenerateRelationshipsPrompt({
      modelName: 'm', databaseName: 'shopdb',
      datasetSummaries: [{ name: 'purchases', source: 'shopdb.sales.orders', primaryKey: [], columns: ['buyer'] }],
      candidates: [{ id: 'c1', from: 'purchases', to: 'buyers', candidate: { fromSchema: 'sales', fromTable: 'orders', fromColumns: ['buyer'], toSchema: 'sales', toTable: 'customers', toColumns: ['id'], source: 'naming_pattern', confidence: 'medium', ...(usage ? { usage } : {}) } }],
    } as never);

  it('describe, for a table nothing reads', async () => {
    const block = describeUsageBlock(usageByTable(await usageOf(inView('SELECT region FROM customers'))).get(ORDERS), ['order_id']);
    expect(describePrompt(block)).toBe(describePrompt());
    expect(describePrompt()).not.toContain('Observed usage');
  });

  it('metrics, with SQL that computes nothing', async () => {
    const block = metricUsageBlock(await usageOf(inView('SELECT order_id FROM orders')), new Set([ORDERS]));
    expect(metrics(block)).toBe(metrics());
    expect(metrics()).not.toContain('Observed usage');
  });

  it('relationships, with no candidate that SQL joins', () => {
    expect(relationships()).not.toMatch(/SQL that people wrote|joined so/);
    expect(relationships({ statements: 2, fingerprints: 2 })).toContain('; joined so in 2 statements');
  });
});
