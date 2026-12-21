import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, within } from '@testing-library/react';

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
    expect(lastCy().nodeIds()).toEqual(['1', '2', '3', '4']);
    // a node was added: fit again
    expect(lastCy().calls.fit).toHaveLength(2);

    rerender(<OntologyGraph graph={mockGraph} showFields showMetrics={false} />);
    expect(lastCy().nodeIds()).toEqual(['1', '2', '3']);
    // only removals: keep the user's zoom
    expect(lastCy().calls.fit).toHaveLength(2);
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
    expect(legendLabels()).toEqual(['Dataset', 'Metric', 'Field', 'Join', 'Uses', 'Has field']);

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
});
