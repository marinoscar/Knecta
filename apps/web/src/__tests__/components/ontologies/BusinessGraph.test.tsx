import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';

vi.mock('cytoscape', () => import('../../helpers/cytoscapeMock').then((m) => m.cytoscapeModule()));
vi.mock('cytoscape-dagre', () => import('../../helpers/cytoscapeMock').then((m) => m.dagreModule()));

import { render } from '../../utils/test-utils';
import { BusinessGraph } from '../../../components/ontologies/business/BusinessGraph';
import type { Neighbourhood } from '../../../services/businessOntology';
import { lastCy, resetCytoscapeMock } from '../../helpers/cytoscapeMock';
import { LONG_DESCRIPTION, salesNeighbourhood, salesOverview } from '../../fixtures/businessNeighbourhood';

function legendLabels(): string[] {
  return within(screen.getByLabelText('Legend'))
    .getAllByRole('listitem')
    .map((li) => li.textContent ?? '');
}

/** Text drawn in the HTML card layer, once it has placed the cards. */
async function cardLayerText(): Promise<string> {
  const layer = await screen.findByTestId('card-label-layer');
  await waitFor(() => expect(layer.querySelectorAll('[data-card]').length).toBeGreaterThan(0));
  return layer.textContent ?? '';
}

/** A view large enough for every card: the layout puts them on all sides of the centre. */
function showEveryCard(): void {
  act(() => {
    Object.assign(lastCy(), { panPos: { x: 5000, y: 5000 }, viewWidth: 10000, viewHeight: 10000 });
    lastCy().emit('viewport');
  });
}

/** Every table name the fixture's mapping draws on. */
const TABLES = salesNeighbourhood.concepts.flatMap((c) => c.sources ?? []);

describe('BusinessGraph', () => {
  beforeEach(() => {
    resetCytoscapeMock();
  });

  it('draws concept cards, a relationship node, a group and KPIs on one instance', () => {
    render(<BusinessGraph neighbourhood={salesNeighbourhood} view="business" kpiSource={salesOverview} />);
    const cy = lastCy();
    expect(cy.nodeIds()).toEqual(expect.arrayContaining(['c:Order', 'c:Customer', 'r:SalesRep.closed', 'g:Order.contains', 'k:Order:Revenue']));
    expect(cy.calls.layout[0].options).toMatchObject({ name: 'dagre' });
    expect(Number(cy.node('c:Order')!.data.cardWidth)).toBeGreaterThan(0);
  });

  it('changes the element set when the view changes', () => {
    const { rerender } = render(<BusinessGraph neighbourhood={salesNeighbourhood} view="business" />);
    const cy = lastCy();
    expect(cy.node('c:Order')!.classes).not.toMatch(/\bmapping\b/);
    const placed = cy.store.find((e) => e.data.id === 'e:Order.placed_by')!;
    expect(placed.data.label).toBe('is placed by');

    rerender(<BusinessGraph neighbourhood={salesNeighbourhood} view="mapping" />);
    expect(cy.node('c:Order')!.classes).toMatch(/\bmapping\b/);
    expect(cy.store.find((e) => e.data.id === 'e:Order.placed_by')!.data.label).toBe('is placed by \u00b7 Mapped');
    expect(screen.getByText('4 mapped \u00b7 1 partial \u00b7 1 conflicting \u00b7 1 no data')).toBeInTheDocument();
  });

  it('asks for another view from the view switch', () => {
    const onViewChange = vi.fn();
    render(<BusinessGraph neighbourhood={salesNeighbourhood} view="business" onViewChange={onViewChange} />);
    fireEvent.click(screen.getByRole('button', { name: 'Physical' }));
    expect(onViewChange).toHaveBeenCalledWith('physical');
  });

  it('clamps a long description to two lines with an ellipsis', async () => {
    render(<BusinessGraph neighbourhood={salesNeighbourhood} view="business" />);
    showEveryCard();
    await cardLayerText();
    const card = await waitFor(() => screen.getByTestId('card-label-layer').querySelector('[data-card="c:Customer"]')!);
    const body = card.querySelector('[data-part="body"]')!.textContent ?? '';
    const lines = body.split('\n');
    expect(lines).toHaveLength(2);
    expect(lines[1].endsWith('\u2026')).toBe(true);
    expect(body.replace(/\s+/g, ' ').length).toBeLessThan(LONG_DESCRIPTION.length);
    // and the card height follows the clamped text, not the whole description
    expect(Number(lastCy().node('c:Customer')!.data.cardHeight)).toBeLessThan(200);
  });

  it('shows no table or column name in the Business view; the Mapping view names the sources', async () => {
    const { rerender } = render(<BusinessGraph neighbourhood={salesNeighbourhood} view="business" kpiSource={salesOverview} />);
    const text = await cardLayerText();
    const canvasText = lastCy()
      .store.map((e) => `${String(e.data.label ?? '')} ${String(e.data.title ?? '')} ${String(e.data.subtitle ?? '')}`)
      .join(' ');
    const page = document.body.textContent ?? '';
    for (const table of TABLES) {
      expect(text).not.toContain(table);
      expect(canvasText).not.toContain(table);
      expect(page).not.toContain(table);
    }

    rerender(<BusinessGraph neighbourhood={salesNeighbourhood} view="mapping" kpiSource={salesOverview} />);
    await waitFor(() => expect(screen.getByTestId('card-label-layer').textContent).toContain('sales.orders'));
  });

  it('draws the status as a label beside a dot, and Calculated as a tag', async () => {
    render(<BusinessGraph neighbourhood={salesNeighbourhood} view="business" />);
    await cardLayerText();
    showEveryCard();
    await waitFor(() => expect(screen.getByTestId('card-label-layer').querySelectorAll('[data-card]')).toHaveLength(8));
    const text = screen.getByTestId('card-label-layer').textContent ?? '';
    for (const label of ['Mapped', 'Partly mapped', 'Sources disagree', 'No data yet', 'Calculated']) expect(text).toContain(label);
    expect(text).toContain('Active');
    expect(text).toContain('+1');
  });

  it('gives every relationship name a place on its line, and again after a card was dragged', () => {
    render(<BusinessGraph neighbourhood={salesNeighbourhood} view="business" />);
    const cy = lastCy();
    const named = () => cy.store.filter((el) => el.group === 'edges' && String(el.classes).split(' ').includes('named'));
    expect(named().map((el) => el.data.label).sort()).toEqual(
      cy.store.filter((el) => el.group === 'edges' && el.data.label).map((el) => el.data.label).sort(),
    );
    const places = named().map((el) => el.data.nameAt);
    expect(places.every((at) => Number(at) >= 0)).toBe(true);

    const line = named().find((el) => el.data.id === 'e:Order.placed_by')!;
    const before = line.data.nameAt;
    act(() => cy.dropNode('c:Customer', { x: 1500, y: 900 }));
    expect(line.data.nameAt).not.toBe(before);
  });

  it('puts the cards and names back with "Re-arrange", whatever was dragged or selected', () => {
    const { rerender } = render(<BusinessGraph neighbourhood={salesNeighbourhood} view="business" />);
    const cy = lastCy();
    const picture = () => cy.store.map((el) => [el.data.id, el.position, el.data.nameAt]);
    const rearrange = () => fireEvent.click(screen.getByRole('button', { name: 'Re-arrange' }));
    // jsdom gives the canvas no size, the fake graph has one: take the picture at the size "Re-arrange" uses.
    rearrange();
    const first = JSON.stringify(picture());
    act(() => cy.dropNode('c:Customer', { x: 4000, y: 30 }));
    rerender(<BusinessGraph neighbourhood={salesNeighbourhood} view="business" selectedConcept="Customer" />);
    expect(JSON.stringify(picture())).not.toBe(first);
    rearrange();
    expect(JSON.stringify(picture())).toBe(first);
    expect(cy.node('c:Customer')!.selected).toBe(true);
  });

  it('lists only what is drawn in the legend', () => {
    const lone: Neighbourhood = { center: 'Region', concepts: [salesNeighbourhood.concepts[7]], relationships: [], groups: [], truncated: false };
    const { rerender } = render(<BusinessGraph neighbourhood={lone} view="business" />);
    expect(legendLabels()).toEqual(['Business concept', 'Mapped']);

    rerender(<BusinessGraph neighbourhood={salesNeighbourhood} view="business" kpiSource={salesOverview} />);
    expect(legendLabels()).toEqual([
      'Business concept',
      'Calculated concept',
      'KPI',
      'Relationship',
      'Relationship of 3 or more',
      'Calculated relationship',
      'Inherited relationship',
      'Group',
      'Mapped',
      'Partly mapped',
      'Sources disagree',
      'No data yet',
    ]);
  });

  it('selects a concept on tap, recentres on double tap and expands a group on tap', () => {
    const onSelectConcept = vi.fn();
    const onRecentre = vi.fn();
    const onExpandGroup = vi.fn();
    render(
      <BusinessGraph
        neighbourhood={salesNeighbourhood}
        view="business"
        onSelectConcept={onSelectConcept}
        onRecentre={onRecentre}
        onExpandGroup={onExpandGroup}
      />,
    );
    const cy = lastCy();
    act(() => cy.tapNode('c:Customer'));
    expect(onSelectConcept).toHaveBeenCalledWith('Customer');
    act(() => cy.doubleTapNode('c:Product'));
    expect(onRecentre).toHaveBeenCalledWith('Product');
    act(() => cy.tapNode('g:Order.contains'));
    expect(onExpandGroup).toHaveBeenCalledWith('Order.contains');
    act(() => cy.tapBackground());
    expect(onSelectConcept).toHaveBeenLastCalledWith(null);
  });

  it('selects the concept named by the page', () => {
    render(<BusinessGraph neighbourhood={salesNeighbourhood} view="business" selectedConcept="Product" />);
    expect(lastCy().node('c:Product')!.selected).toBe(true);
  });

  it('shows every sentence and the multiplicity in words when a line is hovered', () => {
    render(<BusinessGraph neighbourhood={salesNeighbourhood} view="business" />);
    act(() => lastCy().pointer('mouseover', 'e:Order.placed_by'));
    const tip = screen.getByRole('tooltip');
    expect(tip).toHaveTextContent('Order is placed by Customer');
    expect(tip).toHaveTextContent('Customer places Order');
    expect(tip).toHaveTextContent('Each order is placed by at most one customer.');
    act(() => lastCy().pointer('mouseout', 'e:Order.placed_by'));
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  });

  it('drives the instance from the toolbar', () => {
    render(<BusinessGraph neighbourhood={salesNeighbourhood} view="business" />);
    const cy = lastCy();
    const fits = cy.calls.fit.length;
    fireEvent.click(screen.getByRole('button', { name: 'Fit to screen' }));
    expect(cy.calls.fit.length).toBe(fits + 1);
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
    expect(cy.calls.zoom.at(-1)).toMatchObject({ level: 1.25 });
    fireEvent.click(screen.getByRole('button', { name: 'Zoom out' }));
    expect(cy.calls.zoom.at(-1)).toMatchObject({ level: 1 });
    const layouts = cy.calls.layout.length;
    fireEvent.click(screen.getByRole('button', { name: 'Re-arrange' }));
    expect(cy.calls.layout.length).toBeGreaterThan(layouts);
    expect(screen.getByText('8 concepts \u00b7 6 relationships')).toBeInTheDocument();
  });

  it('lists concepts that are not connected, and opens one alone', () => {
    const onRecentre = vi.fn();
    const onShowAll = vi.fn();
    render(
      <BusinessGraph
        neighbourhood={salesNeighbourhood}
        view="business"
        onRecentre={onRecentre}
        onShowAllUnconnected={onShowAll}
        unconnected={{ total: 37, items: [{ name: 'WeatherReading', displayName: 'Weather Reading', domain: null, kindOf: [], summary: 'Wind and waves', linkCount: 0, attributeCount: 3, status: 'none', calculated: false }] }}
      />,
    );
    const shelf = screen.getByRole('complementary', { name: 'Not connected to anything' });
    expect(within(shelf).getByText('Not connected to anything · 37')).toBeInTheDocument();
    fireEvent.click(within(shelf).getByRole('button', { name: /weather reading/i }));
    expect(onRecentre).toHaveBeenCalledWith('WeatherReading');
    fireEvent.click(within(shelf).getByRole('button', { name: 'Show all 37' }));
    expect(onShowAll).toHaveBeenCalled();
  });

  it('draws text only for the cards in view', async () => {
    render(<BusinessGraph neighbourhood={salesNeighbourhood} view="business" />);
    await cardLayerText();
    const drawn = screen.getByTestId('card-label-layer').querySelectorAll('[data-card]').length;
    expect(drawn).toBeGreaterThan(0);
    expect(drawn).toBeLessThan(8);
  });

  it('hides the card text layer when zoomed far out (titles only, on the canvas)', async () => {
    render(<BusinessGraph neighbourhood={salesNeighbourhood} view="business" />);
    await cardLayerText();
    const cy = lastCy();
    expect(cy.node('c:Order')!.classes).toMatch(/html-text/);
    act(() => {
      cy.zoomLevel = 0.2;
      cy.emit('viewport');
    });
    await waitFor(() => expect(screen.getByTestId('card-label-layer').querySelectorAll('[data-card]')).toHaveLength(0));
    expect(cy.node('c:Order')!.classes).not.toMatch(/html-text/);
    expect(cy.node('c:Order')!.data.label).toBe('Order');
  });

  describe('highlight and recentring (BO.17)', () => {
    const fadedNodes = () =>
      lastCy()
        .store.filter((el) => el.group === 'nodes' && String(el.classes ?? '').split(/\s+/).includes('faded'))
        .map((el) => String(el.data.id));
    const lit = () => lastCy().nodeIds().filter((id) => !fadedNodes().includes(id)).sort();

    it('lights the selected concept and its neighbours and fades the rest, text included', async () => {
      render(<BusinessGraph neighbourhood={salesNeighbourhood} view="business" selectedConcept="Customer" />);
      // Customer: placed_by to Order, a role in SalesRep.closed (the relationship node)
      expect(lit()).toEqual(['c:Customer', 'c:Order', 'r:SalesRep.closed']);
      expect(fadedNodes()).toContain('c:Product');
      await cardLayerText();
      showEveryCard();
      lastCy().emit('render');
      const layer = screen.getByTestId('card-label-layer');
      await waitFor(() => expect(layer.querySelector('[data-card="c:Product"]')).toHaveAttribute('data-faded', 'true'));
      await waitFor(() => expect(layer.querySelector('[data-card="c:Customer"]')).toBeInTheDocument());
      expect(layer.querySelector('[data-card="c:Customer"]')).not.toHaveAttribute('data-faded');
    });

    it('highlights every role player of a tapped relationship node, and clears it on a background tap', () => {
      const onSelectConcept = vi.fn();
      render(<BusinessGraph neighbourhood={salesNeighbourhood} view="business" selectedConcept={null} onSelectConcept={onSelectConcept} />);
      const cy = lastCy();
      act(() => cy.tapNode('r:SalesRep.closed'));
      expect(lit()).toEqual(['c:Customer', 'c:Order', 'c:SalesRep', 'r:SalesRep.closed']);
      expect(onSelectConcept).not.toHaveBeenCalled();
      act(() => cy.tapBackground());
      expect(fadedNodes()).toEqual([]);
      expect(onSelectConcept).toHaveBeenLastCalledWith(null);
    });

    it('reads "Centred on" the centre and recentres on the selected concept from "Centre here"', () => {
      const onRecentre = vi.fn();
      const { rerender } = render(
        <BusinessGraph neighbourhood={salesNeighbourhood} view="business" selectedConcept={null} onRecentre={onRecentre} />,
      );
      expect(screen.getByText('Centred on Order')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /centre here/i })).toBeDisabled();
      rerender(<BusinessGraph neighbourhood={salesNeighbourhood} view="business" selectedConcept="SalesRep" onRecentre={onRecentre} />);
      fireEvent.click(screen.getByRole('button', { name: 'Centre here: Sales Rep' }));
      expect(onRecentre).toHaveBeenCalledWith('SalesRep');
      // the centre itself cannot be centred again
      rerender(<BusinessGraph neighbourhood={salesNeighbourhood} view="business" selectedConcept="Order" onRecentre={onRecentre} />);
      expect(screen.getByRole('button', { name: /centre here/i })).toBeDisabled();
    });

    it('offers 1 to 3 hops when the page lets the depth change', () => {
      const onDepthChange = vi.fn();
      render(<BusinessGraph neighbourhood={salesNeighbourhood} view="business" depth={1} onDepthChange={onDepthChange} />);
      expect(screen.getByRole('button', { name: '1 hop' })).toHaveAttribute('aria-pressed', 'true');
      fireEvent.click(screen.getByRole('button', { name: '3 hops' }));
      expect(onDepthChange).toHaveBeenCalledWith(3);
    });
  });
});
