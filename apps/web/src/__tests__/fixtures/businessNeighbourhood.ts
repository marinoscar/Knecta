/**
 * A small "Sales" neighbourhood in the shape of BO.7 (#209), covering every
 * relationship shape of the business graph: a two-way link, a three-role
 * relationship with a value role, a flag, a loop, a group, a calculated
 * concept and link, an inherited link, an unconnected concept and each
 * data status. Sources name tables, so a test can prove the Business view
 * never shows them.
 */
import type { Neighbourhood, NeighbourhoodConcept } from '../../services/businessOntology';
import type { OntologyGraphOverview } from '../../types';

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

const sentence = (from: string, words: string, to: string): Neighbourhood['relationships'][number] => ({
  key: `${from}.${words.replace(/ /g, '_')}`,
  kind: 'link',
  verbalizes: [`{${from}} ${words} {${to}}`],
  multiplicity: 'ManyToOne',
  roles: [
    { concept: from, roleName: null, position: 0 },
    { concept: to, roleName: null, position: 1 },
  ],
  calculated: false,
  status: 'none',
});

/** A purchasing process described before its data (#1255): few concepts, many links between them, around the one three others link to. */
export const purchasingNeighbourhood: Neighbourhood = {
  center: 'Product',
  truncated: false,
  concepts: [
    concept({ name: 'Product', status: 'none', summary: 'Goods or a service we can buy' }),
    concept({ name: 'SupplierOrder', displayName: 'Supplier order', status: 'none', summary: 'What we ask a supplier to deliver, and by when' }),
    concept({ name: 'SupplierContract', displayName: 'Supplier contract', status: 'none', summary: 'The terms and prices agreed with a supplier for a period' }),
    concept({ name: 'Supplier', status: 'none', summary: 'A company approved to sell to us' }),
    concept({ name: 'SupplierInvoice', displayName: 'Supplier invoice', status: 'none', summary: 'What a supplier charges us' }),
  ],
  relationships: [
    sentence('SupplierOrder', 'asks for', 'Product'),
    sentence('SupplierOrder', 'is placed with', 'Supplier'),
    sentence('SupplierOrder', 'is made under', 'SupplierContract'),
    sentence('SupplierContract', 'is signed with', 'Supplier'),
    sentence('SupplierContract', 'covers', 'Product'),
    sentence('Supplier', 'supplies', 'Product'),
    sentence('SupplierInvoice', 'bills', 'SupplierOrder'),
    sentence('SupplierInvoice', 'is sent by', 'Supplier'),
  ],
  groups: [],
};

/** The business graph of the screenshots (`BUSINESS_HOOD` in scripts/ux-screens/web.mjs): the shape of its cards and lines. */
export const screenshotNeighbourhood: Neighbourhood = {
  center: 'Order',
  truncated: false,
  concepts: ['Territory', 'Customer', 'SalesRep', 'Order', 'Product', 'Return', 'Supplier'].map((name) =>
    concept({ name, summary: name === 'Customer' ? LONG_DESCRIPTION : 'A term of the business' }),
  ),
  relationships: [
    sentence('Customer', 'belongs to', 'Territory'),
    sentence('SalesRep', 'covers', 'Territory'),
    sentence('Customer', 'places', 'Order'),
    sentence('SalesRep', 'closes', 'Order'),
    sentence('Order', 'contains', 'Product'),
    sentence('Order', 'can end in', 'Return'),
    sentence('Supplier', 'supplies', 'Product'),
  ],
  groups: [],
};

/** The overview of the dataset graph behind it: metrics use datasets that concepts map. */
export const salesOverview: Pick<OntologyGraphOverview, 'datasets' | 'metrics'> = {
  datasets: [
    { name: 'sales.orders', label: null, fieldCount: 8 },
    { name: 'hr.sales_reps', label: null, fieldCount: 4 },
  ],
  metrics: [
    { name: 'revenue', label: 'Revenue', datasets: [0] },
    { name: 'average_order_value', label: 'Average order value', datasets: [0] },
    { name: 'quota_attainment', label: null, datasets: [1] },
  ],
};
