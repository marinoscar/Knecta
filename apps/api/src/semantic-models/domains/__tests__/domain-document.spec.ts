/** SMQ.19 (#482): reading and writing the domains of an Ossie document. */
import { shopModel } from '../../elements/__tests__/fixtures';
import { checkOssieDocument } from '../../agent/osi/ossie-document';
import { validateAndFixModel } from '../../agent/validation/structural-validator';
import { OssieSchemaValidator } from '../../agent/osi/ossie-schema-validator';
import { readKnectaExtension, setKnectaValues } from '../../agent/osi/knecta-extensions';
import {
  DomainEntry,
  domainDatasets,
  domainRelationshipPairs,
  firstSentence,
  readDomains,
  validateDomainState,
  writeDomains,
} from '../domain-document';

function stored(): any {
  const raw = shopModel();
  validateAndFixModel(raw);
  return checkOssieDocument(raw).document;
}

const entry = (name: string, extra: Partial<DomainEntry> = {}): DomainEntry => ({
  name,
  description: `${name} things`,
  origin: 'ai',
  status: 'suggested',
  ...extra,
});

describe('domain document (SMQ.19)', () => {
  it('reads an empty state from a document without domains', () => {
    const s = readDomains(stored());
    expect(s.domains).toEqual([]);
    expect(s.assignments).toEqual({ customers: { domain: null }, orders: { domain: null }, notes: { domain: null } });
  });

  it('round-trips domains and assignments', () => {
    const domains = [entry('Sales'), entry('Other', { origin: 'user', status: 'edited' })];
    const written = writeDomains(stored(), domains, {
      orders: { domain: 'Sales', reason: 'It sells.' },
      customers: { domain: 'sales' },
    });
    const s = readDomains(written);
    expect(s.domains).toEqual(domains);
    expect(s.assignments.orders).toEqual({ domain: 'Sales', reason: 'It sells.' });
    // the letter case of the list is used
    expect(s.assignments.customers).toEqual({ domain: 'Sales' });
    expect(s.assignments.notes).toEqual({ domain: null });
  });

  it('does not mutate its input', () => {
    const doc = stored();
    const before = JSON.stringify(doc);
    writeDomains(doc, [entry('Sales')], { orders: { domain: 'Sales' } });
    expect(JSON.stringify(doc)).toBe(before);
  });

  it('removing a domain from the list unassigns its datasets', () => {
    const doc = writeDomains(stored(), [entry('Sales'), entry('Ops')], { orders: { domain: 'Sales', reason: 'r' }, notes: { domain: 'Ops' } });
    const next: any = writeDomains(doc, [entry("Ops")], {});
    const s = readDomains(next);
    expect(s.assignments.orders).toEqual({ domain: null });
    expect(s.assignments.notes.domain).toBe('Ops');
    expect(readKnectaExtension(next.semantic_model[0].datasets.find((d: any) => d.name === 'orders'))).not.toHaveProperty('domain_reason');
  });

  it('keeps the reason of an unchanged domain and drops it when the dataset moves', () => {
    const doc = writeDomains(stored(), [entry('Sales'), entry('Ops')], { orders: { domain: 'Sales', reason: 'r' } });
    expect(readDomains(writeDomains(doc, [entry('Sales'), entry('Ops')], { orders: { domain: 'Sales' } })).assignments.orders.reason).toBe('r');
    expect(readDomains(writeDomains(doc, [entry('Sales'), entry('Ops')], { orders: { domain: 'Ops' } })).assignments.orders).toEqual({ domain: 'Ops' });
  });

  it('removes the extension when nothing is left, leaving no empty custom_extensions', () => {
    const raw = { semantic_model: [{ name: 'm', datasets: [{ name: 'a', source: 'db.s.a', fields: [] }] }] };
    const withD = writeDomains(raw, [entry('X')], { a: { domain: 'X' } }) as any;
    expect(withD.semantic_model[0].custom_extensions).toBeDefined();
    const without = writeDomains(withD, [], {}) as any;
    expect(without.semantic_model[0].custom_extensions).toBeUndefined();
    expect(without.semantic_model[0].datasets[0].custom_extensions).toBeUndefined();
  });

  it('synthesises an entry for a dataset that names a missing domain', () => {
    const doc = stored();
    setKnectaValues(doc.semantic_model[0].datasets[0], { domain: 'Hand made' });
    const s = readDomains(doc);
    expect(s.domains).toEqual([{ name: 'Hand made', description: '', origin: 'user', status: 'edited' }]);
    expect(s.assignments[doc.semantic_model[0].datasets[0].name].domain).toBe('Hand made');
  });

  it('reads a hand-edited list tolerantly: skips nameless entries, keeps the first duplicate', () => {
    const doc = stored();
    setKnectaValues(doc.semantic_model[0], {
      domains: [{ name: 'A', origin: 'bogus', status: 'bogus' }, { name: '  ' }, { name: 'a', description: 'dup' }, 5],
    });
    const s = readDomains(doc);
    expect(s.domains).toEqual([{ name: 'A', description: '', origin: 'user', status: 'suggested' }]);
  });

  it('a stored document with domains passes the Ossie schema validator', () => {
    const doc = writeDomains(stored(), [entry('Sales')], { orders: { domain: 'Sales', reason: 'r' }, customers: { domain: 'Sales' } });
    const result = new OssieSchemaValidator().validate(doc);
    expect(result.problems).toEqual([]);
    expect(result.valid).toBe(true);
  });

  describe('validateDomainState', () => {
    const names = ['orders', 'customers'];
    it('is empty for a valid state', () => {
      expect(validateDomainState([{ name: 'Sales' }], { orders: { domain: 'sales' }, customers: { domain: null } }, names)).toEqual([]);
    });
    it('reports empty, long and duplicate names and long descriptions', () => {
      const p = validateDomainState(
        [{ name: ' ' }, { name: 'x'.repeat(61) }, { name: 'Dup' }, { name: 'dup' }, { name: 'D', description: 'y'.repeat(301) }],
        {},
        names,
      );
      expect(p.map((x) => x.pointer)).toEqual(['/domains/0/name', '/domains/1/name', '/domains/3/name', '/domains/4/description']);
    });
    it('reports an unknown dataset and an unknown domain', () => {
      const p = validateDomainState([{ name: 'Sales' }], { ghost: { domain: 'Sales' }, orders: { domain: 'Nope' } }, names);
      expect(p.map((x) => x.pointer)).toEqual(['/assignments/ghost', '/assignments/orders']);
    });
  });

  it('reads datasets with schema, table and a one-sentence description, and relationship pairs once', () => {
    const doc = stored();
    doc.semantic_model[0].datasets[0].description = 'First sentence. Second one.';
    doc.semantic_model[0].relationships.push({ ...doc.semantic_model[0].relationships[0], name: 'again' });
    const ds = domainDatasets(doc);
    expect(ds[0]).toMatchObject({ name: 'customers', schema: 'public', table: 'customers', description: 'First sentence.', label: 'Customers' });
    expect(domainRelationshipPairs(doc)).toEqual([{ from: 'orders', to: 'customers' }]);
    expect(firstSentence('a'.repeat(300), 10)).toHaveLength(10);
  });
});
