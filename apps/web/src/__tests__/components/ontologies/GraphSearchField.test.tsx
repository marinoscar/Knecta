import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, screen } from '@testing-library/react';

const api = vi.hoisted(() => ({ searchOntologyGraph: vi.fn() }));
vi.mock('../../../services/api', () => api);

import { render } from '../../utils/test-utils';
import { GraphSearchField, GRAPH_SEARCH_DEBOUNCE_MS } from '../../../components/ontologies/GraphSearchField';
import type { OntologyGraphSearchItem, OntologyGraphSearchResponse } from '../../../types';

const item = (o: Partial<OntologyGraphSearchItem> & { name: string }): OntologyGraphSearchItem => ({ type: 'dataset', label: null, dataset: null, ...o });
const found = (items: OntologyGraphSearchItem[], truncated = false): OntologyGraphSearchResponse => ({ items, truncated });

const input = () => screen.getByRole('combobox', { name: 'Find a dataset, field or metric' });
const type = (value: string) => {
  fireEvent.focus(input());
  fireEvent.change(input(), { target: { value } });
};
const pause = (ms = GRAPH_SEARCH_DEBOUNCE_MS) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const options = () => screen.queryAllByRole('option').map((o) => o.textContent);

beforeEach(() => {
  vi.useFakeTimers();
  api.searchOntologyGraph.mockReset();
  api.searchOntologyGraph.mockResolvedValue(found([item({ name: 'orders', dataset: 'orders' })]));
});
afterEach(() => vi.useRealTimers());

describe('GraphSearchField', () => {
  it('asks once, after a pause in typing', async () => {
    render(<GraphSearchField ontologyId="o1" onPick={() => {}} />);
    type('or');
    await pause(GRAPH_SEARCH_DEBOUNCE_MS - 50);
    type('ord');
    await pause(GRAPH_SEARCH_DEBOUNCE_MS - 50);
    expect(api.searchOntologyGraph).not.toHaveBeenCalled();
    await pause(50);
    expect(api.searchOntologyGraph).toHaveBeenCalledTimes(1);
    expect(api.searchOntologyGraph).toHaveBeenCalledWith('o1', 'ord', 30);
    expect(options()).toEqual(['orders']);
  });

  it('does not ask for one character', async () => {
    render(<GraphSearchField ontologyId="o1" onPick={() => {}} />);
    type(' o ');
    await pause(1000);
    expect(api.searchOntologyGraph).not.toHaveBeenCalled();
    expect(screen.getByText('Type at least 2 characters')).toBeInTheDocument();
  });

  it('ignores the late answer to an earlier text', async () => {
    let answerFirst!: (value: OntologyGraphSearchResponse) => void;
    api.searchOntologyGraph
      .mockImplementationOnce(() => new Promise<OntologyGraphSearchResponse>((r) => (answerFirst = r)))
      .mockResolvedValue(found([item({ name: 'customers' })]));
    render(<GraphSearchField ontologyId="o1" onPick={() => {}} />);
    type('ord');
    await pause();
    type('cust');
    await pause();
    expect(options()).toEqual(['customers']);
    await act(async () => answerFirst(found([item({ name: 'orders' })])));
    expect(options()).toEqual(['customers']);
  });

  it('groups by kind, names the dataset of a field, and says when the list was cut', async () => {
    api.searchOntologyGraph.mockResolvedValue(
      found([item({ type: 'metric', name: 'order_total' }), item({ type: 'field', name: 'order_id', dataset: 'orders' }), item({ name: 'orders', label: 'Orders' })], true),
    );
    render(<GraphSearchField ontologyId="o1" onPick={() => {}} />);
    type('order');
    await pause();
    expect(options()).toEqual(['Ordersorders', 'order_idorders.order_id', 'order_total']);
    for (const group of ['Datasets', 'Fields', 'Metrics']) expect(screen.getByText(group)).toBeInTheDocument();
    expect(screen.getByText('Only the first matches are listed. Type more to narrow them.')).toBeInTheDocument();
  });

  it('hands the picked result over and is empty for the next search', async () => {
    const onPick = vi.fn();
    render(<GraphSearchField ontologyId="o1" onPick={onPick} />);
    type('ord');
    await pause();
    fireEvent.click(screen.getByRole('option', { name: 'orders' }));
    expect(onPick).toHaveBeenCalledWith(expect.objectContaining({ name: 'orders' }));
    expect(input()).toHaveValue('');
  });

  it('says that the search failed, and that nothing was found', async () => {
    api.searchOntologyGraph.mockRejectedValueOnce(new Error('boom')).mockResolvedValue(found([]));
    render(<GraphSearchField ontologyId="o1" onPick={() => {}} />);
    type('ord');
    await pause();
    expect(screen.getByText('The search failed. Try again.')).toBeInTheDocument();
    type('zzz');
    await pause();
    expect(screen.getByText('Nothing found')).toBeInTheDocument();
  });
});
