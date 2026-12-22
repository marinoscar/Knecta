/**
 * Full screen for the ontology graph (#467): enter and exit by the button,
 * F and the browser's Esc (`fullscreenchange`), the app shell hidden, state
 * kept across views, the drawer and search in full screen, the fallback
 * without the Fullscreen API, Keyboard Lock and auto-hide.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLocation } from 'react-router-dom';

vi.mock('cytoscape', () => import('../../helpers/cytoscapeMock').then((m) => m.cytoscapeModule()));
vi.mock('cytoscape-dagre', () => import('../../helpers/cytoscapeMock').then((m) => m.dagreModule()));
vi.mock('@uiw/react-codemirror', () => ({
  default: ({ value }: { value: string }) => <textarea data-testid="code" value={value} readOnly />,
}));
vi.mock('@codemirror/lang-yaml', () => ({ yaml: () => [] }));

const service = vi.hoisted(() => ({
  getBusinessModel: vi.fn(),
  getMostConnectedConcept: vi.fn(),
  getNeighbourhood: vi.fn(),
  listConcepts: vi.fn(),
  seedBusinessModel: vi.fn(),
  getConcept: vi.fn(),
  getConceptMapping: vi.fn(),
  searchBusiness: vi.fn(),
  getBusinessSummary: vi.fn(),
}));
vi.mock('../../../services/businessOntology', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../services/businessOntology')>()),
  ...service,
}));

import { render, mockUser } from '../../utils/test-utils';
import { mockViewportWidth } from '../../utils/viewport';
import { ShellLayout } from '../../../components/shell';
import { OntologyGraphPanel } from '../../../components/ontologies/business/OntologyGraphPanel';
import { FULLSCREEN_AUTOHIDE_KEY } from '../../../components/ontologies/business/graphFullscreen';
import { resetCytoscapeMock } from '../../helpers/cytoscapeMock';
import { salesNeighbourhood } from '../../fixtures/businessNeighbourhood';
import { wellDetail, wellMapping } from '../../fixtures/conceptDetail';

function Location() {
  const loc = useLocation();
  return <output data-testid="location">{loc.search}</output>;
}

function renderPanel(route = '/', options: { shell?: boolean } = {}) {
  const panel = (
    <>
      <OntologyGraphPanel ontologyId="onto-1" canWrite graph={null} semanticModelName="sales_model" ontologyName="Asset maintenance" />
      <Location />
    </>
  );
  return render(options.shell ? <ShellLayout>{panel}</ShellLayout> : panel, { wrapperOptions: { route, user: mockUser } });
}

const search = () => new URLSearchParams(screen.getByTestId('location').textContent ?? '');
const frame = () => screen.getByTestId('graph-fullscreen-frame');
const enterButton = () => screen.findByRole('button', { name: 'Full screen (F)' });
const exitButton = () => screen.findByRole('button', { name: 'Exit full screen (Esc)' });

// A minimal Fullscreen API on the document.
let fullscreenElement: Element | null = null;
const requestFullscreen = vi.fn(() => {
  fullscreenElement = document.documentElement;
  document.dispatchEvent(new Event('fullscreenchange'));
  return Promise.resolve();
});
const exitFullscreen = vi.fn(() => {
  fullscreenElement = null;
  document.dispatchEvent(new Event('fullscreenchange'));
  return Promise.resolve();
});

function installFullscreenApi() {
  Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => fullscreenElement });
  Object.defineProperty(document, 'fullscreenEnabled', { configurable: true, value: true });
  Object.defineProperty(document, 'exitFullscreen', { configurable: true, value: exitFullscreen });
  Object.defineProperty(document.documentElement, 'requestFullscreen', { configurable: true, value: requestFullscreen });
}

function removeFullscreenApi() {
  Object.defineProperty(document.documentElement, 'requestFullscreen', { configurable: true, value: undefined });
  Object.defineProperty(document, 'exitFullscreen', { configurable: true, value: undefined });
}

beforeEach(() => {
  resetCytoscapeMock();
  window.localStorage.clear();
  fullscreenElement = null;
  requestFullscreen.mockClear();
  exitFullscreen.mockClear();
  installFullscreenApi();
  Object.values(service).forEach((fn) => fn.mockReset());
  service.getBusinessModel.mockResolvedValue({
    ontologyId: 'onto-1',
    exists: true,
    name: 'Sales',
    description: null,
    specVersion: '0.3.0.dev0',
    version: 4,
    counts: { concepts: 9, entityTypes: 8, valueTypes: 1, relationships: 9, mappings: 7 },
    updatedAt: null,
  });
  service.getMostConnectedConcept.mockResolvedValue('Order');
  // A user who can write also reads the summary on Explore, for the unmapped-concepts notice (#508).
  service.getBusinessSummary.mockResolvedValue({ domains: [], links: [], status: { mapped: 8, partial: 0, conflicting: 0, none: 0 }, notConnected: 0, calculated: 0, totalConcepts: 8 });
  service.getNeighbourhood.mockResolvedValue(salesNeighbourhood);
  service.listConcepts.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 5 });
  service.getConcept.mockResolvedValue(wellDetail);
  service.getConceptMapping.mockResolvedValue(wellMapping);
  service.searchBusiness.mockResolvedValue({ q: 'well', mode: 'semantic', results: [] });
});

afterEach(() => {
  Object.defineProperty(navigator, 'keyboard', { configurable: true, value: undefined });
});

describe('Graph full screen (#467)', () => {
  it('enters by the toolbar button and leaves by "Exit full screen (Esc)"', async () => {
    const user = userEvent.setup();
    renderPanel('/?entry=explore');
    await user.click(await enterButton());

    expect(frame()).toHaveAttribute('data-fullscreen', 'true');
    expect(requestFullscreen).toHaveBeenCalledTimes(1);
    const toolbar = await screen.findByRole('toolbar', { name: 'Graph tools' });
    expect(within(toolbar).getByText('Asset maintenance')).toBeInTheDocument();
    expect(await screen.findByRole('group', { name: 'Zoom' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Full screen (F)' })).not.toBeInTheDocument();

    await user.click(await exitButton());
    expect(frame()).toHaveAttribute('data-fullscreen', 'false');
    expect(exitFullscreen).toHaveBeenCalledTimes(1);
    expect(await enterButton()).toBeInTheDocument();
  });

  it('toggles with F, but not while typing in a text field', async () => {
    const user = userEvent.setup();
    renderPanel('/?entry=explore');
    await enterButton();

    const field = screen.getByRole('searchbox', { name: 'Search the ontology by meaning' });
    act(() => field.focus());
    await user.keyboard('f');
    expect(frame()).toHaveAttribute('data-fullscreen', 'false');

    act(() => field.blur());
    fireEvent.keyDown(document.body, { key: 'f' });
    expect(frame()).toHaveAttribute('data-fullscreen', 'true');
    fireEvent.keyDown(document.body, { key: 'F' });
    expect(frame()).toHaveAttribute('data-fullscreen', 'false');
  });

  it('follows the browser leaving full screen (Esc) and keeps the view, concept and query', async () => {
    const user = userEvent.setup();
    renderPanel('/?entry=explore&view=mapping&concept=Well&centre=Order');
    await user.click(await enterButton());
    await waitFor(() => expect(fullscreenElement).toBe(document.documentElement));

    // The browser's own Esc: only `fullscreenchange` reaches the page.
    act(() => {
      fullscreenElement = null;
      document.dispatchEvent(new Event('fullscreenchange'));
    });
    expect(frame()).toHaveAttribute('data-fullscreen', 'false');
    expect(search().get('view')).toBe('mapping');
    expect(search().get('concept')).toBe('Well');
    expect(search().get('centre')).toBe('Order');
    expect(search().has('fullscreen')).toBe(false);
  });

  it('hides the app shell while on and brings it back after', async () => {
    const user = userEvent.setup();
    renderPanel('/?entry=explore', { shell: true });
    const banner = screen.getByRole('banner');
    expect(banner).toBeVisible();

    await user.click(await enterButton());
    expect(banner).not.toBeVisible();
    expect(screen.getByTestId('shell-chrome-top')).toHaveStyle({ display: 'none' });

    await user.click(await exitButton());
    expect(banner).toBeVisible();
  });

  it('stays in full screen across view and entry switches', async () => {
    const user = userEvent.setup();
    renderPanel('/?entry=explore');
    await user.click(await enterButton());

    const toolbar = await screen.findByRole('toolbar', { name: 'Graph tools' });
    await user.click(within(toolbar).getByRole('button', { name: 'Mapping' }));
    expect(search().get('view')).toBe('mapping');
    expect(frame()).toHaveAttribute('data-fullscreen', 'true');

    service.getBusinessSummary.mockResolvedValue({ domains: [], links: [], status: {}, notConnected: 0, calculated: 0, totalConcepts: 8 });
    await user.click(within(await screen.findByRole('toolbar', { name: 'Graph tools' })).getByRole('button', { name: 'Browse' }));
    expect(search().get('entry')).toBe('browse');
    expect(frame()).toHaveAttribute('data-fullscreen', 'true');
    expect(await exitButton()).toBeInTheDocument();
  });

  it('opens the concept drawer over the graph in full screen and keeps it on exit', async () => {
    const user = userEvent.setup();
    renderPanel('/?entry=explore&concept=Well');
    await user.click(await enterButton());

    const drawer = await screen.findByTestId('concept-drawer');
    expect(drawer).toBeVisible();
    expect(frame()).toHaveAttribute('data-fullscreen', 'true');

    await user.click(await exitButton());
    expect(search().get('concept')).toBe('Well');
    expect(screen.getByTestId('concept-drawer')).toBeInTheDocument();
  });

  it('shows search results as a popover under the toolbar in full screen', async () => {
    const user = userEvent.setup();
    renderPanel('/?entry=explore&q=well');
    await screen.findByRole('region', { name: 'Search results' });
    expect(screen.queryByTestId('search-results-popover')).not.toBeInTheDocument();

    await user.click(await enterButton());
    const popover = await screen.findByTestId('search-results-popover');
    expect(within(popover).getByRole('region', { name: 'Search results' })).toBeInTheDocument();

    await user.click(await exitButton());
    expect(screen.queryByTestId('search-results-popover')).not.toBeInTheDocument();
    expect(search().get('q')).toBe('well');
  });

  it('falls back to hiding the shell where the Fullscreen API is missing, and Esc leaves', async () => {
    removeFullscreenApi();
    const user = userEvent.setup();
    renderPanel('/?entry=explore&concept=Well');
    await user.click(await enterButton());
    expect(frame()).toHaveAttribute('data-fullscreen', 'true');
    expect(requestFullscreen).not.toHaveBeenCalled();

    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(frame()).toHaveAttribute('data-fullscreen', 'false');
    // Esc left full screen only: the drawer and concept are kept.
    expect(search().get('concept')).toBe('Well');
  });

  it('with Keyboard Lock, a tap of Esc stays and a hold leaves', async () => {
    const lock = vi.fn(() => Promise.resolve());
    const unlock = vi.fn();
    Object.defineProperty(navigator, 'keyboard', { configurable: true, value: { lock, unlock } });
    const user = userEvent.setup();
    renderPanel('/?entry=explore');
    await user.click(await enterButton());
    await waitFor(() => expect(lock).toHaveBeenCalledWith(['Escape']));
    await act(async () => {
      await Promise.resolve();
    });

    fireEvent.keyDown(document.body, { key: 'Escape' });
    fireEvent.keyUp(document.body, { key: 'Escape' });
    await new Promise((r) => setTimeout(r, 700));
    expect(frame()).toHaveAttribute('data-fullscreen', 'true');

    fireEvent.keyDown(document.body, { key: 'Escape' });
    await waitFor(() => expect(frame()).toHaveAttribute('data-fullscreen', 'false'), { timeout: 1500 });
    expect(unlock).toHaveBeenCalled();
  });

  it('auto-hide is off by default; switched on, it is remembered and folds the tools to a pill when idle', async () => {
    const user = userEvent.setup();
    renderPanel('/?entry=explore');
    await user.click(await enterButton());

    await user.click(await screen.findByRole('button', { name: 'More full-screen tools' }));
    const item = await screen.findByRole('menuitemcheckbox', { name: 'Fold the tools when idle' });
    expect(item).toHaveAttribute('aria-checked', 'false');
    await user.click(item);
    expect(window.localStorage.getItem(FULLSCREEN_AUTOHIDE_KEY)).toBe('true');

    await waitFor(() => expect(screen.getByTestId('fullscreen-pill')).toBeInTheDocument(), { timeout: 5000 });
    await user.click(screen.getByRole('button', { name: 'Show the tools' }));
    expect(screen.queryByTestId('fullscreen-pill')).not.toBeInTheDocument();
  }, 10000);

  it('does not fold the tools while the drawer is open', async () => {
    window.localStorage.setItem(FULLSCREEN_AUTOHIDE_KEY, 'true');
    const user = userEvent.setup();
    renderPanel('/?entry=explore&concept=Well');
    await user.click(await enterButton());
    await new Promise((r) => setTimeout(r, 3300));
    expect(screen.queryByTestId('fullscreen-pill')).not.toBeInTheDocument();
  }, 10000);

  it('on a phone: one row (view menu, search, exit) and the drawer as a bottom sheet', async () => {
    const restore = mockViewportWidth(390);
    try {
      const user = userEvent.setup();
      renderPanel('/?entry=explore&concept=Well');
      await user.click(await enterButton());

      const toolbar = await screen.findByRole('toolbar', { name: 'Graph tools' });
      const menuButton = within(toolbar).getByRole('button', { name: /^View menu: Explore · Business/ });
      expect(within(toolbar).getByRole('button', { name: 'Search' })).toBeInTheDocument();
      expect(within(toolbar).getByRole('button', { name: 'Exit full screen (Esc)' })).toBeInTheDocument();
      expect(within(toolbar).queryByRole('searchbox')).not.toBeInTheDocument();

      const drawer = await screen.findByTestId('concept-drawer');
      expect(drawer.className).toMatch(/MuiDrawer-paperAnchorBottom/);

      await user.click(menuButton);
      await user.click(await screen.findByRole('menuitem', { name: 'Mapping' }));
      expect(search().get('view')).toBe('mapping');
      expect(frame()).toHaveAttribute('data-fullscreen', 'true');

      await user.click(within(await screen.findByRole('toolbar', { name: 'Graph tools' })).getByRole('button', { name: 'Search' }));
      expect(await screen.findByRole('searchbox', { name: 'Search the ontology by meaning' })).toBeInTheDocument();
    } finally {
      restore();
    }
  });
});
