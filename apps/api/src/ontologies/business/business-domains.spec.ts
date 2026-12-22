import {
  MAX_DOMAIN_NAME_LENGTH,
  cleanDomainName,
  conceptDomain,
  existingSpelling,
  listDocumentDomains,
  listDomains,
  withDomain,
} from './business-domains';
import type { ConceptDocument } from './business.types';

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
    expect(existingSpelling(docs, 'HUMAN RESOURCES')).toBe('Human resources');
  });

  it('returns the given name when it is already a spelling in use, or when no domain matches', () => {
    expect(existingSpelling(docs, 'sales')).toBe('sales');
    expect(existingSpelling(docs, 'Finance')).toBe('Finance');
  });

  it('picks the first by code point when several spellings exist and none is the given one', () => {
    expect(existingSpelling(docs, 'SALES')).toBe('Sales');
  });

  it('ignores the domain named by `except` (a rename away from it)', () => {
    expect(existingSpelling([doc('A', 'Sales')], 'SALES', 'Sales')).toBe('SALES');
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
    expect(list).toEqual({ domains: [{ name: 'Finance', concepts: 1 }, { name: 'Sales', concepts: 2 }], unassigned: 1 });
  });

  it('a row may stand for several concepts (group by)', () => {
    expect(listDomains([{ type: 'entity', domain: 'A', count: 40 }, { type: 'entity', domain: null, count: 7 }, { type: 'value', domain: null, count: 99 }])).toEqual({
      domains: [{ name: 'A', concepts: 40 }],
      unassigned: 7,
    });
  });

  it('is empty for no rows', () => {
    expect(listDomains([])).toEqual({ domains: [], unassigned: 0 });
  });

  it('works over concept documents; value types are never counted', () => {
    const list = listDocumentDomains([doc('A', 'Sales'), doc('B'), { name: 'V', type: 'ValueType', annotations: { 'knecta:domain': 'Sales' } } as ConceptDocument]);
    expect(list).toEqual({ domains: [{ name: 'Sales', concepts: 1 }], unassigned: 1 });
  });
});
