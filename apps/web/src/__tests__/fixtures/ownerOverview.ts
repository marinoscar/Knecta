/**
 * An overview shaped like the report of #512: 13 concepts in two domains
 * (7 and 6), one concept without any link and one link between the domains.
 */
import type { BusinessOverview } from '../../services/businessOntology';

const SALES = ['Order', 'Customer', 'Order Line', 'Product', 'Invoice', 'Payment', 'Sales Target'];
const PEOPLE = ['Employee', 'Team', 'Role', 'Contract', 'Absence', 'Office'];

/** Sales: a star around "Order" ("Sales Target" alone). People: a star around "Employee". */
const LINKS: Array<[number, number]> = [
  [0, 1], [0, 2], [0, 3], [0, 4], [0, 5],
  [7, 8], [7, 9], [7, 10], [7, 11], [7, 12],
  [1, 8],
];

export const ownerOverview: BusinessOverview = {
  names: [...SALES, ...PEOPLE],
  domain: [...SALES.map(() => 0), ...PEOPLE.map(() => 1)],
  degree: [...SALES, ...PEOPLE].map((_, i) => LINKS.filter((l) => l.includes(i)).length),
  status: [...SALES, ...PEOPLE].map(() => 3),
  domains: ['Sales', 'People'],
  links: LINKS.flat(),
};
