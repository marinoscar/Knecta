import type { BusinessLayer } from '../../src/ontologies/business/business-ontology-read.service';
import type { ConceptDocument, ConceptMapping } from '../../src/ontologies/business/business.types';

/**
 * A layer with a reference to `Order` in every place one can stand, next to
 * places that only look like one (#713). Some references would not pass
 * validation (cycles, unknown concepts): reads must still answer.
 */
export const REFERENCE_CONCEPTS: ConceptDocument[] = [
  {
    name: 'Order',
    type: 'EntityType',
    extends: ['Document', 'Ghost'],
    description: 'A request to buy. It names itself: Order.',
    identify_by: ['Order.number'],
    requires: ["Order.total > 0 and Order.status <> 'Customer'"],
    annotations: { 'knecta:domain': 'Sales', 'knecta:display_name': ' Sales order ', 'knecta:synonyms': ['purchase', 3] },
    relationships: [
      { name: 'number', roles: [{ concept: 'Integer' }], multiplicity: 'OneToOne', verbalizes: ['{Order} has number {Integer}'] },
      { name: 'placedBy', roles: [{ concept: 'Customer', name: 'buyer' }], multiplicity: 'ManyToOne', verbalizes: ['{Order} is placed by {Customer:buyer}', '{Customer:buyer} places {Order}'] },
      { name: 'total', roles: [{ concept: 'Money' }], multiplicity: 'ManyToOne', verbalizes: ['{Order} has total {Money}'], derived_by: ['sum(OrderLine.amount)'] },
      { name: 'relatesTo', roles: [{ concept: 'Any' }, { concept: 'Unknown' }], verbalizes: ['{Order} relates to {Any} by {Unknown}'] },
      { name: 'isOpen', verbalizes: ['{Order} is open'], requires: ['Order.isOpen implies Order.total > 0'] },
    ],
  },
  {
    name: 'Document',
    type: 'EntityType',
    extends: ['Record'],
    description: 'Anything on paper.',
    annotations: { 'knecta:domain': 'Office' },
    relationships: [{ name: 'issuedOn', roles: [{ concept: 'Date' }], multiplicity: 'ManyToOne', verbalizes: ['{Document} is issued on {Date}'] }],
  },
  // A cycle: Record is a supertype and a subtype of Document.
  {
    name: 'Record',
    type: 'EntityType',
    extends: ['Document', 'Any'],
    relationships: [
      { name: 'keptBy', roles: [{ concept: 'Customer' }], verbalizes: ['{Record} is kept by {Customer}'] },
      { name: 'archived', verbalizes: ['{Record} is archived'], requires: ['Record.archived'] },
    ],
  },
  { name: 'Customer', type: 'EntityType', description: 'Who buys.', annotations: { 'knecta:domain': 'Sales' } },
  { name: 'Money', type: 'ValueType', description: 'An amount.' },
  // References to Order, one place each.
  { name: 'WebOrder', type: 'EntityType', extends: ['Order'], annotations: { 'knecta:domain': 'sales', 'knecta:display_name': 'Web order' } },
  { name: 'ByRole', type: 'EntityType', relationships: [{ name: 'has', roles: [{ concept: 'Order' }], verbalizes: ['{ByRole} has it'] }] },
  { name: 'ByPlaceholder', type: 'EntityType', relationships: [{ name: 'has', verbalizes: ['{ByPlaceholder} holds {Order:first}'] }] },
  { name: 'ByRule', type: 'EntityType', requires: ['ByRule.size > 1', 'exists Order'] },
  { name: 'ByFormula', type: 'EntityType', derived_by: ['Order where Order.total > 100'] },
  { name: 'ByRelationshipRule', type: 'EntityType', relationships: [{ name: 'has', verbalizes: ['{ByRelationshipRule} is'], requires: ['Order.total > 1'] }] },
  { name: 'ByRelationshipFormula', type: 'EntityType', relationships: [{ name: 'has', verbalizes: ['{ByRelationshipFormula} is'], derived_by: ['count(Order)'] }] },
  { name: 'ByObjectMapping', type: 'EntityType' },
  { name: 'ByLinkMapping', type: 'EntityType' },
  { name: 'ByReferent', type: 'EntityType' },
  // Look like references and are not.
  { name: 'OrderLine', type: 'EntityType', relationships: [{ name: 'amount', roles: [{ concept: 'Money' }], verbalizes: ['{OrderLine} has {Money}'] }] },
  { name: 'InLiteral', type: 'EntityType', requires: ["InLiteral.kind = 'Order'", 'InLiteral.Order > 1', 'OrderLine.amount > 1'] },
  { name: 'InDescription', type: 'EntityType', description: 'About an Order.', relationships: [{ name: 'Order', verbalizes: ['{InDescription} Order'] }] },
  { name: 'InExpression', type: 'EntityType' },
  // Names that need escaping in SQL, JSON or a regular expression.
  { name: 'Odd "name" \\ {x} 100%_', type: 'EntityType', extends: ["Peter's"], requires: ["Peter's"] },
  {
    name: "Peter's",
    type: 'EntityType',
    relationships: [{ name: 'has', roles: [{ concept: 'Odd "name" \\ {x} 100%_' }], verbalizes: ["{Peter's} has {Odd \"name\" \\ {x} 100%_}"] }],
  },
  // Also the name of a key in every mapping.
  { name: 'concept', type: 'ValueType' },
];

const referent = (relationship: string, expression: string) => ({ relationship, expression });

export const REFERENCE_MAPPINGS: ConceptMapping[] = [
  {
    concept: 'Order',
    object_mappings: [{ concept: 'Order', referent_mappings: [referent('Order.number', 'orders.id')] }],
    link_mappings: [
      {
        object_mapping: { concept: 'Order', referent_mappings: [referent('Order.number', 'orders.id')] },
        children: [
          { relationship: 'Order.placedBy', object_mapping: { concept: 'Customer', expression: 'orders.customer_id' } },
          { relationship: 'total', object_mapping: { concept: 'Money', expression: 'orders.missing' } },
        ],
      },
    ],
  },
  { concept: 'Customer', object_mappings: [{ expression: 'customers.id' }] },
  { concept: 'Record', object_mappings: [{ expression: 'nowhere.id' }, { expression: 'CUSTOMERS.ID' }] },
  { concept: 'ByObjectMapping', object_mappings: [{ concept: 'Order', expression: 'orders.id' }] },
  {
    concept: 'ByLinkMapping',
    link_mappings: [{ object_mapping: { expression: 'customers.id' }, children: [{ relationship: 'Order.placedBy', children: [{ relationship: 'x' }] }] }],
  },
  {
    concept: 'ByReferent',
    object_mappings: [{ referent_mappings: [{ relationship: 'a', referent_mappings: [referent('Order.number', 'orders.id')] }] }],
  },
  { concept: 'InExpression', object_mappings: [{ expression: 'Order.id' }, { expression: '"Order"' }] },
  { concept: "Peter's", object_mappings: [{ concept: 'Odd "name" \\ {x} 100%_', expression: 'customers.id' }] },
] as unknown as ConceptMapping[];

/** Datasets in both places the model may hold them, one of them twice. */
export const REFERENCE_SEMANTIC_MODEL = {
  semantic_model: [
    { datasets: [{ name: 'orders', fields: [{ name: 'old' }] }, { name: 'Customers', fields: [{ name: 'id' }, { label: 'no name' }] }] },
    { datasets: [{ name: 'orders', description: 'last wins', fields: [{ name: 'id' }, { name: 'customer_id' }] }, { name: 'bare' }] },
  ],
};

export function makeReferenceLayer(ontologyId: string): Pick<BusinessLayer, 'ontology' | 'document' | 'mappings'> {
  return {
    ontology: { id: ontologyId, name: 'References', description: null, semanticModelName: 'references', semanticModel: REFERENCE_SEMANTIC_MODEL },
    document: { version: '0.3.0.dev0', name: 'References', concepts: REFERENCE_CONCEPTS },
    mappings: REFERENCE_MAPPINGS,
  };
}
