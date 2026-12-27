import { conceptTerms } from './business-attribute-terms';
import type { ConceptDocument } from './business.types';

/** BF.6 (#1233): a link is shown as a sentence with the titles of its concepts, an attribute by its title. */
describe('conceptTerms', () => {
  const entity = (name: string, title: string, relationships: ConceptDocument['relationships'] = []): ConceptDocument =>
    ({ name, type: 'EntityType', annotations: { 'knecta:display_name': title }, relationships }) as ConceptDocument;
  const contract = entity('SupplyContract', 'Contract');
  const level = { name: 'RiskLevel', type: 'ValueType' } as ConceptDocument;
  const holds = (over: object) => ({ name: 'holds', roles: [{ concept: 'SupplyContract' }], verbalizes: ['{Vendor} holds {SupplyContract}'], ...over });
  const linkOf = (over: object, documents = [contract, level]) => {
    const document = entity('Vendor', 'Supplier', [holds(over), { name: 'has_risk_level', roles: [{ concept: 'RiskLevel' }], verbalizes: ['{Vendor} has {RiskLevel}'] }]);
    return conceptTerms({ name: 'Vendor', document, mapping: null } as never, new Map([document, ...documents].map((d) => [d.name, d])), new Set()).attributes;
  };

  it.each<[string, object, string]>([
    ['its first sentence', {}, 'Supplier holds Contract'],
    ['a sentence that names a role', { roles: [{ concept: 'SupplyContract', name: 'main' }], verbalizes: ['{Vendor} holds as main {SupplyContract:main}'] }, 'Supplier holds as main Contract'],
    ['its name without one', { name: 'is_party_to', verbalizes: undefined }, 'Supplier is party to Contract'],
    ['its display name without one', { verbalizes: undefined, annotations: { 'knecta:display_name': 'Has signed' } }, 'Supplier has signed Contract'],
  ])('a link: %s', (_what, over, displayName) => {
    expect(linkOf(over)[0]).toMatchObject({ kind: 'relationship', displayName });
  });

  it('an attribute is shown with its concept', () => {
    const [, attribute] = linkOf({});
    expect(attribute).toMatchObject({ kind: 'attribute', title: 'Risk level' });
    expect(attribute.displayName).toBe(`Supplier · ${attribute.title}`);
  });
});
