import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';

const api = vi.hoisted(() => ({ getOntologyGraph: vi.fn(), getOntologyGraphOverview: vi.fn(), getOntologyGraphDataset: vi.fn() }));
vi.mock('../../services/api', () => api);

import { usePhysicalGraph, type PhysicalGraphOptions } from '../../hooks/usePhysicalGraph';
import { datasetOf, fullGraphOf, largeShape, overviewOf, type Shape } from '../fixtures/physicalGraph';

const small: Shape = { datasets: ['orders', 'customers'], joins: [['orders', 'customers']] };
const large = largeShape();
const options = (o: Partial<PhysicalGraphOptions> = {}): PhysicalGraphOptions => ({ ontologyId: 'o1', needsOverview: false, physical: false, ...o });
const render = (first: PhysicalGraphOptions) => renderHook((props: PhysicalGraphOptions) => usePhysicalGraph(props), { initialProps: first });
const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
};

beforeEach(() => {
  Object.values(api).forEach((fn) => fn.mockReset());
  api.getOntologyGraphOverview.mockResolvedValue(overviewOf(small));
  api.getOntologyGraph.mockResolvedValue(fullGraphOf(small));
  api.getOntologyGraphDataset.mockImplementation((_id: string, name: string) => Promise.resolve(datasetOf(large, name)));
});

describe('usePhysicalGraph', () => {
  it('asks for nothing while no view needs it', () => {
    render(options());
    expect(api.getOntologyGraphOverview).not.toHaveBeenCalled();
    expect(api.getOntologyGraph).not.toHaveBeenCalled();
  });

  it('asks a business view only for the overview, and the whole graph when Physical opens, once each', async () => {
    const hook = render(options({ needsOverview: true }));
    await waitFor(() => expect(hook.result.current.overview).not.toBeNull());
    expect(api.getOntologyGraph).not.toHaveBeenCalled();

    hook.rerender(options({ physical: true }));
    await waitFor(() => expect(hook.result.current.graph).not.toBeNull());
    hook.rerender(options({ needsOverview: true }));
    hook.rerender(options({ physical: true }));
    expect(api.getOntologyGraph).toHaveBeenCalledTimes(1);
    expect(api.getOntologyGraphOverview).toHaveBeenCalledTimes(1);
  });

  it('never asks for the whole graph of a large ontology, and centres on the hub', async () => {
    api.getOntologyGraphOverview.mockResolvedValue(overviewOf(large));
    const { result } = render(options({ physical: true }));
    await waitFor(() => expect(result.current.large).toBe(true));
    expect(result.current.centreId).toBe('d:orders');
    expect(result.current.graph).toBeNull();
    expect(api.getOntologyGraph).not.toHaveBeenCalled();
  });

  it('says why the overview failed and loads it again on retry', async () => {
    api.getOntologyGraphOverview.mockRejectedValueOnce(new Error('Neo4j is away'));
    const { result } = render(options({ physical: true }));
    await waitFor(() => expect(result.current.error).toBe('Neo4j is away'));
    act(() => result.current.retry());
    await waitFor(() => expect(result.current.graph).not.toBeNull());
    expect(result.current.error).toBeNull();
    expect(api.getOntologyGraphOverview).toHaveBeenCalledTimes(2);
  });

  it('retries the whole graph without asking for the overview again', async () => {
    api.getOntologyGraph.mockRejectedValueOnce(new Error(''));
    const { result } = render(options({ physical: true }));
    await waitFor(() => expect(result.current.error).toBe('Failed to load the dataset graph'));
    act(() => result.current.retry());
    await waitFor(() => expect(result.current.graph).not.toBeNull());
    expect(api.getOntologyGraphOverview).toHaveBeenCalledTimes(1);
  });

  it('loads a dataset once, and again after a failure', async () => {
    api.getOntologyGraphDataset.mockRejectedValueOnce(new Error('timeout'));
    const { result } = render(options({ physical: true }));
    act(() => result.current.loadDataset('orders'));
    await waitFor(() => expect(result.current.details.orders.error).toBe('timeout'));
    act(() => result.current.loadDataset('orders'));
    await waitFor(() => expect(result.current.details.orders.data).not.toBeNull());
    act(() => result.current.loadDataset('orders'));
    expect(api.getOntologyGraphDataset).toHaveBeenCalledTimes(2);
  });

  it('loads everything again after a rebuild and forgets what was chosen', async () => {
    const hook = render(options({ physical: true, reloadKey: '1' }));
    await waitFor(() => expect(hook.result.current.graph).not.toBeNull());
    act(() => hook.result.current.setSelectedId('neo-d-orders'));
    hook.rerender(options({ physical: true, reloadKey: '2' }));
    expect(hook.result.current.graph).toBeNull();
    expect(hook.result.current.selectedId).toBeNull();
    await waitFor(() => expect(hook.result.current.graph).not.toBeNull());
    expect(api.getOntologyGraphOverview).toHaveBeenCalledTimes(2);
    expect(api.getOntologyGraph).toHaveBeenCalledTimes(2);
  });

  it('drops the late answer of another ontology', async () => {
    const first = deferred<ReturnType<typeof overviewOf>>();
    api.getOntologyGraphOverview.mockImplementation((id: string) => (id === 'o1' ? first.promise : Promise.resolve(overviewOf(small, 'o2'))));
    const hook = render(options({ needsOverview: true }));
    hook.rerender(options({ ontologyId: 'o2', needsOverview: true }));
    await waitFor(() => expect(hook.result.current.overview?.ontologyId).toBe('o2'));
    await act(async () => first.resolve(overviewOf(large, 'o1')));
    expect(hook.result.current.overview?.ontologyId).toBe('o2');
    expect(hook.result.current.large).toBe(false);
  });
});
