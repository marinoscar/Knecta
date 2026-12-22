/**
 * The text painted over the canvas in a downloaded picture (#537): concept
 * cards, attribute cards, and the Overview's domain titles and names, on a
 * recording canvas; and the attributes asked for a picture.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createTheme } from '@mui/material';
import type { Core } from 'cytoscape';

vi.mock('../../../services/businessOntology', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../services/businessOntology')>()),
  getConceptAttributes: vi.fn(),
}));

import { getConceptAttributes } from '../../../services/businessOntology';
import type { BusinessOverview, ConceptAttribute } from '../../../services/businessOntology';
import { chipWidths, conceptCardPainter, paintConceptCard } from '../../../components/ontologies/business/conceptCardPaint';
import { CARD, MONO_FONT, conceptCard, statusColors } from '../../../components/ontologies/business/businessGraphStyle';
import { loadAttributes, placeNames, conceptOrder, labelMeasures } from '../../../components/ontologies/business/overviewLabels';
import type { AttributeCache, AttributeState } from '../../../components/ontologies/business/overviewLabels';
import { overviewPainter, paintAttributeCard, placeExportLabels, rowWidths } from '../../../components/ontologies/business/overviewPaint';
import { ATTRIBUTE_CARD, computeOverviewLayout } from '../../../components/ontologies/business/overviewLayout';
import type { OverviewLayout, OverviewShow } from '../../../components/ontologies/business/overviewLayout';
import { MAX_NAMES_IN_VIEW, boxesOverlap } from '../../../components/ontologies/business/overviewModel';
import type { PaintInfo } from '../../../components/ontologies/graph/graphPng';
import { FakeCy } from '../../helpers/cytoscapeMock';
import { asCtx, recordingContext, textsOf } from '../../helpers/canvasStubs';
import { ownerOverview } from '../../fixtures/ownerOverview';

const theme = createTheme();
const p = theme.palette;

/** Card data as the graph holds it: the model's data plus the measured card. */
function cardData(data: Record<string, unknown>) {
  const card = conceptCard(data, 'Inter', () => (text) => text.length * 6);
  return { kind: 'concept', ...data, card };
}

const business = cardData({
  title: 'Customer order',
  view: 'business',
  description: 'A request from a customer to buy products.',
  flags: ['Key', 'Core'],
  moreFlags: 2,
  status: 'partial',
  statusLabel: 'Partial',
  calculated: true,
});

function paintCard(data: Record<string, unknown>) {
  const ctx = recordingContext();
  paintConceptCard(asCtx(ctx), data, theme);
  return { ctx, texts: textsOf(ctx), joined: textsOf(ctx).map((t) => t.text).join('|') };
}

describe('paintConceptCard', () => {
  it('paints title, description, chips with +N, the Calculated chip and the status', () => {
    const { ctx, texts, joined } = paintCard(business);
    const title = texts.filter((t) => t.font!.startsWith(`${CARD.title.weight} ${CARD.title.size}px`));
    expect(title.map((t) => t.text).join(' ')).toBe('Customer order');
    expect(joined).toContain('A request from a customer');
    for (const text of ['Calculated', 'Key', 'Core', '+2', 'Partial']) expect(texts.map((t) => t.text)).toContain(text);
    // Top to bottom as on screen: title, body, chips, status.
    const y = (s: string) => texts.find((t) => t.text!.startsWith(s))!.y;
    expect(y('A request')).toBeGreaterThan(title.at(-1)!.y);
    expect(y('Key')).toBeGreaterThan(y('A request'));
    expect(y('Partial')).toBeGreaterThan(y('Key'));
    // Every line is inside the card.
    for (const t of texts) {
      expect(t.x).toBeGreaterThanOrEqual(0);
      expect(t.x + t.width!).toBeLessThanOrEqual(business.card.width);
      expect(t.y).toBeLessThanOrEqual(business.card.height);
    }
    // The status dot is filled with the status colour.
    const dot = ctx.ops.filter((o) => o.op === 'fill' && o.path![0]?.kind === 'arc');
    expect(dot.map((d) => d.color)).toEqual([statusColors(theme).partial]);
  });

  it('paints the mapped sources in monospace in the Mapping view, without chips', () => {
    const data = cardData({ title: 'Order', view: 'mapping', sources: ['sales.orders', 'sales.order_lines', 'crm.orders'], flags: ['Key'], moreFlags: 1, status: 'mapped', statusLabel: 'Mapped' });
    const { texts } = paintCard(data);
    const sources = texts.filter((t) => t.font!.includes(MONO_FONT));
    expect(sources.map((t) => t.text)).toEqual(['sales.orders', 'sales.order_lines +1']);
    expect(texts.map((t) => t.text)).not.toContain('Key');
    expect(texts.map((t) => t.text)).not.toContain('Calculated');
    expect(texts.map((t) => t.text)).toContain('Mapped');
  });

  it('draws a concept with no data in the muted colour with a hollow dot', () => {
    const data = cardData({ title: 'Vendor', view: 'business', description: '', status: 'none', statusLabel: 'No data yet' });
    const { ctx, texts } = paintCard(data);
    expect(texts.map((t) => t.text)).toEqual(['Vendor', 'No data yet']);
    expect(texts[0].color).toBe(p.text.secondary);
    const arcs = (op: string) => ctx.ops.filter((o) => o.op === op && o.path![0]?.kind === 'arc');
    expect(arcs('fill')).toHaveLength(0);
    expect(arcs('stroke').map((o) => o.color)).toEqual([statusColors(theme).none]);
  });

  it('paints nothing for data without a card', () => {
    expect(paintCard({ kind: 'concept' }).ctx.ops).toEqual([]);
  });

  it('shrinks the chips of a full row together, never wider than one chip may be', () => {
    expect(chipWidths([50, 60], 200)).toEqual([50, 60]);
    expect(chipWidths([500], 400)).toEqual([CARD.chips.maxWidth]);
    const widths = chipWidths([100, 100, 100], 200);
    expect(widths.reduce((a, b) => a + b, 0) + 2 * CARD.chips.gap).toBeCloseTo(200, 6);
  });

  it('paints the cards inside the area, each at its node, and owns their canvas text', () => {
    const cy = new FakeCy({});
    cy.add([
      { data: { id: 'a', ...business }, position: { x: 500, y: 300 } },
      { data: { id: 'far', ...cardData({ title: 'Elsewhere', view: 'business', statusLabel: '' }) }, position: { x: 90000, y: 0 } },
      { data: { id: 'g', kind: 'group', title: 'More' }, position: { x: 0, y: 0 } },
    ]);
    const painter = conceptCardPainter(theme);
    expect(painter.ownsText!(business)).toBe(true);
    expect(painter.ownsText!({ kind: 'group' })).toBe(false);
    const ctx = recordingContext();
    painter.paint(asCtx(ctx), { cy: cy as unknown as Core, area: { x1: 0, y1: 0, x2: 1000, y2: 600 }, scale: 1, longEdge: 3840 });
    const texts = textsOf(ctx);
    expect(texts.map((t) => t.text)).not.toContain('Elsewhere');
    const left = 500 - business.card.width / 2;
    expect(Math.min(...texts.map((t) => t.x))).toBe(left + CARD.paddingX);
    expect(Math.min(...texts.map((t) => t.y))).toBeGreaterThan(300 - business.card.height / 2);
  });
});

const attribute = (name: string, identifier = false, valueType: string | null = 'Text'): ConceptAttribute => ({ name, identifier, valueType });
const ready = (attributes: ConceptAttribute[], total = attributes.length): AttributeState => ({ status: 'ready', total, attributes });

function paintAttributes(state: AttributeState | undefined, linked = true) {
  const ctx = recordingContext();
  paintAttributeCard(asCtx(ctx), 'Order', state, linked, theme);
  return { ctx, texts: textsOf(ctx).map((t) => t.text), ops: textsOf(ctx) };
}

describe('paintAttributeCard', () => {
  const attributes = [attribute('label'), attribute('number', true, 'Integer'), attribute('created', false, 'Date'), attribute('note', false, null), attribute('extra')];

  it('lists identifiers first with their badge, at most four, and says how many more', () => {
    const { texts, ops } = paintAttributes(ready(attributes, 9));
    expect(texts).toEqual(['Order', 'ID', 'number', 'Integer', 'label', 'Text', 'created', 'Date', 'note', '+5 more attributes']);
    for (const t of ops) {
      expect(t.x + t.width!).toBeLessThanOrEqual(ATTRIBUTE_CARD.width);
      expect(t.y).toBeLessThanOrEqual(ATTRIBUTE_CARD.height);
    }
  });

  it('says a concept is not connected, in the warning colour', () => {
    const { ops } = paintAttributes(ready([attribute('a')]), false);
    const footer = ops.at(-1)!;
    // One line, cut with an ellipsis where it does not fit, as on screen.
    expect(footer.text).toMatch(/^Not connected \u00b7 1 attribu/);
    expect(footer.color).toBe(p.warning.main);
  });

  it.each([undefined, { status: 'none' } as const, { status: 'loading' } as const])('keeps the name without attributes (%o)', (state) => {
    expect(paintAttributes(state).texts).toEqual(['Order']);
    expect(paintAttributes(state, false).texts).toEqual(['Order', 'Not connected']);
  });

  it('shares a full row between name and type, the type never more than its share', () => {
    expect(rowWidths(150, 152, 50, 40)).toEqual({ name: 110, type: 40 });
    const tight = rowWidths(100, 152, 200, 200);
    expect(tight.name + tight.type).toBeCloseTo(100, 6);
    expect(tight.type).toBeLessThanOrEqual(152 * 0.45);
  });
});

/** A drawing of an overview: one node per concept where the layout puts it. */
function drawing(overview: BusinessOverview, layout: OverviewLayout) {
  const kind = { dots: 'dot', names: 'pill', attributes: 'card' }[layout.show];
  const cy = new FakeCy({});
  cy.add(overview.names.map((name, i) => ({ data: { id: `o:${i}`, i, name, kind, w: layout.w[i], h: layout.h[i] }, position: { x: layout.x[i], y: layout.y[i] } })));
  return cy;
}

function infoFor(overview: BusinessOverview, show: OverviewShow, longEdge = 7680) {
  const layout = computeOverviewLayout(overview, 16 / 9, { arrange: 'domain', show });
  const cy = drawing(overview, layout);
  const xs = layout.x;
  const ys = layout.y;
  const area = { x1: Math.min(...xs) - 200, y1: Math.min(...ys) - 200, x2: Math.max(...xs) + 200, y2: Math.max(...ys) + 200 };
  const scale = longEdge / Math.max(area.x2 - area.x1, area.y2 - area.y1);
  const info: PaintInfo = { cy: cy as unknown as Core, area, scale, longEdge };
  return { layout, cy, info };
}

const many = (count: number): BusinessOverview => ({
  names: Array.from({ length: count }, (_, i) => `Concept ${i}`),
  domain: Array.from({ length: count }, (_, i) => i % 4),
  degree: Array.from({ length: count }, (_, i) => i % 7),
  status: Array.from({ length: count }, () => 3),
  domains: ['Sales', 'People', 'Assets', 'Finance'],
  links: [],
});

function paintOverview(overview: BusinessOverview, show: OverviewShow, attributes?: AttributeCache) {
  const { layout, info, cy } = infoFor(overview, show);
  const ctx = recordingContext();
  overviewPainter(overview, layout, theme, attributes).paint(asCtx(ctx), info);
  return { layout, info, cy, ctx, texts: textsOf(ctx).map((t) => t.text!) };
}

describe('the Overview painter', () => {
  it.each(['dots', 'names', 'attributes'] as const)('%s: paints the domain titles with their counts', (show) => {
    const { texts } = paintOverview(ownerOverview, show);
    for (const text of ['SALES', '7 concepts', 'PEOPLE', '6 concepts']) expect(texts).toContain(text);
  });

  it('dots: names every concept that fits, past the 60 of the screen, none over another or a title', () => {
    const overview = many(200);
    const { layout, info } = infoFor(overview, 'dots');
    const { titles, names, titleSize, nameSize } = placeExportLabels(overview, layout, info, 'Inter');
    expect(names.length).toBeGreaterThan(MAX_NAMES_IN_VIEW);
    const boxes = [
      ...names,
      ...titles.map((t) => ({ left: (t.left * titleSize) / nameSize, top: (t.top * titleSize) / nameSize, width: (t.width * titleSize) / nameSize, height: (t.height * titleSize) / nameSize })),
    ];
    const overlapping: string[] = [];
    for (let a = 0; a < names.length; a += 1) {
      for (let b = a + 1; b < boxes.length; b += 1) if (boxesOverlap(boxes[a], boxes[b])) overlapping.push(`${a}/${b}`);
    }
    expect(overlapping).toEqual([]);
    expect(new Set(names.map((n) => n.i)).size).toBe(names.length);
    // The screen's placement of the same view stops at 60.
    const view = { zoom: 1 / nameSize, pan: { x: -info.area.x1 / nameSize, y: -info.area.y1 / nameSize }, width: (info.area.x2 - info.area.x1) / nameSize, height: (info.area.y2 - info.area.y1) / nameSize };
    const onScreen = placeNames({ overview, layout, boxes: layout, show: 'dots', view, inView: overview.names.map((_, i) => i), order: conceptOrder(overview), occupied: [], measures: labelMeasures('Inter') });
    expect(onScreen).toHaveLength(MAX_NAMES_IN_VIEW);
  });

  it('dots: the painted names are the placed ones', () => {
    const { texts } = paintOverview(ownerOverview, 'dots');
    expect(texts).toContain('Order');
    expect(texts).toContain('Employee');
  });

  it('names: paints the dot of every pill and leaves its name to the canvas', () => {
    const { ctx, texts, layout } = paintOverview(ownerOverview, 'names');
    expect(ctx.ops.filter((o) => o.op === 'fill' && o.path![0]?.kind === 'arc')).toHaveLength(13);
    expect(texts).not.toContain('Order');
    const painter = overviewPainter(ownerOverview, layout, theme);
    expect(painter.ownsText).toBeUndefined();
    expect(painter.extraStyle).toEqual([{ selector: 'node.pill', style: { 'background-image': 'none' } }]);
  });

  it('attributes: paints every card with its name and attributes, and owns the card text', () => {
    const cache: AttributeCache = new Map(ownerOverview.names.map((n) => [n, ready([attribute(`${n} key`, true)])]));
    const { texts, layout } = paintOverview(ownerOverview, 'attributes', cache);
    for (const name of ownerOverview.names) {
      expect(texts).toContain(name);
      expect(texts.some((t) => t.startsWith(name) && t !== name)).toBe(true);
    }
    expect(texts.some((t) => t.startsWith('Not connected \u00b7 1'))).toBe(true);
    expect(overviewPainter(ownerOverview, layout, theme, cache).ownsText!({ kind: 'card' })).toBe(true);
  });

  it('attributes above the limit: no card content, the canvas keeps the names', () => {
    const { texts, layout } = paintOverview(ownerOverview, 'attributes');
    expect(texts).not.toContain('Order');
    expect(overviewPainter(ownerOverview, layout, theme).ownsText).toBeUndefined();
  });

  it('paints a dragged concept where it is now', () => {
    const { layout, info, cy } = infoFor(ownerOverview, 'attributes');
    cy.node('o:0')!.position = { x: layout.x[0] + 40, y: layout.y[0] + 25 };
    const cache: AttributeCache = new Map([['Order', ready([])]]);
    const ctx = recordingContext();
    overviewPainter(ownerOverview, layout, theme, cache).paint(asCtx(ctx), info);
    const name = textsOf(ctx).find((t) => t.text === 'Order')!;
    expect(name.x).toBeCloseTo(layout.x[0] + 40 - layout.w[0] / 2 + 12, 6);
    expect(name.y).toBeGreaterThan(layout.y[0] + 25 - layout.h[0] / 2);
    expect(name.y).toBeLessThan(layout.y[0] + 25);
  });

  it('asks for room around the elements for its titles', () => {
    const { layout, info } = infoFor(ownerOverview, 'names');
    const box = overviewPainter(ownerOverview, layout, theme).extraBounds!(info)!;
    // Titles stand above the topmost block.
    expect(box.y1).toBeLessThan(Math.min(...layout.blocks.map((b) => b.y)));
  });
});

describe('loadAttributes', () => {
  const names = Array.from({ length: 250 }, (_, i) => `C${i}`);
  beforeEach(() => {
    vi.mocked(getConceptAttributes)
      .mockReset()
      .mockImplementation(async (_id, asked) => ({ layerVersion: 1, items: asked.map((concept) => ({ concept, total: 1, attributes: [attribute('a')] })) }));
  });

  it('asks at most 100 names a request, only for what the cache does not hold, and fills the cache', async () => {
    const cache: AttributeCache = new Map([['C0', ready([])], ['C1', { status: 'loading' }]]);
    const { states, failed } = await loadAttributes('o1', [...names, 'C5'], cache);
    expect(failed).toBe(false);
    const asked = vi.mocked(getConceptAttributes).mock.calls.map((c) => c[1]);
    expect(asked.map((a) => a.length)).toEqual([100, 100, 49]);
    expect(asked.flat()).toEqual(names.slice(1));
    expect(states.size).toBe(250);
    expect(cache.get('C249')).toMatchObject({ status: 'ready' });
    await loadAttributes('o1', names, cache);
    expect(getConceptAttributes).toHaveBeenCalledTimes(3);
  });

  it('reports a failed request and keeps what the others gave', async () => {
    vi.mocked(getConceptAttributes).mockRejectedValueOnce(new Error('down'));
    const { states, failed } = await loadAttributes('o1', names.slice(0, 150), new Map());
    expect(failed).toBe(true);
    expect(states.size).toBe(50);
    expect(states.has('C0')).toBe(false);
  });
});
