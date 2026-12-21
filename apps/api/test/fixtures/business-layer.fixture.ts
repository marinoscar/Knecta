import type {
  BusinessLayer,
  StoredConcept,
} from '../../src/ontologies/business/business-ontology-read.service';
import type { ConceptDocument } from '../../src/ontologies/business/business.types';

/**
 * A small business layer for MCP concept tool tests (BO.14): Customer and
 * Order (domain Sales), Product (domain Catalog), VipCustomer (a kind of
 * Customer) and the value type EmailAddress.
 */
export const SAMPLE_CONCEPTS: ConceptDocument[] = [
  {
    name: 'Customer',
    type: 'EntityType',
    description:
      'A person or company that buys from us. Customers are created at the first order.',
    identify_by: ['Customer.customerId'],
    requires: ['Every Customer has exactly one email address.'],
    annotations: {
      'knecta:domain': 'Sales',
      'knecta:display_name': 'Customer',
      'knecta:synonyms': ['client', 'buyer'],
    },
    relationships: [
      {
        name: 'customerId',
        roles: [{ concept: 'Integer' }],
        multiplicity: 'OneToOne',
        verbalizes: ['{Customer} is identified by {Integer}'],
      },
      {
        name: 'email',
        roles: [{ concept: 'EmailAddress' }],
        multiplicity: 'ManyToOne',
        verbalizes: ['{Customer} has email {EmailAddress}'],
      },
      {
        name: 'isActive',
        verbalizes: ['{Customer} is active'],
      },
    ],
  },
  {
    name: 'Order',
    type: 'EntityType',
    description: 'A request to buy one or more products.',
    annotations: { 'knecta:domain': 'Sales', 'knecta:display_name': 'Sales order' },
    relationships: [
      {
        name: 'placedBy',
        roles: [{ concept: 'Customer', name: 'buyer' }],
        multiplicity: 'ManyToOne',
        verbalizes: ['{Order} is placed by {Customer:buyer}', '{Customer:buyer} places {Order}'],
      },
      {
        name: 'total',
        roles: [{ concept: 'Decimal' }],
        multiplicity: 'ManyToOne',
        verbalizes: ['{Order} has total {Decimal}'],
        derived_by: ['sum of line amounts'],
      },
    ],
  },
  {
    name: 'Product',
    type: 'EntityType',
    description: 'Something we sell.',
    annotations: { 'knecta:domain': 'Catalog' },
  },
  {
    name: 'VipCustomer',
    type: 'EntityType',
    extends: ['Customer'],
    description: 'A customer with more than 100 orders.',
    annotations: { 'knecta:domain': 'Sales', 'knecta:display_name': 'VIP customer' },
  },
  {
    name: 'EmailAddress',
    type: 'ValueType',
    description: 'An email address.',
  },
];

/** A BusinessLayer as BusinessOntologyReadService.loadLayer returns it. */
export function makeBusinessLayer(
  ontologyId: string,
  documents: ConceptDocument[] = SAMPLE_CONCEPTS,
): BusinessLayer {
  const concepts: StoredConcept[] = documents.map((document, position) => ({
    id: `00000000-0000-4000-8000-${String(position + 1).padStart(12, '0')}`,
    name: document.name,
    version: 1,
    origin: 'seeded',
    reviewStatus: 'draft',
    position,
    updatedAt: new Date('2026-12-01T00:00:00Z'),
    document,
    mapping: null,
  }));
  return {
    ontology: { id: ontologyId, name: 'Sales', description: 'Sales data', semanticModelName: 'sales_model' },
    model: null,
    document: { name: 'Sales', concepts: documents },
    concepts,
    mappings: [],
  };
}
