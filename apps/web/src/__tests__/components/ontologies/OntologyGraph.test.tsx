import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, screen, within } from '@testing-library/react';

vi.mock('cytoscape', () => import('../../helpers/cytoscapeMock').then((m) => m.cytoscapeModule()));
vi.mock('cytoscape-dagre', () => import('../../helpers/cytoscapeMock').then((m) => m.dagreModule()));

import { render } from '../../utils/test-utils';
import { OntologyGraph } from '../../../components/ontologies/OntologyGraph';
import type { OntologyGraph as OntologyGraphType } from '../../../types';
import { cyInstances, lastCy, resetCytoscapeMock } from '../../helpers/cytoscapeMock';

const mockGraph: OntologyGraphType = {
  nodes: [
    { id: '1', label: 'Dataset', name: 'orders', properties: { source: 'db.public.orders', description: 'Orders table' } },
    { id: '2', label: 'Dataset', name: 'customers', properties: { source: 'db.public.customers' } },
    { id: '3', label: 'Field', name: 'id', properties: { datasetName: 'orders', expression: 'id', dataType: 'integer' } },
    { id: '4', label: 'Metric', name: 'total_revenue', properties: { expressions: '{"ANSI_SQL":"SUM(orders.amount)"}' } },
  ],
  edges: [
    { id: 'e1', source: '1', target: '3', type: 'HAS_FIELD', properties: {} },
    { id: 'e2', source: '1', target: '2', type: 'RELATES_TO', properties: { name: 'orders_to_customers' } },
    { id: 'e3', source: '4', target: '1', type: 'USES', properties: {} },
  ],
};

function legendLabels(): string[] {
  const legend = screen.getByLabelText('Legend');
  return within(legend)
    .getAllByRole('listitem')
    .map((li) => li.textContent ?? '');
}

describe('OntologyGraph', () => {
  beforeEach(() => {
    resetCytoscapeMock();
  });

  it('draws datasets and metrics as cards, without fields by default', () => {
    render(<OntologyGraph graph={mockGraph} />);
    const cy = lastCy();
    expect(cy.nodeIds()).toEqual(['1', '2', '4']);
    expect(cy.edgeIds()).toEqual(['e2', 'e3']);
    const orders = cy.node('1')!;
    expect(orders.classes).toBe('dataset');
    expect(orders.data.label).toBe('orders');
    expect(Number(orders.data.cardWidth)).toBeGreaterThan(0);
    expect(Number(orders.data.cardHeight)).toBeGreaterThan(0);
  });

  it('lays out with dagre and fits the view on first render', () => {
    render(<OntologyGraph graph={mockGraph} />);
    const cy = lastCy();
    expect(cy.calls.layout[0].options).toMatchObject({ name: 'dagre', rankDir: 'TB' });
    expect(cy.calls.fit).toHaveLength(1);
  });

  it('replaces the elements when showFields or showMetrics change, on the same instance', () => {
    const { rerender } = render(<OntologyGraph graph={mockGraph} />);
    rerender(<OntologyGraph graph={mockGraph} showFields />);
    // fields are listed inside the cards: same nodes, the dataset card is open
    expect(lastCy().nodeIds()).toEqual(['1', '2', '4']);
    expect(lastCy().node('1')!.classes).toBe('dataset open');
    // no node was added: keep the user's zoom
    expect(lastCy().calls.fit).toHaveLength(1);

    rerender(<OntologyGraph graph={mockGraph} showFields showMetrics={false} />);
    expect(lastCy().nodeIds()).toEqual(['1', '2']);
    expect(lastCy().calls.fit).toHaveLength(1);
    expect(cyInstances).toHaveLength(1);
  });

  it('calls onNodeClick with the graph node of the tapped card', () => {
    const onNodeClick = vi.fn();
    render(<OntologyGraph graph={mockGraph} onNodeClick={onNodeClick} />);
    lastCy().tapNode('2');
    expect(onNodeClick).toHaveBeenCalledWith(mockGraph.nodes[1]);
  });

  it('does not throw when a node is tapped without onNodeClick', () => {
    render(<OntologyGraph graph={mockGraph} />);
    expect(() => lastCy().tapNode('1')).not.toThrow();
  });

  it('lists only the kinds on screen in the legend', () => {
    const { rerender } = render(<OntologyGraph graph={mockGraph} />);
    expect(legendLabels()).toEqual(['Dataset', 'Metric', 'Join', 'Uses']);

    rerender(<OntologyGraph graph={mockGraph} showFields />);
    expect(legendLabels()).toEqual(['Dataset', 'Metric', 'Join', 'Uses']);

    rerender(<OntologyGraph graph={mockGraph} showMetrics={false} />);
    expect(legendLabels()).toEqual(['Dataset', 'Join']);
  });

  it('shows the empty state for a graph with no nodes', () => {
    render(<OntologyGraph graph={{ nodes: [], edges: [] }} />);
    expect(screen.getByText('Nothing to draw')).toBeInTheDocument();
    expect(screen.queryByLabelText('Legend')).not.toBeInTheDocument();
  });

  it('names the drawing for assistive technology', () => {
    render(<OntologyGraph graph={mockGraph} />);
    expect(screen.getByRole('img', { name: /2 datasets, 1 metric, 1 join/ })).toBeInTheDocument();
  });

  it('destroys the instance on unmount', () => {
    const { unmount } = render(<OntologyGraph graph={mockGraph} />);
    const cy = lastCy();
    unmount();
    expect(cy.destroyed).toBe(true);
  });

  describe('toolbar (Physical view)', () => {
    const joined: OntologyGraphType = {
      nodes: [
        { id: '1', label: 'Dataset', name: 'orders', properties: { label: 'Customer orders', primaryKey: '["id"]' } },
        { id: '2', label: 'Dataset', name: 'customers', properties: {} },
        { id: '3', label: 'Field', name: 'id', properties: { datasetName: 'orders' } },
        ...Array.from({ length: 7 }, (_, i) => ({ id: `m${i}`, label: 'Metric' as const, name: `metric_${i}`, properties: {} })),
      ],
      edges: [
        { id: 'j', source: '1', target: '2', type: 'RELATES_TO', properties: { name: 'orders_customers', fromColumns: '["customer_id"]', toColumns: '["id"]' } },
        ...Array.from({ length: 7 }, (_, i) => ({ id: `u${i}`, source: `m${i}`, target: '1', type: 'USES', properties: {} })),
      ],
    };

    it('calls the instance for fit, zoom and re-layout, and counts what is drawn', () => {
      render(<OntologyGraph graph={joined} />);
      const cy = lastCy();
      fireEvent.click(screen.getByRole('button', { name: 'Fit to screen' }));
      expect(cy.calls.fit).toHaveLength(2);
      fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
      expect(cy.calls.zoom.at(-1)).toMatchObject({ level: 1.25, renderedPosition: { x: 500, y: 350 } });
      fireEvent.click(screen.getByRole('button', { name: 'Zoom out' }));
      expect(cy.calls.zoom.at(-1)).toMatchObject({ level: 1 });
      const layouts = cy.calls.layout.length;
      fireEvent.click(screen.getByRole('button', { name: 'Re-arrange' }));
      expect(cy.calls.layout.length).toBeGreaterThan(layouts);
      expect(cy.calls.fit).toHaveLength(3);
      expect(screen.getByText('2 datasets \u00b7 1 join \u00b7 7 metrics')).toBeInTheDocument();
    });

    it('labels joins with their columns and toggles the labels', () => {
      render(<OntologyGraph graph={joined} />);
      const join = () => lastCy().store.find((e) => e.data.id === 'j')!;
      expect(join().data.label).toBe('customer_id = id');
      const toggle = screen.getByRole('button', { name: 'Join labels' });
      expect(toggle).toHaveAttribute('aria-pressed', 'true');
      fireEvent.click(toggle);
      expect(join().data.label).toBe('');
      expect(screen.getByRole('button', { name: 'Join labels' })).toHaveAttribute('aria-pressed', 'false');
    });

    it('shows the relationship name and its columns when a join is hovered', () => {
      render(<OntologyGraph graph={joined} />);
      act(() => lastCy().pointer('mouseover', 'j'));
      expect(screen.getByRole('tooltip')).toHaveTextContent('orders_customers');
      expect(screen.getByRole('tooltip')).toHaveTextContent('customer_id = id');
      expect(screen.getByRole('tooltip')).not.toHaveTextContent('Links two connections');
    });

    it('says on hover that a join links two connections (#648)', () => {
      const cross = { ...joined, edges: joined.edges.map((e) => ({ ...e, properties: { ...e.properties, crossSource: true } })) };
      render(<OntologyGraph graph={cross} />);
      act(() => lastCy().pointer('mouseover', 'j'));
      expect(screen.getByRole('tooltip')).toHaveTextContent('Links two connections');
    });

    it('finds a dataset by display label or technical name, centres it and opens it', () => {
      const onNodeClick = vi.fn();
      render(<OntologyGraph graph={joined} onNodeClick={onNodeClick} />);
      const input = screen.getByRole('combobox', { name: 'Find a dataset or metric' });
      fireEvent.change(input, { target: { value: 'CUSTOMER ORD' } });
      fireEvent.click(screen.getByRole('option', { name: /customer orders/i }));
      expect(onNodeClick).toHaveBeenCalledWith(joined.nodes[0]);
      const cy = lastCy();
      expect(cy.node('1')!.selected).toBe(true);
      expect(cy.calls.animate.at(-1)).toMatchObject({ zoom: 1 });

      fireEvent.change(input, { target: { value: 'customers' } });
      expect(screen.getByRole('option', { name: /customers/i })).toBeInTheDocument();
    });

    it('opens and closes one card on double tap', () => {
      render(<OntologyGraph graph={joined} />);
      const cy = lastCy();
      act(() => cy.doubleTapNode('1'));
      expect(cy.node('1')!.classes).toBe('dataset open');
      expect(String(cy.node('1')!.data.label)).toContain('PK id');
      expect(cy.node('2')!.classes).toBe('dataset');
      act(() => cy.doubleTapNode('1'));
      expect(cy.node('1')!.classes).toBe('dataset');
    });

    it('groups metrics, opens the list on tap and expands the group on double tap', () => {
      const onMetricGroupClick = vi.fn();
      render(<OntologyGraph graph={joined} onMetricGroupClick={onMetricGroupClick} />);
      const cy = lastCy();
      expect(cy.nodeIds()).toEqual(['1', '2', 'mg:1']);
      act(() => cy.tapNode('mg:1'));
      expect(onMetricGroupClick).toHaveBeenCalledWith(expect.objectContaining({ title: '7 metrics', dataset: joined.nodes[0] }));
      expect(onMetricGroupClick.mock.calls[0][0].metrics).toHaveLength(7);
      act(() => cy.doubleTapNode('mg:1'));
      expect(cy.nodeIds()).toHaveLength(9);
    });

    it('can be turned off', () => {
      render(<OntologyGraph graph={joined} toolbar={false} />);
      expect(screen.queryByRole('toolbar')).not.toBeInTheDocument();
    });
  });

  describe('highlight and focus (BO.17)', () => {
    // a chain of seven datasets: d1 - d2 - d3 - d4 - d5 - d6 - d7
    const chain: OntologyGraphType = {
      nodes: Array.from({ length: 7 }, (_, i) => ({
        id: `d${i + 1}`,
        label: 'Dataset' as const,
        name: `table_${i + 1}`,
        properties: i === 2 ? { label: 'Third table' } : {},
      })),
      edges: Array.from({ length: 6 }, (_, i) => ({
        id: `j${i + 1}`,
        source: `d${i + 1}`,
        target: `d${i + 2}`,
        type: 'RELATES_TO',
        properties: {},
      })),
    };
    const focusButton = () => screen.getByRole('button', { name: /focus/i });
    const faded = () =>
      lastCy()
        .store.filter((el) => String(el.classes ?? '').split(/\s+/).includes('faded'))
        .map((el) => String(el.data.id))
        .sort();

    it('fades the non-neighbours of a tapped dataset and restores them on a background tap', () => {
      render(<OntologyGraph graph={chain} />);
      const cy = lastCy();
      act(() => cy.tapNode('d1'));
      expect(cy.node('d1')!.selected).toBe(true);
      expect(faded()).toEqual(['d3', 'd4', 'd5', 'd6', 'd7', 'j2', 'j3', 'j4', 'j5', 'j6']);
      act(() => cy.tapBackground());
      expect(faded()).toEqual([]);
    });

    it('disables Focus until a node is selected', () => {
      render(<OntologyGraph graph={chain} />);
      expect(focusButton()).toBeDisabled();
      act(() => lastCy().tapNode('d3'));
      expect(focusButton()).toBeEnabled();
    });

    it('shows only the 1-hop or 2-hop neighbourhood, fits it, and clears back to the whole graph', () => {
      render(<OntologyGraph graph={chain} />);
      const cy = lastCy();
      act(() => cy.tapNode('d3'));
      const fits = cy.calls.fit.length;
      fireEvent.click(focusButton());
      expect(cy.nodeIds().sort()).toEqual(['d2', 'd3', 'd4']);
      expect(cy.calls.fit.length).toBeGreaterThan(fits);
      expect(screen.getByText('Focused on Third table')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /leave focus/i })).toHaveAttribute('aria-pressed', 'true');

      fireEvent.click(screen.getByRole('button', { name: '2 hops' }));
      expect(cy.nodeIds().sort()).toEqual(['d1', 'd2', 'd3', 'd4', 'd5']);

      // the chip's clear action
      const chip = screen.getByText('Focused on Third table').closest('.MuiChip-root') as HTMLElement;
      fireEvent.click(within(chip).getByTestId('CancelIcon'));
      expect(cy.nodeIds()).toHaveLength(7);
      expect(screen.queryByText(/Focused on/)).not.toBeInTheDocument();
    });

    it('moves the focus when another node is selected inside the focused view', () => {
      render(<OntologyGraph graph={chain} />);
      const cy = lastCy();
      act(() => cy.tapNode('d3'));
      fireEvent.click(focusButton());
      act(() => cy.tapNode('d4'));
      expect(cy.nodeIds().sort()).toEqual(['d3', 'd4', 'd5']);
      expect(screen.getByText('Focused on table_4')).toBeInTheDocument();
    });

    it('resets the focus when the graph changes', () => {
      const { rerender } = render(<OntologyGraph graph={chain} />);
      act(() => lastCy().tapNode('d3'));
      fireEvent.click(focusButton());
      rerender(<OntologyGraph graph={{ ...chain, nodes: [...chain.nodes] }} />);
      expect(lastCy().nodeIds()).toHaveLength(7);
      expect(screen.queryByText(/Focused on/)).not.toBeInTheDocument();
    });

    it('hides Focus on a small graph (the join graph of a short plan)', () => {
      render(<OntologyGraph graph={mockGraph} />);
      expect(screen.queryByRole('button', { name: /focus/i })).not.toBeInTheDocument();
      // highlight still works there
      act(() => lastCy().tapNode('2'));
      expect(faded()).toEqual(['4', 'e3']);
    });

    it('selects and centres a node asked for from outside, and reports taps', () => {
      const onSelectionChange = vi.fn();
      const { rerender } = render(<OntologyGraph graph={chain} selectedNodeId={null} onSelectionChange={onSelectionChange} />);
      const cy = lastCy();
      act(() => cy.tapNode('d2'));
      expect(onSelectionChange).toHaveBeenLastCalledWith('d2');
      const centred = cy.calls.animate.length;
      // the page echoes the tap back: no camera move
      rerender(<OntologyGraph graph={chain} selectedNodeId="d2" onSelectionChange={onSelectionChange} />);
      expect(cy.calls.animate.length).toBe(centred);
      // "Related datasets" asks for d5
      rerender(<OntologyGraph graph={chain} selectedNodeId="d5" onSelectionChange={onSelectionChange} />);
      expect(cy.node('d5')!.selected).toBe(true);
      expect(cy.calls.animate.length).toBe(centred + 1);
      expect(faded()).toEqual(['d1', 'd2', 'd3', 'd7', 'j1', 'j2', 'j3', 'j6']);
    });
  });
});
