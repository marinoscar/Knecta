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
});
