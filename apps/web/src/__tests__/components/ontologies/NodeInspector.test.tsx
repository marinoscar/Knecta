import { describe, it, expect, vi } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';

vi.mock('@uiw/react-codemirror', () => ({ default: ({ value }: { value: string }) => <pre>{value}</pre> }));
vi.mock('@codemirror/lang-yaml', () => ({ yaml: () => [] }));

import { render } from '../../utils/test-utils';
import { NodeInspector } from '../../../components/ontologies/NodeInspector';
import type { OntologyGraph } from '../../../types';

const graph: OntologyGraph = {
  nodes: [
    { id: 'd1', label: 'Dataset', name: 'orders', properties: { primaryKey: '["order_id"]' } },
    { id: 'f1', label: 'Field', name: 'amount', properties: { name: 'amount', expression: 'amount', description: 'Net amount' } },
    { id: 'f2', label: 'Field', name: 'order_id', properties: { name: 'order_id' } },
    { id: 'm1', label: 'Metric', name: 'revenue', properties: { description: 'Total revenue' } },
  ],
  edges: [
    { id: 'h1', source: 'd1', target: 'f1', type: 'HAS_FIELD', properties: {} },
    { id: 'h2', source: 'd1', target: 'f2', type: 'HAS_FIELD', properties: {} },
  ],
};

describe('NodeInspector', () => {
  it('lists a dataset\'s fields, keys first, and opens a field with a way back', () => {
    render(<NodeInspector node={graph.nodes[0]} graph={graph} open onClose={() => {}} />);
    const rows = screen.getAllByRole('button').filter((b) => /order_id|amount/.test(b.textContent ?? ''));
    expect(rows.map((r) => r.textContent)).toEqual(['order_idKey', 'amount']);
    fireEvent.click(rows[1]);
    expect(screen.getByText('Net amount')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.getByRole('list', { name: 'Fields' })).toBeInTheDocument();
  });

  it('lists the metrics of a group, each opening the metric', () => {
    render(
      <NodeInspector node={null} group={{ title: '7 metrics', dataset: graph.nodes[0], metrics: [graph.nodes[3]] }} graph={graph} open onClose={() => {}} />,
    );
    expect(screen.getByText('7 metrics')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /revenue/ }));
    expect(screen.getByText('Total revenue')).toBeInTheDocument();
  });
});
