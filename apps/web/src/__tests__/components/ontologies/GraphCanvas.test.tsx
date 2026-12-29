import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { ThemeProvider } from '@mui/material';
import type { ElementDefinition, StylesheetJson } from 'cytoscape';

vi.mock('cytoscape', () => import('../../helpers/cytoscapeMock').then((m) => m.cytoscapeModule()));

import { GraphCanvas, GRAPH_FIT_PADDING, fitView } from '../../../components/ontologies/graph/GraphCanvas';
import { fitGraph, zoomBy } from '../../../components/ontologies/graph/graphCamera';
import type { Core } from 'cytoscape';
import type { GraphCanvasProps, GraphLegendItem } from '../../../components/ontologies/graph/GraphCanvas';
import { lightTheme } from '../../../theme';
import { cyInstances, lastCy, resetCytoscapeMock } from '../../helpers/cytoscapeMock';
import type { FakeCy } from '../../helpers/cytoscapeMock';
import graphCanvasSource from '../../../components/ontologies/graph/GraphCanvas.tsx?raw';

const two: ElementDefinition[] = [
  { group: 'nodes', data: { id: 'a', label: 'A', payload: 1 }, classes: 'kind-a' },
  { group: 'nodes', data: { id: 'b', label: 'B' } },
  { group: 'edges', data: { id: 'ab', source: 'a', target: 'b' } },
];
const sheet: StylesheetJson = [{ selector: 'node', style: { label: 'data(label)' } }];
const legend: GraphLegendItem[] = [
  { key: 'k1', label: 'Kind one', swatch: { type: 'node', shape: 'round', borderColor: 'currentColor', borderWidth: 2, fill: 'none' } },
  { key: 'k2', label: 'Link', swatch: { type: 'edge', color: 'currentColor', dashed: true, arrow: true } },
];

function renderCanvas(overrides: Partial<GraphCanvasProps> = {}) {
  const props: GraphCanvasProps = {
    elements: two,
    stylesheet: sheet,
    layout: vi.fn(),
    legend,
    emptyState: <p>Nothing here</p>,
    ...overrides,
  };
  const ui = (p: GraphCanvasProps) => (
    <ThemeProvider theme={lightTheme}>
      <GraphCanvas {...p} />
    </ThemeProvider>
  );
  const result = render(ui(props));
  return { ...result, props, rerenderWith: (next: Partial<GraphCanvasProps>) => result.rerender(ui({ ...props, ...next })) };
}

describe('GraphCanvas', () => {
  beforeEach(() => {
    resetCytoscapeMock();
  });

  it('knows nothing about the views it draws', () => {
    const source = graphCanvasSource;
    expect(source).toMatch(/export function GraphCanvas/);
    expect(source).not.toMatch(/graphModel/);
    expect(source).not.toMatch(/dataset|field|metric|concept/i);
  });

  it('creates one instance with the zoom limits, the stylesheet and a container', () => {
    renderCanvas();
    expect(cyInstances).toHaveLength(1);
    const cy = lastCy();
    expect(cy.options).toMatchObject({ minZoom: 0.08, maxZoom: 3, wheelSensitivity: 0.25, style: sheet });
    expect(cy.options.container).toBe(screen.getByTestId('graph-canvas'));
  });

  it('adds the elements, runs the layout with the canvas aspect and fits on first render', () => {
    const layout = vi.fn();
    renderCanvas({ layout });
    const cy = lastCy();
    expect(cy.nodeIds()).toEqual(['a', 'b']);
    expect(cy.edgeIds()).toEqual(['ab']);
    expect(layout).toHaveBeenCalledTimes(1);
    expect(layout.mock.calls[0][0]).toBe(cy);
    // jsdom has no layout size: the default 16/9 aspect is used
    expect(layout.mock.calls[0][1]).toBeCloseTo(16 / 9);
    expect(cy.calls.fit).toEqual([[undefined, GRAPH_FIT_PADDING]]);
  });

  it('replaces the elements when they change, without fitting again when nothing was added', () => {
    const layout = vi.fn();
    const { rerenderWith } = renderCanvas({ layout });
    const cy = lastCy();

    rerenderWith({ layout, elements: [two[0]] });
    expect(cy.nodeIds()).toEqual(['a']);
    expect(cy.edgeIds()).toEqual([]);
    expect(cy.calls.add).toHaveLength(2);
    expect(layout).toHaveBeenCalledTimes(2);
    expect(cy.calls.fit).toHaveLength(1);
    expect(cyInstances).toHaveLength(1);
  });

  it('fits again when new nodes appear', () => {
    const layout = vi.fn();
    const { rerenderWith } = renderCanvas({ layout, elements: [two[0]] });
    const cy = lastCy();
    rerenderWith({ layout, elements: [...two, { group: 'nodes', data: { id: 'c' } }] });
    expect(cy.nodeIds()).toEqual(['a', 'b', 'c']);
    expect(cy.calls.fit).toHaveLength(2);
  });

  it('calls onNodeTap with the tapped node data, and onBackgroundTap on the empty canvas', () => {
    const onNodeTap = vi.fn();
    const onBackgroundTap = vi.fn();
    renderCanvas({ onNodeTap, onBackgroundTap });
    const cy = lastCy();

    cy.tapNode('a');
    expect(onNodeTap).toHaveBeenCalledWith(expect.objectContaining({ id: 'a', payload: 1 }));
    expect(onBackgroundTap).not.toHaveBeenCalled();

    cy.tapBackground();
    expect(onBackgroundTap).toHaveBeenCalledTimes(1);
  });

  it('uses the latest handlers without recreating the instance', () => {
    const first = vi.fn();
    const second = vi.fn();
    const { rerenderWith } = renderCanvas({ onNodeTap: first });
    rerenderWith({ onNodeTap: second });
    lastCy().tapNode('b');
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledWith(expect.objectContaining({ id: 'b' }));
    expect(cyInstances).toHaveLength(1);
  });

  it('restyles when the stylesheet changes', () => {
    const { rerenderWith } = renderCanvas();
    const next: StylesheetJson = [{ selector: 'node', style: { label: 'data(id)' } }];
    rerenderWith({ stylesheet: next });
    expect(lastCy().calls.style).toContain(next);
  });

  it('selects the node named by selectedId', () => {
    const { rerenderWith } = renderCanvas({ selectedId: 'a' });
    const cy = lastCy();
    expect(cy.node('a')!.selected).toBe(true);
    rerenderWith({ selectedId: 'b' });
    expect(cy.node('a')!.selected).toBe(false);
    expect(cy.node('b')!.selected).toBe(true);
    rerenderWith({ selectedId: null });
    expect(cy.node('b')!.selected).toBe(false);
  });

  it('draws the legend it is given, and nothing when it is empty', () => {
    const { rerenderWith } = renderCanvas();
    const strip = screen.getByLabelText('Legend');
    expect(screen.getByText('Kind one')).toBeInTheDocument();
    expect(screen.getByText('Link')).toBeInTheDocument();
    // Below the drawing and in the flow, so it takes height and covers nothing
    expect(['', 'static', 'relative']).toContain(getComputedStyle(strip).position);
    expect(screen.getByTestId('graph-canvas').parentElement?.nextElementSibling).toBe(strip);
    rerenderWith({ legend: [] });
    expect(screen.queryByLabelText('Legend')).not.toBeInTheDocument();
  });

  it('shows the empty state instead of a drawing when there are no nodes', () => {
    renderCanvas({ elements: [] });
    expect(screen.getByText('Nothing here')).toBeInTheDocument();
    expect(screen.queryByLabelText('Legend')).not.toBeInTheDocument();
    expect(lastCy().calls.fit).toHaveLength(0);
  });

  it('destroys the instance on unmount', () => {
    const { unmount } = renderCanvas();
    const cy = lastCy();
    expect(cy.destroyed).toBe(false);
    unmount();
    expect(cy.calls.destroy).toBe(1);
  });

  describe('resize', () => {
    let resizeCallbacks: (() => void)[] = [];
    const OriginalObserver = global.ResizeObserver;

    beforeEach(() => {
      resizeCallbacks = [];
      global.ResizeObserver = class {
        constructor(cb: () => void) {
          resizeCallbacks.push(cb);
        }
        observe() {}
        unobserve() {}
        disconnect() {}
      } as unknown as typeof ResizeObserver;
      vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(800);
      vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(400);
    });

    afterEach(() => {
      global.ResizeObserver = OriginalObserver;
      vi.restoreAllMocks();
    });

    it('passes the container aspect to the layout', () => {
      const layout = vi.fn();
      renderCanvas({ layout });
      expect(layout.mock.calls[0][1]).toBe(2);
    });

    it('resizes and fits again while the user has not moved the view', () => {
      renderCanvas();
      const cy = lastCy();
      act(() => resizeCallbacks.forEach((cb) => cb()));
      expect(cy.calls.resize).toBe(1);
      expect(cy.calls.fit).toHaveLength(2);
    });

    it.each([
      ['a pan', (cy: FakeCy) => { cy.panPos = { x: 40, y: 0 }; }],
      ['a wheel zoom', (cy: FakeCy) => { cy.zoomLevel = 1.6; }],
      ['the zoom button', (cy: FakeCy) => zoomBy(cy as unknown as Core, 1.25)],
    ])('keeps the camera on resize after %s', (_name, move) => {
      renderCanvas();
      const cy = lastCy();
      move(cy);
      act(() => resizeCallbacks.forEach((cb) => cb()));
      expect(cy.calls.resize).toBe(1);
      expect(cy.calls.fit).toHaveLength(1);
    });

    it('follows a resize again after Fit, with the limits of that fit', () => {
      renderCanvas({ fitPadding: 16 });
      const cy = lastCy();
      expect(cy.calls.fit).toEqual([[undefined, 16]]);
      cy.panPos = { x: 40, y: 0 };
      fitGraph(cy as unknown as Core, { padding: 20 });
      act(() => resizeCallbacks.forEach((cb) => cb()));
      expect(cy.calls.fit).toEqual([[undefined, 16], [undefined, 20], [undefined, 20]]);
    });
  });

  describe('neighbour highlight (BO.17)', () => {
    // a - b - c, and d on its own
    const chain: ElementDefinition[] = [
      { group: 'nodes', data: { id: 'a' } },
      { group: 'nodes', data: { id: 'b' } },
      { group: 'nodes', data: { id: 'c' } },
      { group: 'nodes', data: { id: 'd' } },
      { group: 'edges', data: { id: 'ab', source: 'a', target: 'b' } },
      { group: 'edges', data: { id: 'bc', source: 'b', target: 'c' } },
    ];
    const faded = () =>
      lastCy()
        .store.filter((el) => String(el.classes ?? '').split(/\s+/).includes('faded'))
        .map((el) => String(el.data.id))
        .sort();

    it('fades the complement of the tapped node\'s neighbourhood; a background tap restores it', () => {
      const onBackgroundTap = vi.fn();
      renderCanvas({ elements: chain, onBackgroundTap });
      const cy = lastCy();
      act(() => cy.tapNode('a'));
      expect(faded()).toEqual(['bc', 'c', 'd']);
      expect(cy.store.find((el) => el.data.id === 'ab')!.classes).toMatch(/\bhighlighted\b/);
      act(() => cy.tapNode('b'));
      expect(faded()).toEqual(['d']);
      act(() => cy.tapBackground());
      expect(faded()).toEqual([]);
      expect(onBackgroundTap).toHaveBeenCalledTimes(1);
    });

    it('clears the highlight on Esc and asks the view to clear its selection', () => {
      const onBackgroundTap = vi.fn();
      renderCanvas({ elements: chain, onBackgroundTap });
      const cy = lastCy();
      act(() => cy.tapNode('c'));
      expect(faded()).toEqual(['a', 'ab', 'd']);
      act(() => {
        document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      });
      expect(faded()).toEqual([]);
      expect(onBackgroundTap).toHaveBeenCalledTimes(1);
      // Nothing selected: Esc does nothing.
      act(() => {
        document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      });
      expect(onBackgroundTap).toHaveBeenCalledTimes(1);
    });

    it('leaves Esc to a control outside the graph that has the focus', () => {
      const onBackgroundTap = vi.fn();
      renderCanvas({ elements: chain, onBackgroundTap });
      act(() => lastCy().tapNode('c'));
      const outside = document.createElement('input');
      document.body.appendChild(outside);
      act(() => {
        outside.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      });
      expect(faded()).toEqual(['a', 'ab', 'd']);
      expect(onBackgroundTap).not.toHaveBeenCalled();
      outside.remove();
    });

    it('previews the highlight on hover only while nothing is selected', () => {
      renderCanvas({ elements: chain });
      const cy = lastCy();
      act(() => cy.pointer('mouseover', 'd'));
      expect(faded()).toEqual(['a', 'ab', 'b', 'bc', 'c']);
      act(() => cy.pointer('mouseout', 'd'));
      expect(faded()).toEqual([]);
      act(() => cy.tapNode('a'));
      act(() => cy.pointer('mouseover', 'd'));
      expect(faded()).toEqual(['bc', 'c', 'd']);
    });

    it('follows a controlled selection, and keeps it when the elements are replaced', () => {
      const { rerenderWith } = renderCanvas({ elements: chain, selectedId: 'b' });
      expect(faded()).toEqual(['d']);
      rerenderWith({ elements: [...chain], selectedId: 'b' });
      expect(faded()).toEqual(['d']);
      rerenderWith({ elements: chain, selectedId: null });
      expect(faded()).toEqual([]);
      // A tap the view ignores (it keeps the selection null) does not stick.
      act(() => lastCy().tapNode('a'));
      expect(faded()).toEqual([]);
    });
  });
});

describe('fit with a zoom limit (#512)', () => {
  beforeEach(() => {
    resetCytoscapeMock();
  });

  /** A canvas whose next fit lands on `zoom`. */
  function fittedAt(zoom: number) {
    renderCanvas();
    const cy = lastCy();
    cy.zoomLevel = zoom;
    cy.calls.fit.length = 0;
    cy.calls.zoom.length = 0;
    cy.calls.center.length = 0;
    return cy;
  }

  it.each([
    ['fitView', (cy: Core) => fitView(cy, 1)],
    ['fitGraph', (cy: Core) => fitGraph(cy, { maxZoom: 1 })],
  ])('%s stops at the limit, centred, and leaves a smaller zoom alone', (_name, fit) => {
    const near = fittedAt(2.4);
    fit(near as unknown as Core);
    expect(near.calls.fit).toEqual([[undefined, GRAPH_FIT_PADDING]]);
    expect(near.zoomLevel).toBe(1);
    expect(near.calls.center).toHaveLength(1);

    const far = fittedAt(0.4);
    fit(far as unknown as Core);
    expect(far.zoomLevel).toBe(0.4);
    expect(far.calls.center).toHaveLength(0);
  });

  it('fills the canvas as before without a limit', () => {
    const cy = fittedAt(2.4);
    fitGraph(cy as unknown as Core);
    fitView(cy as unknown as Core);
    expect(cy.calls.fit).toHaveLength(2);
    expect(cy.zoomLevel).toBe(2.4);
    expect(cy.calls.zoom).toHaveLength(0);
    expect(() => fitGraph(null, { maxZoom: 1 })).not.toThrow();
  });
});
