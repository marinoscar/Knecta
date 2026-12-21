import { describe, it, expect } from 'vitest';
import {
  attachKpis,
  buildBusinessElements,
  businessCountText,
  businessLegendEntries,
  countBusinessElements,
  fillSentence,
  flagLabel,
  multiplicityText,
  verbPhrase,
} from '../../../components/ontologies/business/businessGraphModel';
import type { BusinessElement } from '../../../components/ontologies/business/businessGraphModel';
import type { Neighbourhood } from '../../../services/businessOntology';
import { salesNeighbourhood, salesPhysicalGraph } from '../../fixtures/businessNeighbourhood';

const build = (view: 'business' | 'mapping' = 'business', hood: Neighbourhood = salesNeighbourhood) =>
  buildBusinessElements(hood, { view, kpis: attachKpis(hood.concepts, salesPhysicalGraph) });
const byId = (els: BusinessElement[], id: string) => els.find((e) => e.data.id === id);
const classesOf = (el: BusinessElement | undefined) => String(el?.classes ?? '').split(' ');

describe('sentence helpers', () => {
  it('reads the verb between the placeholders', () => {
    expect(verbPhrase('{Well} belongs to {Field}')).toBe('belongs to');
    expect(verbPhrase('{Operator} drilled {Well} with {Rig}')).toBe('drilled \u2026 with \u2026');
    expect(verbPhrase('{Facility} feeds {Facility:downstream}')).toBe('feeds');
  });

  it('fills a sentence with display names and role names', () => {
    expect(fillSentence('{Facility} feeds {Facility:downstream}', (n) => n)).toBe('Facility feeds Facility (downstream)');
    expect(fillSentence('{SalesRep} closes {Order}', (n) => (n === 'SalesRep' ? 'Sales Rep' : n))).toBe('Sales Rep closes Order');
  });

  it('turns a flag into a chip label', () => {
    expect(flagLabel({ name: 'is_offshore', verbalizes: ['{Well} is offshore'] })).toBe('Offshore');
    expect(flagLabel({ name: 'operated_by_us', verbalizes: ['{Well} operated by us'] })).toBe('Operated by us');
    expect(flagLabel({ name: 'is_active', verbalizes: [] })).toBe('Is active');
  });

  it('says the multiplicity in words', () => {
    expect(multiplicityText('ManyToOne', ['Well', 'Field'], 'belongs to')).toBe('Each well belongs to at most one field.');
    expect(multiplicityText('OneToOne', ['Well', 'Permit'], 'has')).toMatch(/at most one permit, and each permit has at most one well/);
    expect(multiplicityText(null, ['Supplier', 'Product'], 'supplies')).toMatch(/any number of product/);
    expect(multiplicityText('ManyToOne', ['Operator', 'Well', 'Rig'], 'drilled')).toBe('For each operator and well, at most one rig.');
  });
});

describe('buildBusinessElements', () => {
  const els = build();

  it('draws a two-way link as one line from the first role, labelled with the verb', () => {
    const edge = byId(els, 'e:Order.placed_by')!;
    expect(edge.data).toMatchObject({ kind: 'link', source: 'c:Order', target: 'c:Customer', label: 'is placed by' });
    expect(edge.data.sentences).toEqual(['Order is placed by Customer', 'Customer places Order']);
    expect(edge.data.multiplicityText).toBe('Each order is placed by at most one customer.');
  });

  it('draws three or more roles as a relationship node joined to each concept, values named inside', () => {
    const pill = byId(els, 'r:SalesRep.closed')!;
    expect(pill.data.kind).toBe('relationshipNode');
    expect(pill.data.title).toBe('closed \u2026 for \u2026 on \u2026');
    expect(pill.data.subtitle).toBe('3 concepts \u00b7 on');
    const roles = els.filter((e) => e.data.kind === 'role' && e.data.relationshipKey === 'SalesRep.closed');
    expect(roles.map((e) => [e.data.source, e.data.target])).toEqual([
      ['c:SalesRep', 'r:SalesRep.closed'],
      ['r:SalesRep.closed', 'c:Order'],
      ['r:SalesRep.closed', 'c:Customer'],
    ]);
    // The value role (a Date) is not drawn as a card
    expect(byId(els, 'c:Date')).toBeUndefined();
  });

  it('draws the same concept twice as a loop with the verb and the role name', () => {
    const loop = byId(els, 'e:Facility.feeds')!;
    expect(loop.data).toMatchObject({ kind: 'loop', source: 'c:Facility', target: 'c:Facility', label: 'feeds (downstream)' });
    expect(classesOf(loop)).toContain('loop');
  });

  it('shows flags as chips, at most two then +N', () => {
    const customer = byId(els, 'c:Customer')!;
    expect(customer.data.flags).toEqual(['Active', 'A key account']);
    expect(customer.data.moreFlags).toBe(1);
  });

  it('draws a large fan-out as a dashed group card joined to its concept', () => {
    const group = byId(els, 'g:Order.contains')!;
    expect(group.data).toMatchObject({ kind: 'group', groupId: 'Order.contains', title: '14 kinds of product line', count: 14 });
    expect(byId(els, 'e:g:Order.contains')!.data).toMatchObject({ source: 'c:Order', target: 'g:Order.contains' });
  });

  it('marks calculated concepts and relationships, which take no status', () => {
    const big = byId(els, 'c:BigOrder')!;
    expect(classesOf(big)).toEqual(expect.arrayContaining(['calculated', 'status-calculated']));
    expect(big.data.status).toBeNull();
    expect(big.data.statusLabel).toBe('Calculated');
    expect(classesOf(byId(els, 'e:BigOrder.flagged_for'))).toContain('calculated');
  });

  it('marks inherited links with their owner', () => {
    const edge = byId(els, 'e:Order.ships_from')!;
    expect(classesOf(edge)).toContain('inherited');
    expect(edge.data.inheritedFrom).toBe('Order');
  });

  it('marks a concept with no link as unconnected and draws it without edges', () => {
    const region = byId(els, 'c:Region')!;
    expect(classesOf(region)).toContain('unconnected');
    expect(els.some((e) => e.group === 'edges' && (e.data.source === 'c:Region' || e.data.target === 'c:Region'))).toBe(false);
  });

  it('draws a lone concept alone', () => {
    const lone: Neighbourhood = { center: 'Region', concepts: [salesNeighbourhood.concepts[7]], relationships: [], groups: [], truncated: false };
    const result = buildBusinessElements(lone, { view: 'business' });
    expect(result.map((e) => e.data.id)).toEqual(['c:Region']);
  });

  it.each([
    ['Order', 'mapped', 'Mapped'],
    ['Product', 'partial', 'Partly mapped'],
    ['Customer', 'conflicting', 'Sources disagree'],
    ['Supplier', 'none', 'No data yet'],
  ])('gives %s the status %s with the label "%s"', (name, status, label) => {
    const el = byId(els, `c:${name}`)!;
    expect(el.data.status).toBe(status);
    expect(el.data.statusLabel).toBe(label);
    expect(classesOf(el)).toContain(`status-${status}`);
  });

  it('marks the centre', () => {
    expect(classesOf(byId(els, 'c:Order'))).toContain('center');
  });

  it('skips a link whose other concept is out of view', () => {
    const hood: Neighbourhood = {
      ...salesNeighbourhood,
      concepts: salesNeighbourhood.concepts.filter((c) => c.name !== 'Customer'),
    };
    expect(byId(build('business', hood), 'e:Order.placed_by')).toBeUndefined();
  });

  it('attaches KPIs to the concept they are measured on, through the mapping', () => {
    const kpis = els.filter((e) => e.group === 'nodes' && e.data.kind === 'kpi');
    expect(kpis.map((e) => [e.data.concept, e.data.title])).toEqual([
      ['Order', 'Revenue'],
      ['Order', 'Average order value'],
      ['SalesRep', 'quota_attainment'],
    ]);
    expect(byId(els, 'e:k:Order:Revenue')!.data).toMatchObject({ kind: 'kpi', source: 'c:Order' });
  });

  it('is deterministic: nodes first, then edges', () => {
    expect(build()).toEqual(build());
    const groups = els.map((e) => e.group);
    expect(groups.indexOf('edges')).toBe(groups.lastIndexOf('nodes') + 1);
  });

  it('labels links with their status in the Mapping view, and keeps the same elements', () => {
    const mapping = build('mapping');
    expect(mapping.map((e) => e.data.id)).toEqual(els.map((e) => e.data.id));
    expect(byId(mapping, 'e:Order.placed_by')!.data.label).toBe('is placed by \u00b7 Mapped');
    expect(byId(mapping, 'e:Supplier.supplies')!.data.label).toBe('supplies \u00b7 No data yet');
    expect(classesOf(byId(mapping, 'c:Order'))).toContain('mapping');
    expect(classesOf(byId(els, 'c:Order'))).not.toContain('mapping');
  });
});

describe('attachKpis', () => {
  it('draws a metric over several datasets once, on the owner of its first dataset', () => {
    const graph = {
      nodes: [
        { id: 'a', label: 'Dataset' as const, name: 'sales.returns', properties: {} },
        { id: 'b', label: 'Dataset' as const, name: 'sales.orders', properties: {} },
        { id: 'm', label: 'Metric' as const, name: 'return_rate', properties: { label: 'Return rate' } },
      ],
      edges: [
        { id: 'u1', source: 'm', target: 'a', type: 'USES', properties: {} },
        { id: 'u2', source: 'm', target: 'b', type: 'USES', properties: {} },
      ],
    };
    const concepts = [
      { ...salesNeighbourhood.concepts[0], name: 'Order', sources: ['sales.orders'] },
      { ...salesNeighbourhood.concepts[2], name: 'Return', sources: ['sales.returns'] },
    ];
    expect(attachKpis(concepts, graph)).toEqual({ Return: ['Return rate'] });
  });

  it('returns nothing without a graph', () => {
    expect(attachKpis(salesNeighbourhood.concepts, null)).toEqual({});
  });

  it('gives a KPI once, to the concept whose first source is the dataset', () => {
    const concepts = [
      { ...salesNeighbourhood.concepts[1], name: 'A', sources: ['x', 'sales.orders'] },
      { ...salesNeighbourhood.concepts[0], name: 'B', sources: ['sales.orders'] },
    ];
    expect(attachKpis(concepts, salesPhysicalGraph)).toEqual({ B: ['Revenue', 'Average order value'] });
  });
});

describe('counts and legend', () => {
  it('counts concepts, relationships, KPIs and statuses', () => {
    const counts = countBusinessElements(build());
    expect(counts).toMatchObject({ concepts: 8, relationships: 6, kpis: 3, calculated: 1 });
    expect(counts.status).toEqual({ mapped: 4, partial: 1, conflicting: 1, none: 1 });
    expect(businessCountText(counts, 'business')).toBe('8 concepts \u00b7 6 relationships \u00b7 3 KPIs');
    expect(businessCountText(counts, 'mapping')).toBe('4 mapped \u00b7 1 partial \u00b7 1 conflicting \u00b7 1 no data');
    expect(businessCountText(counts, 'business', true)).toMatch(/more not shown$/);
  });

  it('lists only what is drawn', () => {
    expect(businessLegendEntries(build()).map((e) => e.key)).toEqual([
      'concept',
      'calculated',
      'kpi',
      'relationship',
      'relationshipNode',
      'calculatedLink',
      'inherited',
      'group',
      'status-mapped',
      'status-partial',
      'status-conflicting',
      'status-none',
    ]);
    const lone: Neighbourhood = { center: 'Region', concepts: [salesNeighbourhood.concepts[7]], relationships: [], groups: [], truncated: false };
    expect(businessLegendEntries(buildBusinessElements(lone, { view: 'business' })).map((e) => e.label)).toEqual(['Business concept', 'Mapped']);
  });
});
