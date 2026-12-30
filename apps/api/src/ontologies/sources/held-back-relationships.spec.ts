import { graphRows } from '../utils/graph-payload.util';
import { acceptedByPerson, heldBackRelationships, UNPROVEN_RELATIONSHIPS_INCLUDE } from './held-back-relationships';

const review = (key: string, checkStatus: string, reviewStatus = 'needs_review', decidedAt: Date | null = null) => ({ key, checkStatus, reviewStatus, decidedAt });
const decided = new Date('2026-01-01T00:00:00Z');

describe('held-back relationships (#1345)', () => {
  it('holds back only a relationship whose check was not conclusive and that no person accepted', () => {
    const held = heldBackRelationships([
      review('unproven', 'inconclusive'),
      review('accepted_by_a_check', 'inconclusive', 'accepted'),
      review('rejected', 'inconclusive', 'rejected', decided),
      review('accepted_by_a_person', 'inconclusive', 'accepted', decided),
      // An older model, a file or one written by hand: joins as before
      review('never_checked', 'not_checked'),
      review('passed', 'passed'),
      review('failed', 'failed'),
    ]);
    expect([...held].sort()).toEqual(['accepted_by_a_check', 'rejected', 'unproven']);
    expect(heldBackRelationships(undefined).size).toBe(0);
    expect(acceptedByPerson({ reviewStatus: 'accepted', decidedAt: null })).toBe(false);
  });

  it('reads the unproven relationships of the model only', () => {
    expect(UNPROVEN_RELATIONSHIPS_INCLUDE.where).toEqual({ kind: 'relationship', checkStatus: 'inconclusive', inModel: true });
  });

  it('marks the edge of a held-back relationship in the graph, and never one across connections', () => {
    const dataset = (name: string, sourceKey: string) => ({
      name,
      source: `db.public.${name}`,
      fields: [],
      custom_extensions: [{ vendor_name: 'COMMON', data: JSON.stringify({ knecta: { source_key: sourceKey } }) }],
    });
    const relationship = (name: string, to: string) => ({ name, from: 'orders', to, from_columns: ['id'], to_columns: ['id'] });
    const model = {
      semantic_model: [
        {
          name: 'm',
          datasets: [dataset('orders', 'main'), dataset('customers', 'main'), dataset('stores', 'main'), dataset('accounts', 'crm')],
          relationships: [relationship('held', 'customers'), relationship('joins', 'stores'), relationship('across', 'accounts')],
          metrics: [],
        },
      ],
    };
    const sources = [
      { key: 'main', connectionId: 'c1', databaseName: 'db' },
      { key: 'crm', connectionId: 'c2', databaseName: 'db' },
    ];
    const rows = [...graphRows(model, sources as never, new Set(['held', 'across'])).relationships()];
    expect(Object.fromEntries(rows.map((r) => [r.name, r.heldBack]))).toEqual({ held: true, joins: null, across: null });
  });
});
