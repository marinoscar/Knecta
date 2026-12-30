import { describe, expect, it } from 'vitest';
import { actorName, elementsText, sentenceText, versionSentence } from '../../../components/history';
import { CHANGE_ACTIONS, type ChangeAction, type HistoryKind, type HistoryLabel, type HistoryLayer, type HistoryVersion } from '../../../services/changeHistory';
import { counts, historyVersion } from '../../helpers/history';

const label = (kind: HistoryKind, key: string, fields: HistoryLabel['fields'] = []): HistoryLabel => ({ kind, key, fields });
const say = (over: Partial<HistoryVersion>, layer: HistoryLayer = 'model') => sentenceText(versionSentence(historyVersion(over), layer));

const one = (kind: HistoryKind, key: string, change: 'added' | 'changed' | 'removed' = 'changed', fields: HistoryLabel['fields'] = []) => ({
  labels: [label(kind, key, fields)],
  counts: { [kind]: counts({ [change]: 1 }) },
  elementCount: 1,
});
const nothing = { labels: [], counts: {}, elementCount: 0 };

/** One usual version of every action, with its sentence. A new code does not compile until it is here. */
const EVERY_ACTION: Record<ChangeAction, [Partial<HistoryVersion>, string, HistoryLayer?]> = {
  baseline: [nothing, 'History starts here'],
  created: [{ labels: [label('dataset', 'orders')], counts: { dataset: counts({ added: 18 }), field: counts({ added: 214 }), relationship: counts({ added: 22 }) }, elementCount: 254 }, 'Created the model with 18 datasets and 22 relationships'],
  element_added: [one('relationship', 'orders_to_stores', 'added'), 'Added the relationship orders_to_stores'],
  element_edited: [one('metric', 'net_revenue', 'changed', ['expression', 'description']), 'Edited the formula and description of the metric net_revenue'],
  element_reviewed: [one('field', 'orders.status', 'changed', ['review_status']), 'Reviewed the field orders.status'],
  bulk_reviewed: [{ labels: ['id', 'status', 'total'].map((f) => label('field', `orders.${f}`)), counts: { field: counts({ changed: 6 }) }, elementCount: 6 }, 'Reviewed orders.id, orders.status, orders.total and 3 more'],
  rejected_deleted: [one('metric', 'order_count', 'removed'), 'Deleted the metric order_count, which was rejected'],
  synonyms_added: [{ labels: [label('field', 'orders.total'), label('field', 'orders.status')], counts: { field: counts({ changed: 2 }) }, elementCount: 2 }, 'Added synonyms to orders.total and orders.status'],
  proposal_applied: [one('metric', 'net_revenue'), 'Applied the regenerated version of the metric net_revenue'],
  proposal_dismissed: [one('metric', 'net_revenue'), 'Dismissed the regenerated version of the metric net_revenue'],
  model_edited: [{ labels: [], counts: { field: counts({ changed: 2, removed: 1 }) }, elementCount: 3 }, 'Edited the whole document: 2 elements changed and 1 removed'],
  imported: [{ labels: [], fileName: 'sales-model.yaml', counts: { dataset: counts({ added: 1 }), field: counts({ added: 11, changed: 28, removed: 2 }) }, elementCount: 42 }, 'Imported sales-model.yaml: 12 elements added, 28 changed and 2 removed'],
  domains_changed: [one('domains', 'domains'), 'Changed the business domains'],
  context_updated: [one('context', 'Text'), 'Changed the generation context'],
  field_remapped: [{ labels: [label('metric', 'net_revenue', ['expression']), label('field', 'orders.total', ['expression'])], counts: { metric: counts({ changed: 1 }), field: counts({ changed: 1 }) }, elementCount: 2 }, 'Pointed the field orders.total at another column'],
  relationship_checked: [{ labels: [label('relationship', 'orders_to_customers')], counts: { relationship: counts({ affected: 1 }) }, elementCount: 0 }, 'Checked the relationship orders_to_customers again'],
  metric_checked: [{ labels: [label('metric', 'net_revenue')], counts: { metric: counts({ affected: 1 }) }, elementCount: 0 }, 'Checked the metric net_revenue again'],
  regenerated: [{ labels: [], counts: { field: counts({ changed: 9 }) }, elementCount: 9 }, 'Regenerated a part of the model with AI: 9 elements changed'],
  maintenance: [{ labels: [], counts: { field: counts({ changed: 1 }) }, elementCount: 1 }, 'Maintenance of the stored model: 1 element changed'],
  suite_reinstalled: [{ labels: [], counts: { metric: counts({ changed: 4 }) }, elementCount: 4 }, 'Installed the benchmark suite again: 4 elements changed'],
  concept_added: [{ labels: [label('concept', 'Loyalty tier'), label('mapping', 'Loyalty tier')], counts: { concept: counts({ added: 1 }), mapping: counts({ added: 1 }) }, elementCount: 2 }, 'Added the concept Loyalty tier', 'business'],
  concept_edited: [one('concept', 'Customer', 'changed', ['description', 'synonyms']), 'Edited the description and synonyms of the concept Customer', 'business'],
  concept_deleted: [one('concept', 'Loyalty tier', 'removed'), 'Deleted the concept Loyalty tier', 'business'],
  mapping_edited: [one('mapping', 'Customer'), 'Edited the mapping of Customer', 'business'],
  data_connected: [{ ...nothing, semanticModel: { id: 'm-1', name: 'Procurement' } }, 'Connected the semantic model Procurement', 'business'],
  mappings_connected: [
    { labels: [label('mapping', 'Supplier'), label('mapping', 'Contract')], counts: { concept: counts({ changed: 1 }), mapping: counts({ added: 2 }) }, elementCount: 3 },
    'Connected Supplier and Contract to data',
    'business',
  ],
  seeded: [{ labels: [], counts: { concept: counts({ added: 40 }) }, elementCount: 40 }, 'Filled in from the semantic model: 40 elements added', 'business'],
  domain_assigned: [{ labels: [label('concept', 'Customer'), label('concept', 'Store')], counts: { concept: counts({ changed: 2 }) }, elementCount: 2 }, 'Changed the domain of Customer and Store', 'business'],
  domain_renamed: [one('concept', 'Customer'), 'Renamed the domain of the concept Customer', 'business'],
  domain_removed: [one('concept', 'Customer'), 'Removed the domain of the concept Customer', 'business'],
  domain_added: [one('model', 'model'), 'Added a domain', 'business'],
  domain_described: [one('model', 'model'), 'Changed the description of a domain', 'business'],
  domains_filled: [one('concept', 'Customer'), 'Filled in the domain of the concept Customer', 'business'],
  restored: [{ ...one('metric', 'average_order_value'), restoredFromVersion: 38 }, 'Restored the metric average_order_value from v38'],
};

describe('versionSentence', () => {
  it.each(CHANGE_ACTIONS.map((action) => [action] as const))('says what %s did', (action) => {
    const [over, sentence, layer] = EVERY_ACTION[action];
    expect(say({ ...over, action }, layer)).toBe(sentence);
  });

  it.each(CHANGE_ACTIONS.map((action) => [action] as const))('has a sentence for %s when the version names no element', (action) => {
    for (const layer of ['model', 'business'] as const) {
      const text = say({ ...nothing, action }, layer);
      expect(text).toMatch(/^[A-Z].{8,}$/);
      expect(text).not.toMatch(/undefined|null|\s$|_/);
    }
  });

  it('names the parts of the whole as what they are, not by their label', () => {
    const counted = { metric: counts({ added: 1 }), model: counts({ changed: 1 }) };
    expect(say({ action: 'restored', restoredFromVersion: 4, labels: [label('metric', 'gross_margin'), label('model', 'model')], counts: counted, elementCount: 2 })).toBe(
      'Restored gross_margin and the model properties from v4',
    );
    expect(say({ action: 'restored', restoredFromVersion: 4, ...one('model', 'model') })).toBe('Restored the model properties from v4');
  });

  it('names the first concepts that got data and counts the others', () => {
    const labels = [label('concept', 'Site', ['content']), label('mapping', 'Supplier'), label('mapping', 'Site')];
    expect(say({ action: 'mappings_connected', labels, counts: { concept: counts({ changed: 1 }), mapping: counts({ added: 12 }) }, elementCount: 13 }, 'business')).toBe('Connected Site, Supplier and 10 more to data');
  });

  it('writes "a document" as words, not as the name of a file, for an import without one', () => {
    expect(versionSentence(historyVersion({ action: 'imported', fileName: null, ...nothing }), 'model')).toEqual(['Imported a document']);
  });

  it('names the domains an import renamed, old name first, and counts the others', () => {
    const sales = { from: 'Sales', to: 'Selling' };
    const stock = { from: 'Stock', to: 'Inventory' };
    const people = { from: 'People', to: 'Staff' };
    const changed = { action: 'imported' as const, fileName: 'safety.xlsx', labels: [], counts: { concept: counts({ changed: 5 }) }, elementCount: 5 };
    const renamed = (renamedDomains: HistoryVersion['renamedDomains'], over: Partial<HistoryVersion> = changed) => say({ ...over, renamedDomains }, 'business');
    expect(renamed({ total: 1, domains: [sales] })).toBe('Imported safety.xlsx: 5 elements changed. Renamed the domain Sales to Selling');
    expect(renamed({ total: 2, domains: [sales, stock] })).toBe('Imported safety.xlsx: 5 elements changed. Renamed the domains Sales to Selling and Stock to Inventory');
    expect(renamed({ total: 1204, domains: [sales, stock, people] })).toBe(
      'Imported safety.xlsx: 5 elements changed. Renamed the domains Sales to Selling, Stock to Inventory, People to Staff and 1,201 more',
    );
    expect(versionSentence(historyVersion({ ...nothing, action: 'imported', renamedDomains: { total: 1, domains: [sales] } }), 'business')).toEqual([
      'Imported a document', '. Renamed the domain ', { name: 'Sales' }, ' to ', { name: 'Selling' },
    ]);
    // None renamed, and an API that does not say
    for (const none of [null, undefined, { total: 0, domains: [] }]) expect(renamed(none)).toBe('Imported safety.xlsx: 5 elements changed');
  });

  it('leads with the renamed element, whatever else the rename changed', () => {
    expect(say(one('field', 'orders.total_amount', 'changed', ['name']))).toBe('Renamed a field to orders.total_amount');
    expect(
      say({
        labels: [label('metric', 'net_revenue', ['expression']), label('field', 'orders.total_amount', ['name'])],
        counts: { metric: counts({ changed: 3 }), field: counts({ changed: 1 }) },
        elementCount: 4,
      }),
    ).toBe('Renamed a field to orders.total_amount, with 3 more elements');
  });

  it('leaves out a review or check status that only follows from the edit', () => {
    expect(say(one('metric', 'net_revenue', 'changed', ['expression', 'check_status']))).toBe('Edited the formula of the metric net_revenue');
    expect(say(one('relationship', 'orders_to_customers', 'changed', ['from_columns', 'to_columns']))).toBe('Edited the join columns of the relationship orders_to_customers');
    expect(say(one('dataset', 'orders', 'changed', ['source', 'description', 'synonyms', 'primary_key']))).toBe('Edited several properties of the dataset orders');
  });

  it('counts the fields and joins of an added dataset', () => {
    expect(
      say({ action: 'element_added', labels: [label('dataset', 'stores')], counts: { dataset: counts({ added: 1 }), field: counts({ added: 9 }), relationship: counts({ added: 1 }) }, elementCount: 11 }),
    ).toBe('Added the dataset stores with 9 fields and 1 relationship');
  });

  it('names the file of a new model, and the version of a whole restore', () => {
    expect(say({ ...nothing, action: 'created', fileName: 'sales-model.yaml' })).toBe('Created the model from sales-model.yaml');
    expect(say({ action: 'restored', restoredFromVersion: 30, counts: { field: counts({ changed: 12, removed: 1 }) }, elementCount: 13 })).toBe('Restored from v30: 12 elements changed and 1 removed');
  });

  it('tells an added and a removed mapping', () => {
    expect(say({ ...one('mapping', 'Customer', 'added'), action: 'mapping_edited' }, 'business')).toBe('Added the mapping of Customer');
    expect(say({ ...one('mapping', 'Customer', 'removed'), action: 'mapping_edited' }, 'business')).toBe('Removed the mapping of Customer');
  });

  it('says added or removed for an edit of a concept that did only that', () => {
    const edit = (over: Partial<HistoryVersion>) => say({ ...over, action: 'concept_edited' }, 'business');
    expect(edit(one('relationship', 'holds_contract', 'removed'))).toBe('Removed the relationship holds_contract');
    expect(edit(one('relationship', 'holds_contract', 'added'))).toBe('Added the relationship holds_contract');
    expect(
      edit({ labels: [label('concept', 'Supplier', ['identify_by']), label('relationship', 'risk_level')], counts: { concept: counts({ changed: 1 }), relationship: counts({ removed: 1 }) }, elementCount: 2 }),
    ).toBe('Edited Supplier and risk_level');
  });

  it('shows a code it does not know as its own words', () => {
    expect(say({ ...nothing, action: 'something_new' as ChangeAction })).toBe('Something new');
  });
});

describe('elementsText', () => {
  it.each<[string, Partial<HistoryVersion>]>([
    ['1 metric', {}],
    ['6 fields', { counts: { field: counts({ changed: 6 }) }, elementCount: 6 }],
    ['42 elements', { counts: { field: counts({ changed: 40 }), dataset: counts({ added: 2 }) }, elementCount: 42 }],
    ['1 relationship', { counts: { relationship: counts({ affected: 1 }) }, elementCount: 0 }],
    ['None', { counts: {}, elementCount: 0 }],
  ])('says %s', (text, over) => {
    expect(elementsText(historyVersion(over))).toBe(text);
  });
});

describe('actorName', () => {
  it('tells a person, a deleted person and Knecta apart', () => {
    expect(actorName(historyVersion())).toBe('Javier Castillo');
    expect(actorName(historyVersion({ actor: { id: 'u', displayName: null } }))).toBe('Unnamed person');
    expect(actorName(historyVersion({ actor: null }))).toBe('Deleted user');
    expect(actorName(historyVersion({ actor: null, action: 'baseline' }))).toBe('Knecta');
    expect(actorName(historyVersion({ actor: null, action: 'maintenance' }))).toBe('Knecta');
  });
});

describe('a semantic model the reader has no access to (#1380)', () => {
  it('says that one was connected, and names none', () => {
    expect(say({ action: 'data_connected', ...nothing, semanticModel: { hidden: true } }, 'business')).toBe('Connected a semantic model');
  });
});

describe('the sentences of a changed context (#1341)', () => {
  const none = { notesAdded: 0, notesChanged: 0, notesRemoved: 0, filesAdded: 0, filesReplaced: 0, filesRemoved: 0 };

  it('counts what was done to notes and files, one or several', () => {
    expect(say({ ...nothing, action: 'context_updated', contextChange: { ...none, notesAdded: 1, filesReplaced: 2 } })).toBe(
      'Context changed: 1 note added, 2 files replaced',
    );
    expect(
      say({ ...nothing, action: 'context_updated', contextChange: { notesAdded: 2, notesChanged: 1, notesRemoved: 1, filesAdded: 1, filesReplaced: 1, filesRemoved: 3 } }),
    ).toBe('Context changed: 2 notes added, 1 note changed, 1 note removed, 1 file added, 1 file replaced, 3 files removed');
  });

  it('says that it changed when the version has no counts', () => {
    expect(say({ ...nothing, action: 'context_updated' })).toBe('Changed the generation context');
    expect(say({ ...nothing, action: 'context_updated', contextChange: none })).toBe('Changed the generation context');
  });

  it('tells an update after a changed context from another regeneration', () => {
    expect(say({ ...nothing, action: 'regenerated', regenerationScope: 'context_change' })).toMatch(/^Updated what a changed context affects, with AI/);
    expect(say({ ...nothing, action: 'regenerated', regenerationScope: 'datasets' })).toMatch(/^Regenerated a part of the model with AI/);
  });
});
