/**
 * "Show every concept" (#512): the Arrange and Show switches, Auto arrange,
 * and the attribute cards of the concepts in view (mocked API and canvas).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';

vi.mock('cytoscape', () => import('../../helpers/cytoscapeMock').then((m) => m.cytoscapeModule()));
vi.mock('cytoscape-dagre', () => import('../../helpers/cytoscapeMock').then((m) => m.dagreModule()));
vi.mock('../../../services/businessOntology', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../services/businessOntology')>();
  return { ...actual, getConceptAttributes: vi.fn() };
});

import { render } from '../../utils/test-utils';
import { getConceptAttributes } from '../../../services/businessOntology';
import { useTheme } from '@mui/material';
import { OverviewView, buildOverviewStylesheet, overviewMinFitZoom } from '../../../components/ontologies/business/OverviewView';
import type { OverviewViewProps } from '../../../components/ontologies/business/OverviewView';
import { ATTRIBUTES_DEBOUNCE_MS, NAME_ON_BOX_MIN } from '../../../components/ontologies/business/OverviewLayers';
import { ATTRIBUTE_CARD, BLOCK_PADDING, PILL, computeOverviewLayout } from '../../../components/ontologies/business/overviewLayout';
import { CARD_MIN_ZOOM, NAME_MIN_ZOOM, conceptsInView } from '../../../components/ontologies/business/overviewModel';
import { lastCy, resetCytoscapeMock } from '../../helpers/cytoscapeMock';
import { largeOverview } from '../../fixtures/largeBusinessOntology';
import { ownerOverview } from '../../fixtures/ownerOverview';

const toolbarProps = { view: 'business' as const, entry: 'overview' as const, availableEntries: ['domains', 'explore', 'browse'] as const };

function renderView(props: Partial<OverviewViewProps> = {}) {
  return render(<OverviewView overview={ownerOverview} onOpenConcept={vi.fn()} toolbarProps={toolbarProps} ontologyId="o1" {...props} />);
}

const drawn = () => waitFor(() => expect(lastCy().store.some((e) => e.data.i !== undefined)).toBe(true));
const option = (group: string, name: string) => within(screen.getByRole('group', { name: group })).getByRole('button', { name });
const layers = () => screen.getByTestId('overview-layers');

/**
 * The next frame, then the debounce. In separate `act` calls: the state a
 * frame sets is applied when its `act` ends, and only then is the timer set.
 */
async function settle() {
  for (const ms of [50, ATTRIBUTES_DEBOUNCE_MS + 50, 50]) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  }
}

beforeEach(() => {
  resetCytoscapeMock();
  vi.mocked(getConceptAttributes)
    .mockReset()
    .mockImplementation(async (_id, names) => ({
      layerVersion: 1,
      items: names.map((concept) => ({
        concept,
        total: 7,
        attributes: [
          { name: 'label', valueType: 'Text', identifier: false },
          { name: `${concept} number`, valueType: 'Integer', identifier: true },
          { name: 'created', valueType: 'Date', identifier: false },
          { name: 'note', valueType: null, identifier: false },
          { name: 'extra', valueType: 'Text', identifier: false },
        ],
      })),
    }));
});

afterEach(() => {
  vi.useRealTimers();
});

describe('OverviewView controls', () => {
  it('offers Arrange, Show and Auto arrange with the given options pressed, and reports a choice', async () => {
    const onArrangeChange = vi.fn();
    const onShowChange = vi.fn();
    renderView({ arrange: 'flow', show: 'dots', onArrangeChange, onShowChange });
    await drawn();
    expect(option('Arrange', 'Flow')).toHaveAttribute('aria-pressed', 'true');
    expect(option('Arrange', 'Domain')).toHaveAttribute('aria-pressed', 'false');
    expect(option('Show', 'Dots')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Auto arrange' })).toBeEnabled();
    fireEvent.click(option('Arrange', 'Grid'));
    expect(onArrangeChange).toHaveBeenCalledWith('grid');
    fireEvent.click(option('Show', 'Attributes'));
    expect(onShowChange).toHaveBeenCalledWith('attributes');
    // Pressing the chosen one again changes nothing.
    fireEvent.click(option('Arrange', 'Flow'));
    expect(onArrangeChange).toHaveBeenCalledTimes(1);
  });

  it('keeps its own choices when not controlled, and redraws with them', async () => {
    renderView();
    await drawn();
    expect(option('Arrange', 'Domain')).toHaveAttribute('aria-pressed', 'true');
    expect(option('Show', 'Names')).toHaveAttribute('aria-pressed', 'true');
    const cy = lastCy();
    expect(cy.store.filter((e) => e.data.kind === 'pill')).toHaveLength(13);
    expect(cy.node('o:0')!.classes).toContain('hub');
    expect(cy.node('o:6')!.classes).toContain('isolated');
    expect(cy.nodeIds()).toEqual(expect.arrayContaining(['ob:0', 'ob:1']));

    fireEvent.click(option('Show', 'Dots'));
    await waitFor(() => expect(cy.store.filter((e) => e.data.kind === 'dot')).toHaveLength(13));
    fireEvent.click(option('Arrange', 'Flow'));
    await waitFor(() => expect(cy.nodeIds()).toContain('ob:unconnected'));
    expect(cy.nodeIds()).not.toContain('ob:0');
    expect(screen.getByTestId('graph-canvas')).toHaveAttribute('aria-label', expect.stringContaining('in columns along their links'));
  });

  it('Auto arrange puts dragged concepts back and fits the view, never past 100%', async () => {
    renderView({ show: 'names' });
    await drawn();
    const cy = lastCy();
    // The elements are drawn before the view has the instance in its state and
    // follows drags: wait for that listener, or a move made now goes unnoticed.
    await waitFor(() => expect(cy.handlers.some((h) => h.event === 'position' && h.selector === 'node.concept')).toBe(true));
    const layout = computeOverviewLayout(ownerOverview, 16 / 9, { arrange: 'domain', show: 'names' });
    const home = (i: number) => ({ x: layout.x[i], y: layout.y[i] });
    expect(cy.node('o:2')!.position).toEqual(home(2));
    act(() => {
      cy.moveNode('o:2', { x: 5000, y: 5000 });
      cy.moveNode('o:9', { x: -400, y: 10 });
      // Dragged and dropped back where it was: nothing to restore.
      cy.moveNode('o:4', { x: 1, y: 1 });
      cy.moveNode('o:4', home(4));
    });

    fireEvent.click(screen.getByRole('button', { name: 'Auto arrange' }));
    expect(cy.calls.nodeAnimate.sort()).toEqual(['o:2', 'o:9']);
    expect(cy.node('o:2')!.position).toEqual(home(2));
    expect(cy.node('o:9')!.position).toEqual(home(9));
    const move = cy.calls.animate.at(-1) as { zoom: number; pan: { x: number; y: number } };
    expect(move.zoom).toBeGreaterThan(0);
    expect(move.zoom).toBeLessThanOrEqual(1);
    expect(move.pan).toEqual({ x: expect.any(Number), y: expect.any(Number) });

    fireEvent.click(screen.getByRole('button', { name: 'Auto arrange' }));
    expect(cy.calls.nodeAnimate).toHaveLength(2);
  });
});

describe('OverviewView names: one rendering of a name at any zoom', () => {
  /** Zoom the fake 1000 x 700 view, the whole drawing from its top-left corner. */
  const zoomTo = (zoom: number) =>
    act(() => {
      const cy = lastCy();
      cy.zoomLevel = zoom;
      cy.panPos = { x: 20, y: 40 };
      cy.emit('render');
    });
  const pills = () => lastCy().store.filter((e) => e.data.kind === 'pill' || e.data.kind === 'card');
  const names = () => [...layers().querySelectorAll<HTMLElement>('[data-name]')];

  it('hides the canvas text of a pill or card that is too small to read, whatever the pixel ratio', () => {
    let style: ReturnType<typeof buildOverviewStylesheet> = [];
    function Probe() {
      style = buildOverviewStylesheet(useTheme());
      return null;
    }
    render(<Probe />);
    const far = (style as unknown as Array<{ selector: string; style: Record<string, unknown> }>).find((rule) => rule.selector === 'node.pill.far, node.card.far');
    expect(far?.style['text-opacity']).toBe(0);
  });

  it.each(['names', 'attributes'] as const)('%s: readable, the canvas draws the names and no fixed-size name is added', async (show) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    renderView({ show });
    await drawn();
    zoomTo(Math.max(NAME_MIN_ZOOM, 0.62));
    await settle();
    expect(pills().every((p) => !/\bfar\b/.test(String(p.classes)))).toBe(true);
    expect(names()).toHaveLength(0);
  });

  it.each(['names', 'attributes'] as const)('%s: too small to read, every box is far and its name is cut to the box', async (show) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    renderView({ show });
    await drawn();
    // Rows of pills are still further apart than a name is tall.
    const zoom = 0.4;
    zoomTo(zoom);
    await settle();
    expect(pills()).toHaveLength(13);
    expect(pills().every((p) => /\bfar\b/.test(String(p.classes)))).toBe(true);
    const box = (show === 'names' ? PILL.width : ATTRIBUTE_CARD.width) * zoom;
    expect(box).toBeGreaterThanOrEqual(NAME_ON_BOX_MIN);
    const cy = lastCy();
    // Every name is drawn: cut to its box, none overlaps another.
    expect(names()).toHaveLength(13);
    for (const el of names()) {
      const i = ownerOverview.names.indexOf(el.getAttribute('data-name')!);
      const width = parseFloat(el.style.width);
      const left = Number(/translate\(([-\d.]+)px/.exec(el.style.transform)![1]);
      const centre = cy.node(`o:${i}`)!.position.x * zoom + 20;
      expect(width).toBeLessThan(box);
      expect(left).toBeGreaterThanOrEqual(centre - box / 2);
      expect(left + width).toBeLessThanOrEqual(centre + box / 2);
    }
  });

  it('names: a pill too small to carry a name gets a free label, as a dot does', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    renderView({ show: 'names' });
    await drawn();
    const zoom = 0.2;
    expect(PILL.width * zoom).toBeLessThan(NAME_ON_BOX_MIN);
    zoomTo(zoom);
    await settle();
    expect(pills().every((p) => /\bfar\b/.test(String(p.classes)))).toBe(true);
    const order = names().find((el) => el.getAttribute('data-name') === 'Order');
    expect(order).toBeDefined();
    expect(names().some((el) => parseFloat(el.style.width) > PILL.width * zoom)).toBe(true);
  });
});

describe('overviewMinFitZoom', () => {
  const portrait = 390 / 600;
  const layoutOf = (aspect: number, show: 'dots' | 'names' | 'attributes', arrange: 'domain' | 'flow' = 'domain') => computeOverviewLayout(ownerOverview, aspect, { arrange, show });

  it('opens a narrow layout on its width, never past 100% and never smaller than readable', () => {
    const block = PILL.cellWidth + 2 * BLOCK_PADDING;
    // A 340 px canvas holds the one column at 100%.
    expect(overviewMinFitZoom(layoutOf(portrait, 'names'), 13, 340)).toBe(1);
    expect(overviewMinFitZoom(layoutOf(portrait, 'attributes'), 13, 340)).toBe(1);
    // The outline of the flow is four steps deep here: a little wider than the canvas at 100%.
    const flow = layoutOf(portrait, 'names', 'flow');
    expect(overviewMinFitZoom(flow, 13, 340)).toBeCloseTo((340 - 104) / (Math.max(...flow.x) + PILL.width / 2), 5);
    expect(overviewMinFitZoom(flow, 13, 340)).toBeGreaterThan(NAME_MIN_ZOOM);
    // A narrower one: the width that is left, over the width of the column.
    expect(overviewMinFitZoom(layoutOf(portrait, 'names'), 13, 270)).toBeCloseTo((270 - 104) / block, 5);
    expect(overviewMinFitZoom(layoutOf(portrait, 'names'), 13, 150)).toBe(NAME_MIN_ZOOM);
    expect(overviewMinFitZoom(layoutOf(portrait, 'attributes'), 13, 150)).toBe(CARD_MIN_ZOOM);
  });

  it('leaves the wide layouts as they were', () => {
    expect(overviewMinFitZoom(null, 13, 340)).toBeUndefined();
    expect(overviewMinFitZoom(layoutOf(16 / 9, 'names'), 13, 1200)).toBeUndefined();
    expect(overviewMinFitZoom(layoutOf(16 / 9, 'dots'), 13, 1200)).toBeUndefined();
    expect(overviewMinFitZoom(layoutOf(portrait, 'dots'), 13, 340)).toBeUndefined();
    expect(overviewMinFitZoom(layoutOf(16 / 9, 'attributes'), 13, 1200)).toBe(CARD_MIN_ZOOM);
    expect(overviewMinFitZoom(layoutOf(16 / 9, 'attributes'), 61, 1200)).toBeUndefined();
    // No measured width (a canvas without a size): the narrow layout keeps the rule of the wide one.
    expect(overviewMinFitZoom(layoutOf(portrait, 'names'), 13, 0)).toBeUndefined();
    expect(overviewMinFitZoom(layoutOf(portrait, 'attributes'), 13, 0)).toBe(CARD_MIN_ZOOM);
  });
});

describe('OverviewView attribute cards', () => {
  it('asks once for the attributes of the concepts in view, and shows rows and the footer', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    renderView({ show: 'attributes' });
    await drawn();
    await settle();
    const cy = lastCy();
    const layout = computeOverviewLayout(ownerOverview, 16 / 9, { arrange: 'domain', show: 'attributes' });
    const expected = conceptsInView(layout, cy.extent()).map((i) => ownerOverview.names[i]);
    expect(expected.length).toBeGreaterThan(0);
    expect(getConceptAttributes).toHaveBeenCalledTimes(1);
    expect(getConceptAttributes).toHaveBeenCalledWith('o1', expected);

    const cards = layers().querySelectorAll<HTMLElement>('[data-card]');
    expect([...cards].map((c) => c.dataset.card)).toEqual(expected);
    const order = layers().querySelector<HTMLElement>('[data-card="Order"]')!;
    const rows = within(order).getAllByRole('listitem', { hidden: true });
    expect(rows).toHaveLength(4);
    expect(rows[0]).toHaveTextContent('IDOrder numberInteger');
    expect(order.querySelector('[data-part="footer"]')).toHaveTextContent('+3 more attributes');
    const alone = layers().querySelector<HTMLElement>('[data-card="Sales Target"]');
    if (alone) expect(alone.querySelector('[data-part="footer"]')).toHaveTextContent('Not connected \u00b7 7 attributes');
    // The canvas name hides behind the card's own.
    expect(cy.node('o:0')!.classes).toContain('html-text');
    expect(screen.queryByRole('status')).not.toBeInTheDocument();

    // The same view again: nothing new is asked.
    act(() => cy.emit('render'));
    await settle();
    expect(getConceptAttributes).toHaveBeenCalledTimes(1);
  });

  it('asks only for the concepts not asked before when the view moves', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    renderView({ show: 'attributes', overview: largeOverview() });
    await drawn();
    await settle();
    const first = vi.mocked(getConceptAttributes).mock.calls[0][1];
    const cy = lastCy();
    act(() => {
      cy.panPos = { x: -500, y: 0 };
      cy.emit('viewport');
    });
    await settle();
    expect(getConceptAttributes).toHaveBeenCalledTimes(2);
    const second = vi.mocked(getConceptAttributes).mock.calls[1][1];
    expect(second.length).toBeGreaterThan(0);
    expect(second.filter((name) => first.includes(name))).toEqual([]);
  });

  it('keeps the names when the request fails', async () => {
    vi.mocked(getConceptAttributes).mockRejectedValue(new Error('down'));
    vi.useFakeTimers({ shouldAdvanceTime: true });
    renderView({ show: 'attributes' });
    await drawn();
    await settle();
    const order = layers().querySelector<HTMLElement>('[data-card="Order"]')!;
    expect(order.querySelector('[data-part="name"]')).toHaveTextContent('Order');
    expect(within(order).queryAllByRole('listitem', { hidden: true })).toHaveLength(0);
  });

  it('asks nothing with more than 60 concepts in view, says so, and "Zoom in" brings few enough into view', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const overview = largeOverview();
    renderView({ show: 'attributes', overview });
    // The view is large from the first frame on.
    await drawn();
    const cy = lastCy();
    cy.viewWidth = 4000;
    cy.viewHeight = 3000;
    act(() => cy.emit('resize'));
    // The first frame, before the view grew, may already have asked.
    vi.mocked(getConceptAttributes).mockClear();
    await settle();
    const layout = computeOverviewLayout(overview, 16 / 9, { arrange: 'domain', show: 'attributes' });
    const inView = conceptsInView(layout, cy.extent()).length;
    expect(inView).toBeGreaterThan(60);
    expect(screen.getByRole('status')).toHaveTextContent(`Attributes appear at 60 concepts or fewer in view. ${new Intl.NumberFormat('en').format(inView)} in view now.`);
    expect(getConceptAttributes).not.toHaveBeenCalled();
    expect(layers().querySelectorAll('[data-card]')).toHaveLength(0);

    fireEvent.click(within(screen.getByRole('status')).getByRole('button', { name: 'Zoom in' }));
    act(() => cy.emit('viewport'));
    await settle();
    expect(conceptsInView(layout, cy.extent()).length).toBeLessThanOrEqual(60);
  });

  it('asks nothing while the detail is names', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    renderView({ show: 'names' });
    await drawn();
    await settle();
    expect(getConceptAttributes).not.toHaveBeenCalled();
  });
});
