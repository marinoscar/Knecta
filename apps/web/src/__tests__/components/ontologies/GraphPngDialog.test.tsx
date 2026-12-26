/**
 * The "Download PNG" dialog and its hook (#537): defaults, the choices, the
 * busy, fallback and error states, cancel, and the small-text notice at 9 px.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { createTheme } from '@mui/material';
import type { Core } from 'cytoscape';

vi.mock('cytoscape', () => import('../../helpers/cytoscapeMock').then((m) => m.cytoscapeModule()));
vi.mock('cytoscape-dagre', () => import('../../helpers/cytoscapeMock').then((m) => m.dagreModule()));

import { render } from '../../utils/test-utils';
import { mockViewportWidth } from '../../utils/viewport';
import { OntologyGraph } from '../../../components/ontologies/OntologyGraph';
import { SMALL_TEXT_NOTICE } from '../../../components/ontologies/graph/GraphPngDialog';
import { estimateScale } from '../../../components/ontologies/graph/graphPng';
import { FALLBACK_4K_WARNING, PNG_FAILED, useGraphPng } from '../../../components/ontologies/graph/useGraphPng';
import type { GraphPngOptions } from '../../../components/ontologies/graph/useGraphPng';
import type { OntologyGraph as OntologyGraphType } from '../../../types';
import { FakeCy, drawPng, lastCy, pngControl, resetCytoscapeMock } from '../../helpers/cytoscapeMock';
import { installCanvasStubs, textsOf } from '../../helpers/canvasStubs';
import type { CanvasStubs } from '../../helpers/canvasStubs';

const graph: OntologyGraphType = {
  nodes: [
    { id: '1', label: 'Dataset', name: 'orders', properties: {} },
    { id: '2', label: 'Dataset', name: 'customers', properties: {} },
  ],
  edges: [{ id: 'e', source: '1', target: '2', type: 'RELATES_TO', properties: { name: 'o_c' } }],
};

let canvas: CanvasStubs;
let restoreViewport: (() => void) | undefined;
beforeEach(() => {
  resetCytoscapeMock();
  canvas = installCanvasStubs();
});
afterEach(() => {
  canvas.restore();
  restoreViewport?.();
  restoreViewport = undefined;
});

const action = () => screen.getByRole('button', { name: 'Download PNG' });
function open() {
  fireEvent.click(action());
  return screen.getByRole('dialog', { name: 'Download PNG' });
}
const radio = (name: string) => screen.getByRole('radio', { name });
const frameBox = () => screen.getByRole('checkbox', { name: 'Include title and legend' });
const download = () => fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /^Download( again)?$/ }));
const closed = () => waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
const longEdges = () => canvas.made.map((f) => Math.max(f.width, f.height));

function renderGraph() {
  render(<OntologyGraph graph={graph} />);
  return lastCy();
}

describe('Download PNG dialog', () => {
  it('opens with the whole diagram, 8K, title and legend on; Download saves that and closes', async () => {
    renderGraph();
    open();
    expect(radio('Whole diagram')).toBeChecked();
    expect(radio('8K (7680 px)')).toBeChecked();
    expect(frameBox()).toBeChecked();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    download();
    await closed();
    expect(canvas.saved).toHaveLength(1);
    expect(canvas.saved[0].fileName).toMatch(/^Ontology_physical_\d{4}-\d{2}-\d{2}_8k\.png$/);
    expect(canvas.saved[0].blob!.size).toBeGreaterThan(0);
    expect(longEdges()).toEqual([7680]);
    const texts = textsOf(canvas.made[0].ctx).map((t) => t.text);
    expect(texts[0]).toBe('Ontology');
    expect(texts[1]).toMatch(/^Physical view \u00b7 \w{3} \d{1,2}, \d{4}$/);
    expect(texts.length).toBeGreaterThan(2);
  });

  it('uses the choices made, and starts from the defaults again when reopened', async () => {
    const live = renderGraph();
    live.zoomLevel = 2;
    open();
    fireEvent.click(radio('Current view only'));
    fireEvent.click(radio('4K (3840 px)'));
    fireEvent.click(frameBox());
    download();
    await closed();
    expect(canvas.saved[0].fileName).toMatch(/_4k\.png$/);
    expect(longEdges()).toEqual([3840]);
    expect(textsOf(canvas.made[0].ctx)).toEqual([]);
    // The view's shape: 1000 x 700.
    expect(canvas.made[0]).toMatchObject({ width: 3840, height: 2688 });

    open();
    expect(radio('Whole diagram')).toBeChecked();
    expect(radio('8K (7680 px)')).toBeChecked();
    expect(frameBox()).toBeChecked();
  });

  it('shows progress and cannot be closed or changed while the file is made', async () => {
    let release = () => {};
    renderGraph();
    pngControl.draw = (cy, o) => new Promise((resolve) => (release = () => void drawPng(cy, o).then(resolve)));
    open();
    download();
    const busy = await screen.findByRole('button', { name: /Making the picture/ });
    expect(busy).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    expect(radio('Current view only')).toBeDisabled();
    expect(frameBox()).toBeDisabled();
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    await waitFor(() => expect(lastCy().calls.png).toHaveLength(1));
    release();
    await closed();
    expect(canvas.saved).toHaveLength(1);
  });

  it('says the file is 4K when 8K cannot be made, until the choices change', async () => {
    renderGraph();
    canvas.control.noContext = (w, h) => Math.max(w, h) > 3840;
    open();
    download();
    expect(await screen.findByText(FALLBACK_4K_WARNING)).toBeInTheDocument();
    expect(canvas.saved.map((s) => s.fileName.slice(-7))).toEqual(['_4k.png']);
    expect(screen.getByRole('button', { name: 'Download again' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Close' })).toBeEnabled();
    fireEvent.click(radio('4K (3840 px)'));
    expect(screen.queryByText(FALLBACK_4K_WARNING)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Download' })).toBeInTheDocument();
  });

  it('shows an error, saves nothing and leaves the graph as it was when both sizes fail', async () => {
    const live = renderGraph();
    live.node('1')!.selected = true;
    live.zoomLevel = 0.1;
    live.panPos = { x: 5, y: 6 };
    const before = structuredClone(live.store);
    canvas.control.blob = () => null;
    open();
    download();
    expect(await screen.findByRole('alert')).toHaveTextContent(PNG_FAILED);
    expect(canvas.saved).toEqual([]);
    expect(live.store).toEqual(before);
    expect([live.zoomLevel, live.panPos]).toEqual([0.1, { x: 5, y: 6 }]);
    expect(screen.getByRole('button', { name: 'Download' })).toBeEnabled();
    expect(document.querySelector('[data-testid="graph-png-copy"]')).toBeNull();
  });

  it('Cancel closes without making a file', async () => {
    renderGraph();
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await closed();
    expect(canvas.saved).toEqual([]);
    expect(canvas.made).toEqual([]);
  });

  it('fills a phone screen and has 44 px targets', () => {
    restoreViewport = mockViewportWidth(390);
    renderGraph();
    fireEvent.click(screen.getByRole('button', { name: 'More graph tools' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Download PNG' }));
    const dialog = screen.getByRole('dialog', { name: 'Download PNG' });
    expect(dialog).toHaveClass('MuiDialog-paperFullScreen');
    for (const label of ['Whole diagram', 'Current view only', '4K (3840 px)', '8K (7680 px)']) {
      expect(radio(label).closest('label')).toHaveStyle({ minHeight: '44px' });
    }
    expect(frameBox().closest('label')).toHaveStyle({ minHeight: '44px' });
    for (const name of ['Cancel', 'Download']) expect(within(dialog).getByRole('button', { name })).toHaveStyle({ minHeight: '44px' });
  });
});

describe('small-text notice', () => {
  const theme = createTheme();
  const box = { x1: -60, y1: -20, x2: 20060, y2: 1020 };

  function live() {
    const cy = new FakeCy({});
    cy.add([{ data: { id: 'a' }, position: { x: 0, y: 0 } }, { data: { id: 'b' }, position: { x: 20000, y: 1000 } }]);
    cy.zoomLevel = 1;
    return cy;
  }

  function Harness(props: Partial<GraphPngOptions> & { cy: FakeCy }) {
    const png = useGraphPng({ view: 'physical', viewLabel: 'Physical view', stylesheet: [], legend: [], ready: true, smallestText: 10, ...props, cy: props.cy as unknown as Core });
    return (
      <>
        <button disabled={png.action.disabled} onClick={png.action.onClick}>
          {png.action.label}
        </button>
        {png.dialog}
      </>
    );
  }

  const scaleAt = (size: '4k' | '8k') => estimateScale({ size, area: 'whole', includeFrame: true, legend: [], theme }, box);
  /** The hook measures the whole diagram shortly after the dialog opens. */
  const measured = () => new Promise((resolve) => setTimeout(resolve, 80));

  it.each([
    ['just under 9 px', 0.99, true],
    ['just over 9 px', 1.01, false],
  ])('at %s in an 8K file', async (_name, factor, shown) => {
    render(<Harness cy={live()} smallestText={(9 / scaleAt('8k')) * factor} />);
    open();
    if (shown) {
      expect(await screen.findByText(SMALL_TEXT_NOTICE)).toBeInTheDocument();
      // Only for the whole diagram.
      fireEvent.click(radio('Current view only'));
      expect(screen.queryByText(SMALL_TEXT_NOTICE)).not.toBeInTheDocument();
    } else {
      await measured();
      expect(screen.queryByText(SMALL_TEXT_NOTICE)).not.toBeInTheDocument();
    }
  });

  it('depends on the size chosen', async () => {
    render(<Harness cy={live()} smallestText={(9 / scaleAt('8k')) * 1.2} />);
    open();
    await measured();
    expect(screen.queryByText(SMALL_TEXT_NOTICE)).not.toBeInTheDocument();
    fireEvent.click(radio('4K (3840 px)'));
    expect(screen.getByText(SMALL_TEXT_NOTICE)).toBeInTheDocument();
  });

  it('is never shown for text with a size of its own, and the view can add its own notice', async () => {
    const notice = vi.fn((area: unknown) => (area ? 'Only a part.' : 'Everything.'));
    render(<Harness cy={live()} smallestText={null} notice={notice} />);
    open();
    await measured();
    expect(screen.queryByText(SMALL_TEXT_NOTICE)).not.toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Everything.');
    fireEvent.click(radio('Current view only'));
    expect(screen.getByRole('alert')).toHaveTextContent('Only a part.');
  });

  it('disables the action until the drawing is ready', () => {
    render(<Harness cy={live()} ready={false} />);
    expect(action()).toBeDisabled();
  });

  it('shows the painter\u2019s warning once the file is saved', async () => {
    render(<Harness cy={live()} prepare={() => ({ painter: { paint: () => {} }, warning: 'Something is missing.' })} />);
    open();
    download();
    expect(await screen.findByText('Something is missing.')).toBeInTheDocument();
    expect(canvas.saved).toHaveLength(1);
  });
});
