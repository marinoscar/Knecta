/** SMQ.19 (#482): the sanitising of the `domains` model answer. */
import { sanitiseDomainSuggestion } from '../suggest-domains-output';

const NAMES = ['orders', 'customers', 'products', 'logs'];
const d = (name: string, datasets: Array<[string, string?]>, description = 'Desc') => ({
  name,
  description,
  datasets: datasets.map(([n, reason]) => ({ name: n, reason: reason ?? 'because' })),
});

function ok(candidate: unknown, max = 12, names = NAMES) {
  const r = sanitiseDomainSuggestion(candidate, names, max);
  if (!r.ok) throw new Error(`expected ok: ${r.error}`);
  return r;
}

describe('sanitiseDomainSuggestion (SMQ.19)', () => {
  it('rejects an answer that does not match the schema', () => {
    const r = sanitiseDomainSuggestion({ domains: 'x' }, NAMES, 12);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.length).toBeGreaterThan(0);
  });

  it('drops an unknown dataset and counts it', () => {
    const r = ok({ domains: [d('Sales', [['orders'], ['ghost']])], unassigned: ['phantom'] });
    expect(r.domains[0].datasets.map((x) => x.name)).toEqual(['orders']);
    expect(r.counts.droppedNames).toBe(2);
  });

  it('forgives the letter case of a dataset name and uses the real one', () => {
    const r = ok({ domains: [d('Sales', [['ORDERS']])], unassigned: [] });
    expect(r.domains[0].datasets[0].name).toBe('orders');
  });

  it('keeps the first domain of a dataset named twice', () => {
    const r = ok({ domains: [d('Sales', [['orders']]), d('Ops', [['orders'], ['customers']])], unassigned: [] });
    expect(r.domains.find((x) => x.name === 'Sales')!.datasets.map((x) => x.name)).toEqual(['orders']);
    expect(r.domains.find((x) => x.name === 'Ops')!.datasets.map((x) => x.name)).toEqual(['customers']);
    expect(r.counts.duplicateDatasets).toBe(1);
  });

  it('removes an empty domain and counts it', () => {
    const r = ok({ domains: [d('Sales', [['orders']]), d('Empty', []), d('Ghosts', [['nope']])], unassigned: [] });
    expect(r.domains.map((x) => x.name)).toEqual(['Sales']);
    expect(r.counts.emptyDomains).toBe(2);
  });

  it('merges domains whose names differ only in letter case into the first', () => {
    const r = ok({ domains: [d('Sales', [['orders']]), d('sales', [['customers']])], unassigned: [] });
    expect(r.domains).toHaveLength(1);
    expect(r.domains[0].name).toBe('Sales');
    expect(r.domains[0].datasets.map((x) => x.name)).toEqual(['orders', 'customers']);
    expect(r.counts.mergedDomains).toBe(1);
  });

  it('dissolves the smallest domains over max into unassigned', () => {
    const r = ok(
      {
        domains: [d('Big', [['orders'], ['customers']]), d('Small', [['products']]), d('Tiny', [['logs']])],
        unassigned: [],
      },
      2,
    );
    expect(r.domains.map((x) => x.name)).toEqual(['Big', 'Small']);
    expect(r.counts.dissolvedDomains).toBe(1);
    expect(r.unassigned).toEqual(['logs']);
  });

  it('puts every dataset in exactly one domain or in unassigned', () => {
    const r = ok({ domains: [d('Sales', [['orders']])], unassigned: ['logs'] });
    expect(r.unassigned).toEqual(['customers', 'products', 'logs']);
  });

  it('truncates a reason at 200, a name at 60 and a description at 300', () => {
    const r = ok({
      domains: [d('N'.repeat(100), [['orders', 'r'.repeat(500)]], 'x'.repeat(900))],
      unassigned: [],
    });
    expect(r.domains[0].datasets[0].reason).toHaveLength(200);
    expect(r.domains[0].name).toHaveLength(60);
    expect(r.domains[0].description).toHaveLength(300);
  });
});
