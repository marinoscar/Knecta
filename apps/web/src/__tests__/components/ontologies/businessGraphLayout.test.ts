/**
 * The layout of the business graph (#1255) with the real graph and layout
 * libraries, without a drawing: jsdom has no canvas, so lines are straight.
 * Curves and loops are covered in `lineNames.test.ts`.
 */
import { describe, it, expect } from 'vitest';
import cytoscape from 'cytoscape';
import type { Core } from 'cytoscape';
import { createTheme } from '@mui/material';
import { buildBusinessElements } from '../../../components/ontologies/business/businessGraphModel';
import type { BusinessView } from '../../../components/ontologies/business/businessGraphModel';
import { CARD, buildBusinessStylesheet, toBusinessCardElements } from '../../../components/ontologies/business/businessGraphStyle';
import { layoutBusinessGraph } from '../../../components/ontologies/business/businessGraphLayout';
import { hiddenJoins, runSchemaLayout } from '../../../components/ontologies/graph/graphLayout';
import { snapshotGraph } from '../../../components/ontologies/graph/graphPng';
import type { Neighbourhood } from '../../../services/businessOntology';
import { purchasingNeighbourhood, salesNeighbourhood, screenshotNeighbourhood } from '../../fixtures/businessNeighbourhood';

/** About the widths of the font of the app. */
const measureFor = (_font: string, size: number) => (text: string) => text.length * size * 0.52;
const DESKTOP = 1170 / 620;
const PHONE = 390 / 560;

function graph(hood: Neighbourhood, view: BusinessView = 'business'): Core {
  return cytoscape({
    headless: true,
    styleEnabled: true,
    elements: toBusinessCardElements(buildBusinessElements(hood, { view }), 'sans-serif', measureFor),
    style: buildBusinessStylesheet(createTheme()),
    layout: { name: 'preset' },
  });
}

const layOut = (cy: Core, hood: Neighbourhood, aspect = DESKTOP) => layoutBusinessGraph(cy, aspect, `c:${hood.center}`);

interface Box {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

const cardsOf = (cy: Core): Box[] =>
  cy.nodes().map((node) => ({ id: node.id(), ...node.position(), width: Number(node.data().cardWidth), height: Number(node.data().cardHeight) }));

/** How often a line passes behind a card that is not one of its ends. */
function hiddenLines(cy: Core): number {
  const cards = cardsOf(cy);
  const index = new Map(cards.map((card, i) => [card.id, i]));
  const lines = cy.edges().map((edge) => ({ from: index.get(edge.data().source)!, to: index.get(edge.data().target)! }));
  return hiddenJoins(cards, cards, lines.filter((line) => line.from !== line.to));
}

/** The box of each name: `nameAt` px from where the line leaves the card of its source, as the stylesheet draws it. */
function namesOf(cy: Core): Box[] {
  const cards = new Map(cardsOf(cy).map((card) => [card.id, card]));
  return cy.edges('.named').map((edge) => {
    const { source, target, nameAt, nameWidth, nameHeight } = edge.data();
    const [a, b] = [cards.get(source)!, cards.get(target)!];
    const [dx, dy] = [b.x - a.x, b.y - a.y];
    const out = Math.min(a.width / 2 / Math.abs(dx || 1e-9), a.height / 2 / Math.abs(dy || 1e-9));
    const t = out + nameAt / Math.hypot(dx, dy);
    return { id: edge.id(), x: a.x + dx * t, y: a.y + dy * t, width: nameWidth, height: nameHeight };
  });
}

const overlap = (a: Box, b: Box) => Math.abs(a.x - b.x) < (a.width + b.width) / 2 && Math.abs(a.y - b.y) < (a.height + b.height) / 2;
const covered = (cy: Core): string[] => {
  const names = namesOf(cy);
  return names.flatMap((name, i) => [...names.slice(i + 1), ...cardsOf(cy)].filter((other) => overlap(name, other)).map((other) => `${name.id} / ${other.id}`));
};
const picture = (cy: Core) => cy.elements().map((el) => (el.isNode() ? { ...el.position() } : el.data().nameAt));

/** A centre with 12 neighbours, the rest behind them, and one more link across per concept. */
function largeNeighbourhood(count: number): Neighbourhood {
  const id = (i: number) => `T${i}`;
  const concepts = Array.from({ length: count }, (_, i) => ({ ...purchasingNeighbourhood.concepts[0], name: id(i) }));
  const pairs = concepts.slice(1).map((_c, i) => [i < 12 ? 0 : 1 + (i % 12), i + 1]);
  for (let i = 0; i < count; i += 1) pairs.push([1 + ((i * 7) % (count - 1)), 1 + ((i * 23 + 11) % (count - 1))]);
  const relationships = pairs
    .filter(([a, b]) => a !== b)
    .map(([a, b], i) => ({
      ...purchasingNeighbourhood.relationships[0],
      key: `${id(a)}.r${i}`,
      roles: [{ concept: id(a), roleName: null, position: 0 }, { concept: id(b), roleName: null, position: 1 }],
    }));
  return { ...purchasingNeighbourhood, center: id(0), concepts, relationships };
}

/** The neighbours in a 1170 x 620 view centred on a concept, at a zoom where the names of the lines can be read. */
function neighboursInView(cy: Core, id: string, zoom = 0.62): number {
  const centre = cy.getElementById(id);
  const { x, y } = centre.position();
  return centre.neighborhood().nodes().filter((node) => Math.abs(node.position().x - x) <= 1170 / 2 / zoom && Math.abs(node.position().y - y) <= 620 / 2 / zoom).length;
}

describe('layoutBusinessGraph', () => {
  it.each([
    ['desktop', 'business', DESKTOP],
    ['phone', 'business', PHONE],
    ['desktop', 'mapping', DESKTOP],
  ] as const)('shows every line and name of the purchasing process (%s, %s view)', (_canvas, view, aspect) => {
    const cy = graph(purchasingNeighbourhood, view);
    // What the graph did before: lines behind cards.
    runSchemaLayout(cy, aspect);
    expect(hiddenLines(cy)).toBeGreaterThan(0);

    layOut(cy, purchasingNeighbourhood, aspect);
    expect(hiddenLines(cy)).toBe(0);
    expect(namesOf(cy)).toHaveLength(purchasingNeighbourhood.relationships.length);
    expect(covered(cy)).toEqual([]);
  });

  it('keeps the layers of the screenshot sample, which hide no line, and separates its names', () => {
    const cy = graph(screenshotNeighbourhood);
    runSchemaLayout(cy, DESKTOP);
    const before = hiddenLines(cy);
    const layers = cardsOf(cy);
    layOut(cy, screenshotNeighbourhood);
    expect(hiddenLines(cy)).toBeLessThanOrEqual(before);
    expect(cardsOf(cy)).toEqual(layers);
    expect(covered(cy)).toEqual([]);
  });

  it('gives the same picture again, also after a drag, a selection and a far zoom', () => {
    const cy = graph(purchasingNeighbourhood);
    layOut(cy, purchasingNeighbourhood);
    const first = picture(cy);
    const other = graph(purchasingNeighbourhood);
    layOut(other, purchasingNeighbourhood);
    expect(picture(other)).toEqual(first);

    cy.getElementById('c:Supplier').position({ x: 3000, y: -500 }).select();
    cy.nodes().addClass('far');
    layOut(cy, purchasingNeighbourhood);
    expect(picture(cy)).toEqual(first);
    expect(cy.elements(':selected').map((el) => el.id())).toEqual(['c:Supplier']);
  });

  it('lays out role, group, loop and unconnected elements, and names only the lines that have one', () => {
    const cy = graph(salesNeighbourhood);
    layOut(cy, salesNeighbourhood);
    expect(cardsOf(cy).every((card) => Number.isFinite(card.x) && Number.isFinite(card.y))).toBe(true);
    const named = cy.edges('.named');
    expect(named.map((edge) => edge.id()).sort()).toEqual(cy.edges().filter((edge) => edge.data().label !== '').map((edge) => edge.id()).sort());
    expect(named.toArray().every((edge) => Number.isFinite(edge.data().nameAt))).toBe(true);
  });

  it('hides fewer lines than the layers where links are too many to show them all, also in a large part', () => {
    const hood = largeNeighbourhood(60);
    const cy = graph(hood);
    runSchemaLayout(cy, DESKTOP);
    const layers = hiddenLines(cy);
    layOut(cy, hood);
    expect(hiddenLines(cy)).toBeLessThan(layers / 2);
  });

  it.each([
    [25, 0],
    [25, 20],
    [40, 0],
    [40, 30],
    [60, 0],
    [60, 50],
  ])('shows neighbours beside the centre at a readable zoom when %i concepts do not fit (centre %i)', (count, centre) => {
    const hood = { ...largeNeighbourhood(count), center: `T${centre}` };
    const cy = graph(hood);
    const all = cy.getElementById(`c:T${centre}`).neighborhood().nodes().length;
    const { w, h } = (layOut(cy, hood), cy.nodes().boundingBox());
    // Not all of it can be read at once, so that a person zooms in at the centre.
    expect(Math.min(1170 / w, 620 / h)).toBeLessThan(0.5);
    const inView = neighboursInView(cy, `c:T${centre}`);
    expect(inView).toBeGreaterThanOrEqual(Math.min(3, all));
    runSchemaLayout(cy, DESKTOP);
    expect(inView).toBeGreaterThanOrEqual(neighboursInView(cy, `c:T${centre}`));
  });

  it('draws the name at its place, also in the downloaded picture', () => {
    const cy = graph(purchasingNeighbourhood);
    layOut(cy, purchasingNeighbourhood);
    for (const el of snapshotGraph(cy).elements.filter((e) => e.group === 'edges')) {
      const live = cy.getElementById(String(el.data.id));
      expect(el.data.nameAt).toBe(live.data().nameAt);
      expect(el.classes).toContain('named');
      expect(live.style('label')).toBe('');
      expect(live.style('source-label')).toBe(live.data().label);
      expect(parseFloat(live.style('source-text-offset'))).toBeCloseTo(live.data().nameAt, 3);
    }
  });

  it('draws the loop of a concept related to itself outside its card', () => {
    const loop = graph(salesNeighbourhood).edges('.loop').first();
    // The library puts the control points at 1.4 steps, here 75 degrees from the vertical.
    const reach = 1.4 * parseFloat(loop.style('control-point-step-size')) * Math.sin((75 * Math.PI) / 180);
    expect(reach).toBeGreaterThan(CARD.width / 2);
  });
});
