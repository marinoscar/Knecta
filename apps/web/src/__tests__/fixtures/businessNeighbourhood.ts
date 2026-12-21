/**
 * A small "Sales" neighbourhood in the shape of BO.7 (#209), covering every
 * relationship shape of the business graph: a two-way link, a three-role
 * relationship with a value role, a flag, a loop, a group, a calculated
 * concept and link, an inherited link, an unconnected concept and each
 * data status. Sources name tables, so a test can prove the Business view
 * never shows them.
 */
import type { Neighbourhood, NeighbourhoodConcept } from '../../services/businessOntology';
import type { OntologyGraph } from '../../types';

const concept = (c: Partial<NeighbourhoodConcept> & { name: string }): NeighbourhoodConcept => ({
  displayName: null,
  domain: 'Sales',
  kindOf: [],
  summary: null,
  linkCount: 1,
  attributeCount: 2,
  status: 'mapped',
  calculated: false,
  ...c,
});

export const LONG_DESCRIPTION =
  'A person or company that buys our products, identified by its account number, which may hold several billing addresses and can be served by more than one territory over its life with us.';

export const salesNeighbourhood: Neighbourhood = {
  center: 'Order',
  truncated: false,
  concepts: [
    concept({ name: 'Order', displayName: 'Order', summary: 'A confirmed purchase', linkCount: 4, sources: ['sales.orders', 'sales.order_items'] }),
    concept({
      name: 'Customer',
      summary: LONG_DESCRIPTION,
      status: 'conflicting',
      sources: ['crm.accounts', 'billing.customers'],
      flags: [
        { key: 'Customer.is_active', name: 'is_active', verbalizes: ['{Customer} is active'] },
        { key: 'Customer.is_vip', name: 'is_vip', verbalizes: ['{Customer} is a key account'] },
        { key: 'Customer.is_tax_exempt', name: 'is_tax_exempt', verbalizes: ['{Customer} is tax exempt'] },
      ],
    }),
    concept({ name: 'Product', summary: 'Something we sell', status: 'partial', sources: ['sales.products'] }),
    concept({ name: 'SalesRep', displayName: 'Sales Rep', summary: 'Owns the customer deal', sources: ['hr.sales_reps'] }),
    concept({ name: 'Supplier', summary: 'Provides our products', status: 'none', sources: [] }),
    concept({ name: 'Facility', summary: 'A site that handles goods', sources: ['ops.facilities'] }),
    concept({ name: 'BigOrder', displayName: 'Big Order', summary: 'An order over the threshold', calculated: true, status: null, kindOf: ['Order'] }),
    concept({ name: 'Region', summary: 'Not linked to anything here', linkCount: 0, sources: ['geo.regions'] }),
  ],
  relationships: [
    {
      key: 'Order.placed_by',
      kind: 'link',
      verbalizes: ['{Order} is placed by {Customer}', '{Customer} places {Order}'],
      multiplicity: 'ManyToOne',
      roles: [
        { concept: 'Order', roleName: null, position: 0 },
        { concept: 'Customer', roleName: null, position: 1 },
      ],
      calculated: false,
      status: 'mapped',
    },
    {
      key: 'SalesRep.closed',
      kind: 'link',
      verbalizes: ['{SalesRep} closed {Order} for {Customer} on {Date}'],
      multiplicity: 'ManyToOne',
      roles: [
        { concept: 'SalesRep', roleName: null, position: 0 },
        { concept: 'Order', roleName: null, position: 1 },
        { concept: 'Customer', roleName: null, position: 2 },
        { concept: 'Date', roleName: 'on', position: 3, valueType: true },
      ],
      calculated: false,
      status: 'partial',
    },
    {
      key: 'Facility.feeds',
      kind: 'link',
      verbalizes: ['{Facility} feeds {Facility:downstream}'],
      multiplicity: null,
      roles: [
        { concept: 'Facility', roleName: null, position: 0 },
        { concept: 'Facility', roleName: 'downstream', position: 1 },
      ],
      calculated: false,
      status: 'mapped',
    },
    {
      key: 'Supplier.supplies',
      kind: 'link',
      verbalizes: ['{Supplier} supplies {Product}'],
      multiplicity: null,
      roles: [
        { concept: 'Supplier', roleName: null, position: 0 },
        { concept: 'Product', roleName: null, position: 1 },
      ],
      calculated: false,
      status: 'none',
    },
    {
      key: 'BigOrder.flagged_for',
      kind: 'link',
      verbalizes: ['{BigOrder} is flagged for {SalesRep}'],
      multiplicity: 'ManyToOne',
      roles: [
        { concept: 'BigOrder', roleName: null, position: 0 },
        { concept: 'SalesRep', roleName: null, position: 1 },
      ],
      calculated: true,
      status: null,
    },
    {
      key: 'Order.ships_from',
      kind: 'link',
      verbalizes: ['{BigOrder} ships from {Facility}'],
      multiplicity: 'ManyToOne',
      roles: [
        { concept: 'BigOrder', roleName: null, position: 0 },
        { concept: 'Facility', roleName: null, position: 1 },
      ],
      calculated: false,
      status: 'mapped',
      inheritedFrom: 'Order',
    },
  ],
  groups: [{ id: 'Order.contains', around: 'Order', relationshipKey: 'Order.contains', label: '14 kinds of product line', count: 14 }],
};

/** The dataset graph behind it: metrics use datasets that concepts map. */
export const salesPhysicalGraph: OntologyGraph = {
  nodes: [
    { id: 'd-orders', label: 'Dataset', name: 'sales.orders', properties: {} },
    { id: 'd-reps', label: 'Dataset', name: 'hr.sales_reps', properties: {} },
    { id: 'm-revenue', label: 'Metric', name: 'revenue', properties: { label: 'Revenue' } },
    { id: 'm-aov', label: 'Metric', name: 'average_order_value', properties: { label: 'Average order value' } },
    { id: 'm-quota', label: 'Metric', name: 'quota_attainment', properties: {} },
  ],
  edges: [
    { id: 'u1', source: 'm-revenue', target: 'd-orders', type: 'USES', properties: {} },
    { id: 'u2', source: 'm-aov', target: 'd-orders', type: 'USES', properties: {} },
    { id: 'u3', source: 'm-quota', target: 'd-reps', type: 'USES', properties: {} },
  ],
};
