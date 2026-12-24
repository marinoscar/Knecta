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

  it('lists related datasets with their join columns, each selecting that dataset (BO.17)', () => {
    const joined: OntologyGraph = {
      nodes: [
        ...graph.nodes,
        { id: 'd2', label: 'Dataset', name: 'customers', properties: { label: 'Customers' } },
        { id: 'd3', label: 'Dataset', name: 'order_items', properties: {} },
      ],
      edges: [
        ...graph.edges,
        { id: 'j1', source: 'd1', target: 'd2', type: 'RELATES_TO', properties: { fromColumns: '["customer_id"]', toColumns: '["id"]' } },
        { id: 'j2', source: 'd3', target: 'd1', type: 'RELATES_TO', properties: { fromColumns: 'order_id', toColumns: 'order_id' } },
      ],
    };
    const onSelectNode = vi.fn();
    render(<NodeInspector node={joined.nodes[0]} graph={joined} open onClose={() => {}} onSelectNode={onSelectNode} />);
    const list = screen.getByRole('list', { name: 'Related datasets' });
    expect(list).toHaveTextContent('Customers');
    expect(list).toHaveTextContent('customer_id = id');
    expect(list).toHaveTextContent('order_items');
    fireEvent.click(screen.getByRole('button', { name: /Customers/ }));
    expect(onSelectNode).toHaveBeenCalledWith(joined.nodes[4]);
  });
});

describe('NodeInspector over several connections (#648)', () => {
  const withSources = (orders: string | undefined, customers: string | undefined, crossSource?: boolean): OntologyGraph => ({
    nodes: [
      { id: 'd1', label: 'Dataset', name: 'orders', properties: orders ? { sourceKey: orders } : {} },
      { id: 'd2', label: 'Dataset', name: 'customers', properties: customers ? { sourceKey: customers } : {} },
    ],
    edges: [{ id: 'j1', source: 'd1', target: 'd2', type: 'RELATES_TO', properties: { fromColumns: '["customer_id"]', toColumns: '["id"]', ...(crossSource === undefined ? {} : { crossSource }) } }],
  });
  const show = (g: OntologyGraph) => render(<NodeInspector node={g.nodes[0]} graph={g} open onClose={() => {}} connectionName={(k) => (k === 'crm' ? 'Sales warehouse' : k)} />);

  it('names the connection of a dataset and marks a relationship between two', () => {
    show(withSources('crm', 'lake', true));
    expect(screen.getByText('Connection')).toBeInTheDocument();
    expect(screen.getByText('Sales warehouse')).toBeInTheDocument();
    expect(screen.getByRole('list', { name: 'Related datasets' })).toHaveTextContent('Links two connections');
  });

  it.each([
    ['one connection', withSources('crm', 'crm', false)],
    ['a graph built before', withSources(undefined, undefined)],
  ])('says nothing for %s', (_name, g) => {
    show(g);
    expect(screen.queryByText('Connection')).not.toBeInTheDocument();
    expect(screen.queryByText(/two connections/)).not.toBeInTheDocument();
  });
});
