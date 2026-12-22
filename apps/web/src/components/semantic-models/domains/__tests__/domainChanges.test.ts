import { describe, it, expect } from 'vitest';
import {
  acceptAllBody,
  acceptBody,
  addBody,
  applySuggestionBody,
  domainFormProblem,
  editBody,
  mergeBody,
  moveBody,
  planSuggestion,
  removeBody,
  sameDomain,
} from '../domainChanges';
import type { DomainDataset, DomainSuggestion, DomainsView, ModelDomain, SuggestedDataset } from '../../../../services/semanticModelDomains';

const domain = (name: string, status: ModelDomain['status'], over: Partial<ModelDomain> = {}): ModelDomain => ({
  name,
  description: `${name} things`,
  origin: 'schema',
  status,
  datasetCount: 0,
  ...over,
});
const dataset = (name: string, d: string | null): DomainDataset => ({ name, label: null, schema: null, description: '', domain: d, reason: null });

function view(): DomainsView {
  return {
    modelVersion: 4,
    domains: [domain('Sales', 'suggested'), domain('Purchasing', 'accepted'), domain('People', 'edited')],
    unassignedCount: 1,
    datasets: [dataset('orders', 'Sales'), dataset('vendors', 'Purchasing'), dataset('staff', 'People'), dataset('misc', null), dataset('invoices', 'Sales')],
  };
}

const names = (body: { domains: { name: string }[] }) => body.domains.map((d) => d.name);
const ALL = ['Sales', 'Purchasing', 'People'];

describe('sameDomain', () => {
  it('ignores case and outer spaces and treats null as empty', () => {
    expect(sameDomain(' sales ', 'SALES')).toBe(true);
    expect(sameDomain('Sales', 'Purchasing')).toBe(false);
    expect(sameDomain(null, null)).toBe(true);
    expect(sameDomain(null, 'Sales')).toBe(false);
  });
});

describe('accept bodies', () => {
  it('accepts only the named suggested domain and lists every domain', () => {
    const body = acceptBody(view(), ['sales', 'Purchasing']);
    expect(names(body)).toEqual(ALL);
    expect(body.domains[0]).toEqual({ name: 'Sales', status: 'accepted' });
    // Purchasing is already accepted: listed by name alone
    expect(body.domains[1]).toEqual({ name: 'Purchasing' });
    expect(body.assignments).toEqual([]);
  });

  it('accepts every suggested domain, never an accepted or edited one', () => {
    const body = acceptAllBody(view());
    expect(body.domains).toEqual([{ name: 'Sales', status: 'accepted' }, { name: 'Purchasing' }, { name: 'People' }]);
  });
});

describe('editBody', () => {
  it('renames with previousName, trims, and keeps the others', () => {
    const body = editBody(view(), 'Sales', { name: '  Revenue ', description: ' Money in ' });
    expect(body.domains).toEqual([{ name: 'Revenue', description: 'Money in', previousName: 'Sales' }, { name: 'Purchasing' }, { name: 'People' }]);
  });

  it('sends previousName also when only the description changes', () => {
    const body = editBody(view(), 'sales', { name: 'Sales', description: 'x' });
    expect(body.domains[0]).toEqual({ name: 'Sales', description: 'x', previousName: 'Sales' });
  });
});

describe('addBody / removeBody', () => {
  it('adds a trimmed domain after all current ones', () => {
    const body = addBody(view(), { name: ' Finance ', description: ' d ' });
    expect(names(body)).toEqual([...ALL, 'Finance']);
    expect(body.domains[3]).toEqual({ name: 'Finance', description: 'd' });
  });

  it('removes only the named domain, others stay', () => {
    const body = removeBody(view(), 'people');
    expect(names(body)).toEqual(['Sales', 'Purchasing']);
    expect(body.assignments).toEqual([]);
  });
});

describe('mergeBody', () => {
  it('removes the source and moves its datasets', () => {
    const body = mergeBody(view(), 'Sales', 'Purchasing');
    expect(names(body)).toEqual(['Purchasing', 'People']);
    expect(body.assignments).toEqual([
      { dataset: 'orders', domain: 'Purchasing' },
      { dataset: 'invoices', domain: 'Purchasing' },
    ]);
  });
});

describe('moveBody', () => {
  it('lists every domain and skips datasets already there', () => {
    const body = moveBody(view(), ['orders', 'vendors', 'misc'], 'Purchasing');
    expect(names(body)).toEqual(ALL);
    expect(body.assignments).toEqual([
      { dataset: 'orders', domain: 'Purchasing' },
      { dataset: 'misc', domain: 'Purchasing' },
    ]);
  });

  it('moves to none with null and skips already unassigned', () => {
    const body = moveBody(view(), ['orders', 'misc'], null);
    expect(body.assignments).toEqual([{ dataset: 'orders', domain: null }]);
  });
});

describe('domainFormProblem', () => {
  const v = view();
  it('accepts a good form', () => expect(domainFormProblem(v, { name: 'Finance', description: '' }, null)).toBeNull());
  it('needs a name', () => expect(domainFormProblem(v, { name: '  ', description: '' }, null)?.name).toMatch(/needs a name/));
  it('limits the name to 60 characters', () => expect(domainFormProblem(v, { name: 'x'.repeat(61), description: '' }, null)?.name).toMatch(/60/));
  it('limits the description to 300 characters', () => expect(domainFormProblem(v, { name: 'A', description: 'y'.repeat(301) }, null)?.description).toMatch(/300/));
  it('refuses a name another domain has, in any case', () => expect(domainFormProblem(v, { name: 'sales', description: '' }, null)?.name).toMatch(/already/));
  it('lets an edit keep its own name', () => expect(domainFormProblem(v, { name: 'SALES', description: '' }, 'Sales')).toBeNull());
  it('refuses renaming onto another domain', () => expect(domainFormProblem(v, { name: 'People', description: '' }, 'Sales')?.name).toMatch(/already/));
});

// ------------------------------------------------------------------ suggestions

const sds = (name: string, domainName: string | null, reason: string | null = null, current: string | null = null): SuggestedDataset => ({
  ...dataset(name, domainName),
  reason,
  currentDomain: current,
});

function suggestion(over: Partial<DomainSuggestion> = {}): DomainSuggestion {
  return {
    modelVersion: 4,
    domains: [
      { ...domain('Sales', 'suggested', { origin: 'ai' }), existing: true },
      { ...domain('Finance', 'suggested', { origin: 'ai', description: 'Money' }), existing: false },
      { ...domain('Logistics', 'suggested', { origin: 'schema', description: 'Shipping' }), existing: false },
    ],
    unassignedCount: 0,
    datasets: [
      sds('orders', 'Sales'), // unchanged
      sds('vendors', 'Finance', '  Pays vendors  '), // kept: Purchasing accepted
      sds('staff', null), // People edited -> none, kept
      sds('misc', 'Logistics', 'Ships goods'), // unassigned -> ticked
      sds('invoices', 'Finance', 'Billing'), // Sales suggested -> ticked
      sds('ghost', 'Finance'), // not in the view
    ],
    assignments: [],
    report: { answer: 'suggested', suggested: 3, fromSchema: 1, fromAi: 2, unassignedDatasets: 0, droppedNames: 0 },
    usage: { promptTokens: 1, completionTokens: 1 },
    ...over,
  };
}

describe('planSuggestion', () => {
  const plan = planSuggestion(view(), suggestion());

  it('ticks datasets with no domain or in a suggested domain, not accepted or edited ones', () => {
    expect([...plan.defaultSelected].sort()).toEqual(['invoices', 'misc']);
  });

  it('marks accepted or edited sources as kept', () => {
    const all = plan.groups.flatMap((g) => g.changes);
    expect(all.find((c) => c.dataset.name === 'vendors')?.kept).toBe(true);
    expect(all.find((c) => c.dataset.name === 'staff')?.kept).toBe(true);
    expect(all.find((c) => c.dataset.name === 'misc')?.kept).toBe(false);
    expect(all.find((c) => c.dataset.name === 'invoices')?.kept).toBe(false);
  });

  it('counts unchanged datasets, drops unknown ones, groups by domain with the none group last', () => {
    expect(plan.unchanged).toBe(1);
    expect(plan.groups.flatMap((g) => g.changes.map((c) => c.dataset.name))).not.toContain('ghost');
    expect(plan.groups.map((g) => g.domain?.name ?? null)).toEqual(['Finance', 'Logistics', null]);
    expect(plan.groups[0].domain).toMatchObject({ existing: false, origin: 'ai' });
  });

  it('omits groups with no change', () => {
    expect(plan.groups.find((g) => g.domain?.name === 'Sales')).toBeUndefined();
  });

  it('builds a group for a domain the suggestion did not list', () => {
    const p = planSuggestion(view(), suggestion({ domains: [], datasets: [sds('misc', 'Purchasing')] }));
    expect(p.groups[0].domain).toMatchObject({ name: 'Purchasing', existing: true });
  });
});

describe('applySuggestionBody', () => {
  const v = view();
  const plan = planSuggestion(v, suggestion());

  it('lists every current domain, adds new ones only for ticked datasets, origin ai only for ai', () => {
    const body = applySuggestionBody(v, plan, new Set(['misc', 'invoices']));
    expect(names(body)).toEqual([...ALL, 'Finance', 'Logistics']);
    expect(body.domains[3]).toEqual({ name: 'Finance', description: 'Money', origin: 'ai' });
    // Logistics was suggested with origin schema: no origin sent
    expect(body.domains[4]).toEqual({ name: 'Logistics', description: 'Shipping' });
    expect(body.domains.slice(0, 3)).toEqual([{ name: 'Sales' }, { name: 'Purchasing' }, { name: 'People' }]);
  });

  it('carries the trimmed reason and writes nothing for unticked datasets', () => {
    const body = applySuggestionBody(v, plan, new Set(['vendors', 'misc']));
    expect(body.assignments).toEqual([
      { dataset: 'vendors', domain: 'Finance', reason: 'Pays vendors' },
      { dataset: 'misc', domain: 'Logistics', reason: 'Ships goods' },
    ]);
  });

  it('does not add a domain nobody ticked', () => {
    const body = applySuggestionBody(v, plan, new Set(['misc']));
    expect(names(body)).toEqual([...ALL, 'Logistics']);
  });

  it('truncates a reason to 200 characters and omits an empty one', () => {
    const p = planSuggestion(v, suggestion({ datasets: [sds('misc', 'Logistics', 'z'.repeat(250)), sds('invoices', 'Logistics', '   ')] }));
    const body = applySuggestionBody(v, p, new Set(['misc', 'invoices']));
    expect(body.assignments[0].reason).toHaveLength(200);
    expect(body.assignments[1]).toEqual({ dataset: 'invoices', domain: 'Logistics' });
  });

  it('sends no reason when the target is no domain', () => {
    const body = applySuggestionBody(v, plan, new Set(['staff']));
    expect(body.assignments).toEqual([{ dataset: 'staff', domain: null }]);
  });

  it('does not add origin ai to a domain the model already has', () => {
    const p = planSuggestion(v, suggestion({ datasets: [sds('misc', 'Sales', 'r')] }));
    const body = applySuggestionBody(v, p, new Set(['misc']));
    expect(names(body)).toEqual(ALL);
    expect(body.domains.every((d) => !('origin' in d))).toBe(true);
  });
});
