/** What the screen "Connect concepts to data" shows and sends (#1237). */
import { beforeEach, describe, expect, it } from 'vitest';

import { confirmed, readChoices, resultOf, suggestionFor, suggestionKey, toItems, viewOf, writeChoices } from '../../../../components/ontologies/connect/connectModel';
import type { Choices, ConceptView, MatchData } from '../../../../components/ontologies/connect/connectModel';
import { attributeReason, connectedText, datasetReason, listText, problemText, readsOtherText, relationshipReason } from '../../../../components/ontologies/connect/connectText';
import { contract, joins, suggestions, supplier, vendorTable } from '../../../helpers/connectData';

const data = (over: Partial<MatchData> = {}): MatchData => ({ items: Object.fromEntries(suggestions.map((s) => [s.concept, s])), byDataset: {}, joins, connected: new Set(), ...over });
const view = (concept: string, choices: Choices = {}, d = data()) => viewOf(concept, d, choices) as ConceptView;
const confirm = (concept: string, choices: Choices = {}, d = data()): Choices => ({ ...choices, [concept]: confirmed(view(concept, choices, d), suggestionFor(concept, d, choices)!, choices[concept]) });
const send = (choices: Choices, d = data()) => toItems(Object.keys(d.items).map((c) => view(c, choices, d)));

describe('what is suggested', () => {
  it('is never confirmed beforehand and is not sent', () => {
    expect(suggestions.map((s) => view(s.concept).state)).toEqual(['open', 'open', 'open']);
    expect(send({})).toEqual([]);
  });

  it('is sent as shown once it is confirmed, without what has no data', () => {
    expect(send(confirm('Contract', confirm('Supplier')))).toEqual([
      { concept: 'Contract', dataset: 'contract', fields: [{ attribute: 'number', field: 'contract_no' }], relationships: [] },
      { concept: 'Supplier', dataset: 'vendor_master', fields: [{ attribute: 'number', field: 'vendor_no' }, { attribute: 'country', field: 'cntry_cd' }], relationships: [{ name: 'holds', semanticRelationship: 'contract_to_vendor' }] },
    ]);
  });

  it('leaves out a relationship while the other concept has no data and is not confirmed, and says so', () => {
    const choices = confirm('Supplier');
    expect(send(choices)[0].relationships).toEqual([]);
    const holds = view('Supplier', choices).relationships[0];
    expect(holds.waits).toBe(true);
    expect(relationshipReason(holds)).toBe('Joined only when Contract is confirmed too');
    const { Contract: _gone, ...rest } = data().items;
    expect(send(choices, data({ items: rest, connected: new Set(['Contract']) }))[0].relationships).toHaveLength(1);
  });
});

describe('a change', () => {
  it('marks a field as the choice of the person', () => {
    const country = view('Supplier', { Supplier: { fields: { country: 'tax_cd' }, relationships: {}, confirmed: false } }).attributes[1];
    expect(country).toMatchObject({ field: 'tax_cd', own: true });
    expect(attributeReason(country)).toBe('You chose this field');
  });

  it('of the table waits for its suggestion, and "no data yet" needs none', () => {
    const choices: Choices = { Supplier: { dataset: 'supplier_old', fields: {}, relationships: {}, confirmed: false } };
    expect(view('Supplier', choices)).toMatchObject({ dataset: 'supplier_old', waiting: true, attributes: [] });
    const known = data({ byDataset: { [suggestionKey('Supplier', 'supplier_old')]: { ...vendorTable, dataset: 'supplier_old' } } });
    const after = view('Supplier', choices, known);
    expect(after).toMatchObject({ waiting: false, ownDataset: true });
    // The other table is not joined to the contracts.
    expect(after.relationships[0]).toMatchObject({ value: null, options: [], reasons: ['not_declared'] });
    expect(view('Supplier', { Supplier: { dataset: null, fields: {}, relationships: {}, confirmed: false } })).toMatchObject({ dataset: null, waiting: false });
  });

  it('of a related table asks to look at a confirmed concept again', () => {
    const choices = confirm('Contract', confirm('Supplier'));
    const moved = { ...choices, Contract: { dataset: null, fields: {}, relationships: {}, confirmed: false } };
    expect(view('Supplier', moved).state).toBe('again');
    expect(send(moved)).toEqual([]);
    // Looked at again: confirmed without the join.
    expect(send(confirm('Supplier', moved))).toEqual([expect.objectContaining({ concept: 'Supplier', relationships: [] })]);
  });

  it('that makes a join possible asks to look again too', () => {
    const without = data({ items: { ...data().items, Contract: { ...contract, suggestion: null } } });
    const choices = confirm('Supplier', {}, without);
    expect(view('Supplier', choices, without).state).toBe('confirmed');
    expect(view('Supplier', choices).state).toBe('again');
  });

  it('keeps a relationship that the person left without data', () => {
    const left = confirm('Supplier', { Supplier: { fields: {}, relationships: { holds: null }, confirmed: false } });
    expect(view('Supplier', left)).toMatchObject({ state: 'confirmed' });
    expect(view('Supplier', left).relationships[0]).toMatchObject({ value: null, own: true });
  });

  it('of the concept itself, by another person, asks to look again', () => {
    const choices = confirm('Supplier');
    const more = { ...supplier, suggestion: { ...vendorTable, attributes: [...vendorTable.attributes, { attribute: 'phone', displayName: 'Phone', field: 'phone', strength: 'strong' as const, reasons: ['same_name'] }] } };
    expect(view('Supplier', choices, data({ items: { ...data().items, Supplier: more } })).state).toBe('again');
  });
});

describe('joins', () => {
  it('offers each declared one, and suggests none of several that the API did not choose', () => {
    const two = [...joins, { name: 'second_vendor', from: 'contract', to: 'vendor_master' }];
    const several = { ...supplier, suggestion: { ...vendorTable, relationships: [{ ...vendorTable.relationships[0], semanticRelationship: null, strength: 'none' as const, reasons: ['several_declared'] }] } };
    const d = data({ joins: two, items: { ...data().items, Supplier: several } });
    expect(view('Supplier', {}, d).relationships[0]).toMatchObject({ value: null, reasons: ['several_declared'] });
    expect(view('Supplier', {}, d).relationships[0].options.map((j) => j.name)).toEqual(['contract_to_vendor', 'second_vendor']);
  });

  it('says when a join is used twice, leads back to the concept or reads the other table, and nothing for an unknown reason', () => {
    const [holds] = view('Supplier').relationships;
    expect(holds.readsOther).toBe(true);
    expect(readsOtherText('Supplier', holds)).toBe('Questions about Supplier can then also bring in Contract.');
    const own = data({ joins: [{ name: 'contract_to_vendor', from: 'vendor_master', to: 'contract' }] });
    expect(readsOtherText('Supplier', view('Supplier', {}, own).relationships[0])).toBe('');
    const open = { ...holds, waits: false };
    expect(relationshipReason({ ...open, reasons: ['declared', 'shared_declared'] })).toMatch(/uses the same join/);
    expect(relationshipReason({ ...open, waits: true, strength: 'check', reasons: ['declared', 'shared_declared'] })).toBe(
      'Another relationship of this concept uses the same join. Check which one it is. Joined only when Contract is confirmed too',
    );
    expect(relationshipReason({ ...open, reasons: ['declared', 'to_itself'] })).toMatch(/joined to itself/);
    expect(relationshipReason({ ...open, reasons: ['declared', 'brand_new'] })).toBe('');
    // A person chose the join of another relationship: neither is sure.
    const twice = { ...supplier, suggestion: { ...vendorTable, relationships: [vendorTable.relationships[0], { ...vendorTable.relationships[0], name: 'signs', verb: 'signs', semanticRelationship: null, strength: 'none' as const, reasons: ['several_declared'] }] } };
    const rows = view('Supplier', { Supplier: { fields: {}, relationships: { signs: 'contract_to_vendor' }, confirmed: false } }, data({ items: { ...data().items, Supplier: twice } })).relationships;
    expect(rows.map((r) => [r.strength, r.reasons.at(-1)])).toEqual([['check', 'shared_declared'], ['check', 'shared_declared']]);
  });

  it('offers none when the API says that the two tables cannot be joined', () => {
    const refused = { ...supplier, suggestion: { ...vendorTable, relationships: [{ ...vendorTable.relationships[0], semanticRelationship: null, strength: 'none' as const, reasons: ['not_declared'] }] } };
    expect(view('Supplier', {}, data({ items: { ...data().items, Supplier: refused } })).relationships[0].options).toEqual([]);
  });

  it('knows the table of a concept that has data from the suggested join', () => {
    const d = data({ items: { Supplier: supplier }, connected: new Set(['Contract']) });
    expect(view('Supplier', {}, d).relationships[0]).toMatchObject({ value: 'contract_to_vendor', waits: false });
  });
});

describe('the choices in the browser', () => {
  beforeEach(() => window.localStorage.clear());

  it('are kept per person and ontology until none is left', () => {
    const choices = confirm('Supplier');
    writeChoices('u-1', 'o-1', choices);
    expect(readChoices('u-1', 'o-1')).toEqual(choices);
    expect(readChoices('u-2', 'o-1')).toEqual({});
    expect(readChoices('u-1', 'o-2')).toEqual({});
    writeChoices('u-1', 'o-1', {});
    expect(window.localStorage.getItem('knecta:connect-data:u-1:o-1')).toBeNull();
  });

  it('are empty when what is stored cannot be read', () => {
    window.localStorage.setItem('knecta:connect-data:u-1:o-1', '{broken');
    expect(readChoices('u-1', 'o-1')).toEqual({});
    window.localStorage.setItem('knecta:connect-data:u-1:o-1', JSON.stringify({ A: 3, B: { dataset: 'vendor_master', fields: { x: 1, y: 'z' }, confirmed: 'yes' } }));
    expect(readChoices('u-1', 'o-1')).toEqual({ B: { dataset: 'vendor_master', fields: { y: 'z' }, relationships: {}, confirmed: false } });
  });

  it('leave out one from before the table was kept with it: which table its fields are of is not known', () => {
    window.localStorage.setItem('knecta:connect-data:u-1:o-1', JSON.stringify({ Supplier: { fields: { country: 'tax_cd' }, relationships: { holds: null }, confirmed: false, label: 'Supplier' }, B: { dataset: 4, fields: {} } }));
    expect(readChoices('u-1', 'o-1')).toEqual({});
  });
});

describe('the words', () => {
  it('says why a table and a field were suggested, and what speaks against them', () => {
    expect(datasetReason(view('Supplier'))).toBe('Suggested because the table has one of its other names and 2 of its 3 attributes have a field.');
    expect(datasetReason({ ...view('Contract'), reasons: ['same_name', 'no_key'] })).toBe('Suggested because the table has the same name and its attribute has a field. The table has no declared key, so check that one row is one of them.');
    expect(attributeReason(view('Supplier').attributes[1])).toBe('The description of the field says so, but another field fits as well');
    expect(attributeReason(view('Supplier').attributes[2])).toBe('No field holds this');
    expect(attributeReason({ own: false, field: 'x', reasons: ['same_name', 'identifier_not_found'] })).toBe('Same name, but it is not the key of the table');
    expect(relationshipReason(view('Supplier').relationships[1])).toBe('Risk assessment has no table');
  });

  it('never shows a code that it does not know', () => {
    expect(datasetReason({ ...view('Supplier'), attributes: [], reasons: ['brand_new'] })).toBe('');
    expect(attributeReason({ own: false, field: 'x', reasons: ['brand_new'] })).toBe('');
    expect(problemText({ code: 'BRAND_NEW', concept: 'Supplier', message: 'A sentence of the API.' })).toBe('A sentence of the API.');
  });

  it('says how far a concept is', () => {
    expect(listText(view('RiskAssessment'))).toBe('No table found');
    expect(listText(view('Supplier'))).toBe('2 of 3 attributes');
    expect(listText(view('Supplier', confirm('Supplier')))).toBe('Confirmed · 2 of 3 attributes');
  });

  it('counts what has data and what has not', () => {
    const choices = confirm('Contract', confirm('Supplier'));
    const views = suggestions.map((s) => view(s.concept, choices));
    const text = connectedText(resultOf(9, toItems(views), views, 3));
    expect(text.title).toBe('6 items now have data: 2 concepts, 3 attributes and 1 relationship');
    expect(text.body).toBe('Still without data: Risk assessment. In the concepts you connected, 1 attribute and 1 relationship have no data yet.');
    expect(connectedText({ version: 1, concepts: 1, attributes: 0, relationships: 0, attributesWithout: 0, relationshipsWithout: 0, without: [], withoutTotal: 0 })).toEqual({ title: '1 item now has data: 1 concept', body: 'Nothing was left out of what you connected.' });
    expect(connectedText({ version: 1, concepts: 1, attributes: 0, relationships: 0, attributesWithout: 0, relationshipsWithout: 0, without: ['A', 'B', 'C'], withoutTotal: 5 }).body).toBe('Still without data: A, B, C and 2 more concepts.');
  });

});
