/** A checked relationship as the stream and the progress of a run show it (#645, #646). */
import { checkedRelationship } from '../relationship-progress';
import type { RelationshipOutcome } from '../relationship-outcome';

const outcome = (evidence: Record<string, unknown>, over: Partial<RelationshipOutcome> = {}): RelationshipOutcome => ({
  key: 'orders_to_customers',
  origin: 'declared',
  checkStatus: 'passed',
  reviewStatus: 'needs_review',
  inModel: true,
  evidence,
  fragment: { name: 'orders_to_customers', from: 'orders', to: 'customers', from_columns: ['customer_id'], to_columns: ['id'] },
  ...over,
});
const names = { fromDataset: 'orders', fromColumns: ['customer_id'], toDataset: 'customers', toColumns: ['id'] };

describe('checkedRelationship', () => {
  it('gives the match rate of a proof inside one connection', () => {
    const containment = { ratio: 0.97, fromRows: 1000, fromDistinct: 100, matchedDistinct: 97 };
    expect(checkedRelationship(outcome({ containment }))).toEqual({
      ...names,
      crossSource: false,
      outcome: 'passed',
      engine: 'warehouse',
      matchRate: 0.97,
    });
  });

  it.each([[{ containment: null }], [{}]])('leaves out a match rate that was not measured (%p)', (evidence) => {
    const checked = checkedRelationship(outcome(evidence, { checkStatus: 'inconclusive', reasonCode: 'timeout' }));
    expect(checked).toEqual({ ...names, crossSource: false, outcome: 'inconclusive', reasonCode: 'timeout', engine: 'warehouse' });
  });

  it('gives the keys compared between two connections, a zero included', () => {
    const evidence = { kind: 'cross_source', sampledKeys: 40, matchedKeys: 0, matchRate: 0 };
    expect(checkedRelationship(outcome(evidence, { checkStatus: 'failed', reasonCode: 'join_empty' }))).toEqual({
      ...names,
      crossSource: true,
      outcome: 'failed',
      reasonCode: 'join_empty',
      engine: 'duckdb',
      sampledKeys: 40,
      matchedKeys: 0,
      matchRate: 0,
    });
  });

  it('leaves out keys that were not compared, and a relationship that was not checked', () => {
    const evidence = { kind: 'cross_source', sampledKeys: 40, matchedKeys: null, matchRate: null };
    const checked = checkedRelationship(outcome(evidence, { checkStatus: 'inconclusive', reasonCode: 'duckdb_failed' }));
    expect(checked).toEqual({ ...names, crossSource: true, outcome: 'inconclusive', reasonCode: 'duckdb_failed', engine: 'duckdb', sampledKeys: 40 });
    expect(checkedRelationship(outcome({}, { checkStatus: 'not_checked' }))).toBeNull();
  });
});
