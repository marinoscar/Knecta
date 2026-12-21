/**
 * SMQ.7 (#315): numbering candidates, sanitising the selection answer, name
 * evidence, the outcome of a proof and the element rows a run writes for it.
 */
import { buildGenerationRows } from '../../../elements/generation-elements';
import { readKnectaExtension } from '../../osi/knecta-extensions';
import { countChecks, markJunctionDatasets, outcomeOf } from '../relationship-outcome';
import {
  hasNameEvidence,
  numberCandidates,
  ProposedRelationship,
  relationshipFragment,
  relationshipName,
  sanitiseSelection,
} from '../relationship-proposals';
import type { RelationshipProof } from '../prove-relationship';

const field = (name: string) => ({ name, expression: { dialects: [{ dialect: 'ANSI_SQL', expression: name }] } });
const datasets: any[] = [
  { name: 'orders', source: 'db.public.orders', fields: [field('id'), field('customer_id'), field('rep_id'), field('store_code')] },
  { name: 'customers', source: 'db.public.customers', fields: [field('id'), field('name')] },
  { name: 'reps', source: 'db.public.reps', fields: [field('id')] },
  { name: 'stores', source: 'db.public.stores', fields: [field('code')] },
  { name: 'product_promotions', source: 'db.public.product_promotions', fields: [field('product_id'), field('promotion_id')] },
];
const cand = (fromTable: string, fromColumns: string[], toTable: string, toColumns: string[], source: any, extra: any = {}) => ({
  fromSchema: 'public', fromTable, fromColumns, toSchema: 'public', toTable, toColumns, source, confidence: 'medium', ...extra,
});

const candidates: any[] = [
  cand('orders', ['customer_id'], 'customers', ['id'], 'database_constraint'),
  cand('orders', ['rep_id'], 'reps', ['id'], 'naming_pattern', { namingScore: 0.9 }),
  cand('orders', ['id'], 'missing_table', ['id'], 'naming_pattern'),
  { ...cand('customers', ['id'], 'reps', ['id'], 'value_overlap'), isJunctionRelationship: true },
];

describe('numberCandidates', () => {
  it('numbers candidates between selected datasets and never a many-to-many one', () => {
    const n = numberCandidates(candidates, datasets);
    expect(n.map((x) => [x.id, x.from, x.to])).toEqual([
      ['c1', 'orders', 'customers'],
      ['c2', 'orders', 'reps'],
    ]);
  });
});

describe('sanitiseSelection', () => {
  const numbered = numberCandidates(candidates, datasets);

  it('keeps declared keys and picked ids; counts unknown ids', () => {
    const s = sanitiseSelection({ selected_candidate_ids: ['C2', 'c42', 'x'], proposed_relationships: [] }, numbered, datasets);
    expect(s.relationships.map((r) => [r.id, r.origin, r.name])).toEqual([
      ['c1', 'declared', 'orders_to_customers'],
      ['c2', 'inferred', 'orders_to_reps'],
    ]);
    expect(s).toMatchObject({ unknownIds: 2, droppedNames: 0, notPicked: 0 });
  });

  it('a proposal must name existing datasets and fields; invented names are dropped and counted', () => {
    const s = sanitiseSelection(
      {
        selected_candidate_ids: [],
        proposed_relationships: [
          { from: 'Orders', from_columns: ['STORE_CODE'], to: 'stores', to_columns: ['code'] }, // case aside: kept, canonical names
          { from: 'orders', from_columns: ['warehouse_id'], to: 'stores', to_columns: ['code'] }, // unknown field
          { from: 'orders', from_columns: ['store_code'], to: 'shops', to_columns: ['code'] }, // unknown dataset
          { from: 'orders', from_columns: ['store_code', 'id'], to: 'stores', to_columns: ['code'] }, // width mismatch
          { from: 'orders', from_columns: [], to: 'stores', to_columns: [] }, // empty
          { from: 'orders', from_columns: ['id'], to: 'orders', to_columns: ['id'] }, // a column to itself
          { from: 'orders', from_columns: ['rep_id'], to: 'reps', to_columns: ['id'] }, // = candidate c2: taken as picking it
        ],
      },
      numbered,
      datasets,
    );
    expect(s.relationships.map((r) => [r.id, r.origin, r.from, r.fromColumns, r.to, r.toColumns])).toEqual([
      ['c1', 'declared', 'orders', ['customer_id'], 'customers', ['id']],
      ['m1', 'model_suggested', 'orders', ['store_code'], 'stores', ['code']],
      ['c2', 'inferred', 'orders', ['rep_id'], 'reps', ['id']],
    ]);
    expect(s).toMatchObject({ droppedNames: 5, duplicateProposals: 1, notPicked: 0 });
    expect(s.relationships[1]).toMatchObject({ fromSchema: 'public', fromTable: 'orders', toTable: 'stores' });
  });

  it('a failed call (null) keeps declared keys only; the rest are not picked', () => {
    const s = sanitiseSelection(null, numbered, datasets);
    expect(s.relationships.map((r) => r.id)).toEqual(['c1']);
    expect(s.notPicked).toBe(1);
  });
});

describe('names and name evidence', () => {
  it('relationshipName is unique in the run', () => {
    const used = new Set<string>();
    expect(relationshipName('orders', 'dim_date', ['order_date'], used)).toBe('orders_to_dim_date');
    expect(relationshipName('orders', 'dim_date', ['ship_date'], used)).toBe('orders_ship_date_to_dim_date');
    expect(relationshipName('orders', 'dim_date', ['ship_date'], used)).toBe('orders_ship_date_to_dim_date_2');
  });

  it('hasNameEvidence', () => {
    const base = { fromColumns: ['customer_id'], toColumns: ['id'], toTable: 'customers' };
    expect(hasNameEvidence({ ...base, origin: 'model_suggested' })).toBe(true);
    expect(hasNameEvidence({ origin: 'model_suggested', fromColumns: ['manager_id'], toColumns: ['employee_id'], toTable: 'employees' })).toBe(false);
    expect(hasNameEvidence({ origin: 'declared', fromColumns: ['manager_id'], toColumns: ['employee_id'], toTable: 'employees' })).toBe(true);
    expect(hasNameEvidence({ origin: 'inferred', candidateSource: 'naming_pattern', namingScore: 0.3, fromColumns: ['x_id'], toColumns: ['id'], toTable: 'teams' })).toBe(false);
    expect(hasNameEvidence({ origin: 'model_suggested', fromColumns: ['state_code'], toColumns: ['state_code'], toTable: 'states' })).toBe(true);
  });
});

const proposed = (over: Partial<ProposedRelationship> = {}): ProposedRelationship => ({
  id: 'c1', name: 'orders_to_customers', from: 'orders', to: 'customers', fromColumns: ['customer_id'], toColumns: ['id'],
  fromSchema: 'public', fromTable: 'orders', toSchema: 'public', toTable: 'customers', origin: 'declared',
  candidateSource: 'database_constraint', nameEvidence: true, ...over,
});
const proof = (over: Partial<RelationshipProof> = {}): RelationshipProof => ({
  checkStatus: 'passed', cardinality: 'many_to_one', fullyMatching: true,
  evidence: { origin: 'declared', nameEvidence: true, columns: 1, containment: { ratio: 1, fromRows: 5, fromDistinct: 3, matchedDistinct: 3 }, orphanRows: 0 } as any,
  ...over,
});

describe('outcomeOf and element rows', () => {
  it('a declared key that fully matches is accepted; cardinality goes in the Knecta extension', () => {
    const o = outcomeOf(proposed(), proof());
    expect(o).toMatchObject({ checkStatus: 'passed', reviewStatus: 'accepted', inModel: true });
    expect(readKnectaExtension(o.fragment)).toEqual({ source: 'database_constraint', cardinality: 'many_to_one', check_status: 'passed' });
    expect(o.fragment).not.toHaveProperty('ai_context');
  });

  it('passed but not declared, or with orphans, needs review; inconclusive needs review; failed is a rejected proposal', () => {
    expect(outcomeOf(proposed({ origin: 'inferred' }), proof()).reviewStatus).toBe('needs_review');
    expect(outcomeOf(proposed(), proof({ fullyMatching: false })).reviewStatus).toBe('needs_review');
    expect(outcomeOf(proposed(), proof({ checkStatus: 'inconclusive', reasonCode: 'timeout' }))).toMatchObject({
      reviewStatus: 'needs_review', inModel: true, reasonCode: 'timeout',
    });
    expect(outcomeOf(proposed({ origin: 'model_suggested' }), proof({ checkStatus: 'failed', reasonCode: 'no_better_than_chance' }))).toMatchObject({
      reviewStatus: 'rejected', inModel: false, reasonCode: 'no_better_than_chance',
    });
    expect(outcomeOf(proposed(), null)).toMatchObject({ checkStatus: 'not_checked', reviewStatus: 'needs_review', inModel: true });
  });

  it('countChecks', () => {
    const outcomes = [
      outcomeOf(proposed(), proof()),
      outcomeOf(proposed({ name: 'b' }), proof({ checkStatus: 'failed', reasonCode: 'join_empty' })),
      outcomeOf(proposed({ name: 'c' }), proof({ checkStatus: 'inconclusive', reasonCode: 'join_empty' })),
      outcomeOf(proposed({ name: 'd' }), null),
    ];
    expect(countChecks(outcomes)).toEqual({ checks: { passed: 1, inconclusive: 1, failed: 1, notChecked: 1 }, reasons: { join_empty: 2 } });
  });

  it('a failed model proposal is absent from the document and present as a rejected proposal row', () => {
    const kept = outcomeOf(proposed(), proof());
    const failed = outcomeOf(
      proposed({ id: 'm1', name: 'orders_to_reps', to: 'reps', toTable: 'reps', fromColumns: ['rep_id'], origin: 'model_suggested' }),
      proof({ checkStatus: 'failed', reasonCode: 'low_containment', fullyMatching: false }),
    );
    const doc = {
      semantic_model: [{ name: 'm', datasets: datasets.slice(0, 3), relationships: [kept.fragment] }],
    };
    const rows = buildGenerationRows(doc, [], [kept, failed]);
    const rels = rows.filter((r) => r.kind === 'relationship');
    expect(rels).toHaveLength(2);
    expect(rels[0]).toMatchObject({ key: 'orders_to_customers', origin: 'declared', checkStatus: 'passed', reviewStatus: 'accepted', inModel: true, proposal: null });
    expect(rels[1]).toMatchObject({
      key: 'orders_to_reps', origin: 'model_suggested', checkStatus: 'failed', reasonCode: 'low_containment', reviewStatus: 'rejected', inModel: false,
      proposal: { kind: 'relationship', key: 'orders_to_reps', index: 1, fragment: { name: 'orders_to_reps', from: 'orders', to: 'reps' } },
    });
    expect(JSON.stringify(doc)).not.toContain('orders_to_reps');
  });

  it('markJunctionDatasets flags a junction with two kept relationships, in the Knecta extension', () => {
    const kept = [
      proposed({ from: 'product_promotions', junction: true, name: 'a' }),
      proposed({ from: 'product_promotions', junction: true, name: 'b' }),
      proposed({ from: 'orders', junction: true, name: 'c' }),
    ];
    const { datasets: out, marked } = markJunctionDatasets(datasets, kept);
    expect(marked).toEqual(['product_promotions']);
    expect(readKnectaExtension(out.find((d) => d.name === 'product_promotions'))).toEqual({ junction: true });
    expect(readKnectaExtension(out.find((d) => d.name === 'orders'))).toEqual({});
    expect(datasets[4].custom_extensions).toBeUndefined();
  });

  it('relationshipFragment marks a model proposal as model_suggested', () => {
    expect(readKnectaExtension(relationshipFragment(proposed({ origin: 'model_suggested', candidateSource: undefined })))).toEqual({ source: 'model_suggested' });
  });
});
