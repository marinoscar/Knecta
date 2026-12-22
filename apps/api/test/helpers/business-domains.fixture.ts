import { buildOsiModel } from '../../src/benchmarks/packs/knecta-fixture/osi-model';
import { writeDomains } from '../../src/semantic-models/domains/domain-document';

/**
 * The knecta-fixture semantic model with business domains on some datasets
 * (Knecta extension data, SMQ.19). Seeded, the entity concepts are:
 * Sales: Order, OrderItem, Customer, Promotion; Catalog: Product, Category;
 * Operations: Store, Employee, Inventory; no domain: Region, State, DimDate,
 * ProductPromotion.
 */
export const RETAIL_DATASET_DOMAINS: Record<string, string> = {
  orders: 'Sales',
  order_items: 'Sales',
  customers: 'Sales',
  promotions: 'Sales',
  products: 'Catalog',
  categories: 'Catalog',
  stores: 'Operations',
  employees: 'Operations',
  inventory: 'Operations',
};

export function retailModel(assign: Record<string, string> = RETAIL_DATASET_DOMAINS): any {
  const base = JSON.parse(JSON.stringify(buildOsiModel()));
  if (Object.keys(assign).length === 0) return base;
  const domains = [...new Set(Object.values(assign))].map((name) => ({ name, description: '', origin: 'user' as const, status: 'accepted' as const }));
  return writeDomains(base, domains, Object.fromEntries(Object.entries(assign).map(([dataset, domain]) => [dataset, { domain }]))) as any;
}

/** Entity concept name -> domain, as stored (the read copy), in name order. */
export function entityDomains(concepts: any[]): Array<[string, string | null]> {
  return concepts
    .filter((c) => c.type === 'entity')
    .map((c) => [c.name, c.domain ?? null] as [string, string | null])
    .sort((a, b) => (a[0] < b[0] ? -1 : 1));
}
