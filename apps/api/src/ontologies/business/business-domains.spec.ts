import {
  MAX_DOMAIN_NAME_LENGTH,
  cleanDomainName,
  conceptDomain,
  existingSpelling,
  listDocumentDomains,
  documentDomains,
  domainChanges,
  keepDomains,
  listDomains,
  listedDomains,
  withListedDomains,
  withDomain,
} from './business-domains';
import type { ConceptDocument, OntologyDocument } from './business.types';
import { mergeOntology } from './business-edit';
import { validateBusinessModel } from './business-validator';

const doc = (name: string, domain?: string, extra: Partial<ConceptDocument> = {}): ConceptDocument =>
  ({ name, type: 'EntityType', ...(domain ? { annotations: { 'knecta:domain': domain } } : {}), ...extra }) as ConceptDocument;

describe('cleanDomainName (SMQ.20)', () => {
  it('trims and puts the name on one line', () => {
    expect(cleanDomainName('  Human   resources \n')).toBe('Human resources');
  });

  it('accepts 1 and 60 characters, refuses 0 and 61', () => {
    expect(cleanDomainName('a')).toBe('a');
    expect(cleanDomainName('x'.repeat(MAX_DOMAIN_NAME_LENGTH))).toHaveLength(60);
    expect(cleanDomainName('x'.repeat(61))).toBeNull();
    expect(cleanDomainName('')).toBeNull();
    expect(cleanDomainName('   ')).toBeNull();
  });

  it.each(['Unassigned', 'unassigned', 'UNASSIGNED', '  UnAssigned  '])('refuses the reserved name %j in any letter case', (name) => {
    expect(cleanDomainName(name)).toBeNull();
  });

  it('keeps a name that merely contains the reserved word', () => {
    expect(cleanDomainName('Unassigned items')).toBe('Unassigned items');
  });

  it.each([null, undefined, 5, {}, ['Sales']])('refuses a non-string %j', (v) => {
    expect(cleanDomainName(v)).toBeNull();
  });
});

describe('conceptDomain', () => {
  it('reads the annotation, trimmed; null when absent, blank or not a string', () => {
    expect(conceptDomain(doc('A', ' Sales '))).toBe('Sales');
    expect(conceptDomain(doc('A'))).toBeNull();
    expect(conceptDomain({ annotations: { 'knecta:domain': '  ' } })).toBeNull();
    expect(conceptDomain({ annotations: { 'knecta:domain': 3 } })).toBeNull();
  });
});

describe('withDomain', () => {
  it('sets the annotation and keeps every other annotation and key', () => {
    const before = doc('A', undefined, { description: 'd', annotations: { 'vendor:x': { keep: true } } });
    const after = withDomain(before, 'Sales');
    expect(after.annotations).toEqual({ 'vendor:x': { keep: true }, 'knecta:domain': 'Sales' });
    expect(after.description).toBe('d');
    expect(before.annotations).toEqual({ 'vendor:x': { keep: true } }); // not mutated
  });

  it('clears the annotation with null and drops an annotations object left empty', () => {
    expect(withDomain(doc('A', 'Sales'), null).annotations).toBeUndefined();
    expect(withDomain(doc('A', 'Sales', { annotations: { 'knecta:domain': 'Sales', 'knecta:display_name': 'A' } }), null).annotations).toEqual({
      'knecta:display_name': 'A',
    });
  });

  it('clearing a concept that has no domain changes nothing', () => {
    expect(withDomain(doc('A'), null)).toEqual(doc('A'));
  });
});

describe('existingSpelling', () => {
  const docs = [doc('A', 'Sales'), doc('B', 'Human resources'), doc('C', 'sales')];

  it('returns the layer spelling when the name differs only by letter case', () => {
    expect(existingSpelling({ concepts: docs }, 'HUMAN RESOURCES')).toBe('Human resources');
  });

  it('returns the given name when it is already a spelling in use, or when no domain matches', () => {
    expect(existingSpelling({ concepts: docs }, 'sales')).toBe('sales');
    expect(existingSpelling({ concepts: docs }, 'Finance')).toBe('Finance');
  });

  it('picks the first by code point when several spellings exist and none is the given one', () => {
    expect(existingSpelling({ concepts: docs }, 'SALES')).toBe('Sales');
  });

  it('prefers the spelling of a listed domain', () => {
    expect(existingSpelling({ annotations: { 'knecta:domains': [{ name: 'SALES' }] }, concepts: docs }, 'sales')).toBe('SALES');
  });
});

describe('listDomains / listDocumentDomains', () => {
  it('counts entity concepts per domain in name order and the unassigned ones', () => {
    const list = listDomains([
      { type: 'entity', domain: 'Sales' },
      { type: 'entity', domain: 'Finance' },
      { type: 'entity', domain: 'Sales' },
      { type: 'entity', domain: null },
      { type: 'value', domain: null },
      { type: 'value', domain: 'Sales' },
    ]);
    expect(list).toEqual({ domains: [{ name: 'Finance', concepts: 1, description: null }, { name: 'Sales', concepts: 2, description: null }], unassigned: 1 });
  });

  it('a row may stand for several concepts (group by)', () => {
    expect(listDomains([{ type: 'entity', domain: 'A', count: 40 }, { type: 'entity', domain: null, count: 7 }, { type: 'value', domain: null, count: 99 }])).toEqual({
      domains: [{ name: 'A', concepts: 40, description: null }],
      unassigned: 7,
    });
  });

  it('is empty for no rows', () => {
    expect(listDomains([])).toEqual({ domains: [], unassigned: 0 });
  });

  it('works over concept documents; value types are never counted', () => {
    const list = listDocumentDomains({
      concepts: [doc('A', 'Sales'), doc('B'), { name: 'V', type: 'ValueType', annotations: { 'knecta:domain': 'Sales' } } as ConceptDocument],
    });
    expect(list).toEqual({ domains: [{ name: 'Sales', concepts: 1, description: null }], unassigned: 1 });
  });
});

describe('listed domains (#1291)', () => {
  const ontology = (list: unknown, ...concepts: ConceptDocument[]) =>
    ({ name: 'o', ...(list === undefined ? {} : { annotations: { 'knecta:domains': list } }), concepts }) as OntologyDocument;

  it('lists nothing without a list, and documentDomains adds those concepts name, listed spelling first', () => {
    expect(listedDomains(ontology(undefined))).toEqual([]);
    const value = { name: 'V', type: 'ValueType', annotations: { 'knecta:domain': 'Codes' } } as ConceptDocument;
    expect(documentDomains(ontology([{ name: 'Sales', description: 'd' }, { name: 'Empty' }], doc('A', 'sales'), value))).toEqual([
      { name: 'Codes', description: null },
      { name: 'Empty', description: null },
      { name: 'Sales', description: 'd' },
    ]);
  });

  it('withListedDomains sorts, keeps other annotations and removes the empty key', () => {
    const base = ontology(undefined);
    expect(withListedDomains(base, [{ name: 'B' }, { name: 'A', extra: 1 }]).annotations).toEqual({
      'knecta:domains': [{ name: 'A', extra: 1 }, { name: 'B' }],
    });
    expect(withListedDomains(ontology([{ name: 'A' }]), [])).not.toHaveProperty('annotations');
    expect(withListedDomains({ ...base, annotations: { x: 1, 'knecta:domains': [{ name: 'A' }] } }, []).annotations).toEqual({ x: 1 });
  });

  it('keepDomains lists what the write would lose, with its description, and adds no key otherwise', () => {
    const before = ontology([{ name: 'Sales', description: 'd' }], doc('A', 'Sales'), doc('B', 'Finance'));
    const same = ontology(undefined, doc('A', 'sales'), doc('B', 'Finance'));
    expect(listedDomains(keepDomains(before, same))).toEqual([]);
    const moved = ontology(undefined, doc('A', 'Sales'), doc('B', 'Sales'));
    expect(listedDomains(keepDomains(before, moved))).toEqual([{ name: 'Finance' }]);
    expect(listedDomains(keepDomains(before, ontology(undefined)))).toEqual([{ name: 'Finance' }, { name: 'Sales', description: 'd' }]);
    const plain = ontology(undefined, doc('A', 'Sales'));
    const unchanged = ontology(undefined, doc('A', 'Sales'));
    expect(keepDomains(plain, unchanged)).toBe(unchanged);
    const unreadable = ontology('nonsense');
    expect(keepDomains(before, unreadable)).toBe(unreadable);
  });

  it('domainChanges names what was added, changed and removed', () => {
    expect(domainChanges(ontology([{ name: 'A' }, { name: 'B' }]), ontology([{ name: 'A', description: 'new' }, { name: 'C' }]))).toEqual({
      added: ['C'],
      changed: ['A'],
      removed: ['B'],
    });
  });

  it('an imported entry wins for its name in a merge, others stay', () => {
    const merged = mergeOntology(ontology([{ name: 'Sales', description: 'old' }, { name: 'Kept' }]), ontology([{ name: 'sales', description: 'new' }]));
    expect(listedDomains(merged)).toEqual([{ name: 'Kept' }, { name: 'sales', description: 'new' }]);
  });

  it('the validator reports a bad list at its entry', () => {
    const paths = (list: unknown) =>
      validateBusinessModel({ ontology: ontology(list) }).problems.filter((p) => p.path.startsWith('/annotations')).map((p) => [p.code, p.path]);
    expect(paths([{ name: 'A' }])).toEqual([]);
    expect(paths('x')).toEqual([['shape', '/annotations/knecta:domains']]);
    expect(paths([{ name: 'Unassigned' }, { name: 'A', description: 'x'.repeat(1001) }, { name: 'a' }])).toEqual([
      ['shape', '/annotations/knecta:domains/0'],
      ['shape', '/annotations/knecta:domains/1'],
      ['shape', '/annotations/knecta:domains/2'],
    ]);
  });
});
