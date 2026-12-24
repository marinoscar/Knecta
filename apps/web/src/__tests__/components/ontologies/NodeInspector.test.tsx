import { describe, it, expect, vi } from 'vitest';
import { fireEvent, screen, within } from '@testing-library/react';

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

describe('NodeInspector with details loaded on demand (#698)', () => {
  const bare = { id: 'd1', label: 'Dataset' as const, name: 'orders', properties: {} };
  const detail = (o: Partial<{ loading: boolean; error: string | null; onRetry: () => void; truncated: boolean }> = {}) => ({
    loading: false,
    error: null,
    onRetry: () => {},
    truncated: false,
    ...o,
  });
  const inspector = (props: Partial<React.ComponentProps<typeof NodeInspector>>) => (
    <NodeInspector node={bare} graph={{ nodes: [bare], edges: [] }} open onClose={() => {}} {...props} />
  );

  it('says that the details are loading, then shows them', () => {
    const { rerender } = render(inspector({ detail: detail({ loading: true }) }));
    expect(screen.getByRole('status')).toHaveTextContent('Loading the details');
    rerender(inspector({ graph, detail: detail() }));
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(screen.getByRole('list', { name: 'Fields' })).toHaveTextContent('amount');
  });

  it('shows a failure with a retry', () => {
    const onRetry = vi.fn();
    render(inspector({ detail: detail({ error: 'Dataset not available', onRetry }) }));
    expect(screen.getByText('Dataset not available')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /retry|try again/i }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('says that a very large dataset was loaded in part', () => {
    render(inspector({ graph, detail: detail({ truncated: true }) }));
    expect(screen.getByText(/only a part of its fields/)).toBeInTheDocument();
  });

  it('opens the named field once the fields arrive, over the dataset', () => {
    const { rerender } = render(inspector({ fieldName: 'amount' }));
    expect(screen.queryByText('Net amount')).not.toBeInTheDocument();
    rerender(inspector({ fieldName: 'amount', graph }));
    expect(screen.getByText('Net amount')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    // Not opened again by a later load.
    rerender(inspector({ fieldName: 'amount', graph: { ...graph } }));
    expect(screen.getByRole('list', { name: 'Fields' })).toBeInTheDocument();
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

describe('NodeInspector for a dataset built from a query (#674)', () => {
  const dataset = (properties: Record<string, unknown>) => ({ id: 'd9', label: 'Dataset' as const, name: 'active_orders', properties: { name: 'active_orders', ...properties } });
  const show = (properties: Record<string, unknown>) => render(<NodeInspector node={dataset(properties)} open onClose={() => {}} />);
  const readTables = () => within(screen.getByRole('list', { name: 'Tables the query reads' })).getAllByRole('listitem').map((li) => li.textContent);

  it('shows the Query chip and the tables it reads in place of a table', () => {
    show({ source: '', sourceKind: 'query', sourceTables: ['public.orders', 'public.order_status'] });
    const source = within(screen.getByTestId('dataset-source'));
    expect(source.getByText('Query')).toBeInTheDocument();
    expect(readTables()).toEqual(['public.orders', 'public.order_status']);
    expect(source.getByText(/Built from a query, not a table/)).toBeInTheDocument();
    expect(screen.queryByText('undefined')).not.toBeInTheDocument();
  });

  it('reads the tables stored as the text of a list', () => {
    show({ source: '', sourceKind: 'query', sourceTables: '["public.orders","public.orders","public.refunds"]' });
    expect(readTables()).toEqual(['public.orders', 'public.refunds']);
  });

  it('says so when the tables are not recorded, with no empty list', () => {
    show({ source: '', sourceKind: 'query' });
    expect(screen.getByText('Query')).toBeInTheDocument();
    expect(screen.getByText(/The tables it reads are not recorded/)).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Tables the query reads' })).not.toBeInTheDocument();
  });

  it('still names the table of a table dataset', () => {
    show({ source: 'public.orders' });
    const source = within(screen.getByTestId('dataset-source'));
    expect(source.getByText('public.orders')).toBeInTheDocument();
    expect(source.queryByText('Query')).not.toBeInTheDocument();
  });

  it('shows no source row when the node names none', () => {
    show({ source: '' });
    expect(screen.queryByTestId('dataset-source')).not.toBeInTheDocument();
    expect(screen.queryByText('Source')).not.toBeInTheDocument();
  });
});
