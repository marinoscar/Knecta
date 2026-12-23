import { describe, it, expect } from 'vitest';
import {
  isProposedName,
  joinSummary,
  missingInRelationship,
  newRelationshipFragment,
  proposedName,
  relationshipDatasets,
  relationshipNames,
  relationshipValues,
  sameJoin,
  withEnds,
  withEndsSwapped,
  withRelationshipValues,
} from '../relationshipFragment';

const ext = (values: Record<string, unknown>) => [{ vendor_name: 'COMMON', data: JSON.stringify({ knecta: values }) }];
const DOC = {
  semantic_model: [
    {
      datasets: [
        { name: 'returns', fields: [{ name: 'order_id' }, { name: 'line_no' }] },
        { name: 'orders', fields: [{ name: 'order_id' }, { name: 'line_no' }] },
        { name: 'stores', fields: [{ name: 'code' }] },
      ],
      relationships: [{ name: 'returns_to_orders' }],
    },
  ],
};

describe('relationshipFragment', () => {
  it('reads a fragment, with one blank pair when it has no columns', () => {
    const v = relationshipValues({ name: 'r', from: 'a', to: 'b' });
    expect(v.pairs).toEqual([{ from: '', to: '' }]);
    expect(v.cardinality).toBe('');
  });

  it('reads the description from ai_context, as a string or as instructions', () => {
    expect(relationshipValues({ ai_context: 'note' }).description).toBe('note');
    expect(relationshipValues({ ai_context: { instructions: 'i' } }).description).toBe('i');
  });

  it('writes a copy, keeps unknown keys, and drops an emptied description', () => {
    const source = { name: 'r', ai_context: { instructions: 'x', synonyms: ['s'] }, other: 1 };
    const next = withRelationshipValues(source, { description: '' });
    expect(next.ai_context).toEqual({ synonyms: ['s'] });
    expect(next.other).toBe(1);
    expect(source.ai_context.instructions).toBe('x');
    expect(withRelationshipValues({ ai_context: { instructions: 'x' } }, { description: '' })).not.toHaveProperty('ai_context');
  });

  it('keeps other Knecta values when the cardinality changes', () => {
    const next = withRelationshipValues({ custom_extensions: ext({ source: 'naming_pattern' }) }, { cardinality: 'one_to_one' });
    const data = JSON.parse((next.custom_extensions as { data: string }[])[0].data);
    expect(data.knecta).toEqual({ source: 'naming_pattern', cardinality: 'one_to_one' });
  });

  it('keeps composite keys paired by position', () => {
    const f = newRelationshipFragment({ from: 'returns', to: 'orders', pairs: [{ from: 'order_id', to: 'order_id' }, { from: 'line_no', to: 'line_no' }] });
    expect(f.from_columns).toEqual(['order_id', 'line_no']);
    expect(f.to_columns).toEqual(['order_id', 'line_no']);
    expect(joinSummary(f)).toEqual({ columns: 'order_id = order_id, line_no = line_no', cardinality: 'Many to one' });
  });

  it('proposes a free name, ignoring case, only once both ends are known', () => {
    expect(proposedName('returns', '', [])).toBe('');
    expect(proposedName('returns', 'orders', [])).toBe('returns_to_orders');
    expect(proposedName('returns', 'orders', ['RETURNS_TO_ORDERS', 'returns_to_orders_2'])).toBe('returns_to_orders_3');
    expect(isProposedName({ name: '', from: 'a', to: 'b' }, [])).toBe(true);
    expect(isProposedName({ name: 'mine', from: 'a', to: 'b' }, [])).toBe(false);
  });

  it('clears the columns the new dataset lacks and lets a proposed name follow', () => {
    const datasets = relationshipDatasets(DOC);
    const start = newRelationshipFragment({ name: 'returns_to_orders', from: 'returns', to: 'orders', pairs: [{ from: 'order_id', to: 'order_id' }] });
    const next = relationshipValues(withEnds(start, { to: 'stores' }, datasets, [], true));
    expect(next.pairs).toEqual([{ from: 'order_id', to: '' }]);
    expect(next.name).toBe('returns_to_stores');
    // A stored relationship (rename false) or a typed name is not renamed
    expect(relationshipValues(withEnds(start, { to: 'stores' }, datasets, [], false)).name).toBe('returns_to_orders');
    expect(relationshipValues(withEnds(withRelationshipValues(start, { name: 'mine' }), { to: 'stores' }, datasets, [], true)).name).toBe('mine');
  });

  it('swaps the ends with every column pair', () => {
    const start = newRelationshipFragment({ name: 'returns_to_orders', from: 'returns', to: 'orders', pairs: [{ from: 'a', to: 'b' }, { from: 'c', to: 'd' }] });
    const v = relationshipValues(withEndsSwapped(start, [], true));
    expect([v.from, v.to, v.name]).toEqual(['orders', 'returns', 'orders_to_returns']);
    expect(v.pairs).toEqual([{ from: 'b', to: 'a' }, { from: 'd', to: 'c' }]);
  });

  it('says what is missing, in order', () => {
    const full = newRelationshipFragment({ name: 'n', from: 'a', to: 'b', pairs: [{ from: 'x', to: 'y' }] });
    expect(missingInRelationship(newRelationshipFragment(), [])).toBe('Choose the two datasets to save.');
    expect(missingInRelationship(full, [], 'z')).toBe('One of the two datasets has to be z.');
    expect(missingInRelationship(withRelationshipValues(full, { pairs: [{ from: 'x', to: '' }] }), [])).toBe('Choose both columns of every pair to save.');
    expect(missingInRelationship(withRelationshipValues(full, { name: ' ' }), [])).toBe('Give it a name to save.');
    expect(missingInRelationship(full, ['N'])).toBe('Another relationship is named n. Choose another name.');
    expect(missingInRelationship(full, [])).toBeNull();
  });

  it('adds or replaces the unsaved dataset and lists the relationship names', () => {
    expect(relationshipDatasets(DOC, { name: 'new_one', fields: [{ name: 'k' }] }).map((d) => d.name)).toEqual(['new_one', 'returns', 'orders', 'stores']);
    expect(relationshipDatasets(DOC, { name: 'orders', fields: [] }).filter((d) => d.name === 'orders')).toEqual([{ name: 'orders', fields: [] }]);
    expect(relationshipDatasets(null)).toEqual([]);
    expect(relationshipNames(DOC)).toEqual(['returns_to_orders']);
    expect(relationshipNames(null)).toEqual([]);
  });

  it('compares joins regardless of name and pair order, not of cardinality', () => {
    const a = newRelationshipFragment({ name: 'a', from: 'r', to: 'o', pairs: [{ from: '1', to: '2' }, { from: '3', to: '4' }] });
    const b = newRelationshipFragment({ name: 'b', from: 'r', to: 'o', pairs: [{ from: '3', to: '4' }, { from: '1', to: '2' }] });
    expect(sameJoin(a, b)).toBe(true);
    expect(sameJoin(a, withRelationshipValues(b, { cardinality: 'one_to_one' }))).toBe(false);
  });
});
