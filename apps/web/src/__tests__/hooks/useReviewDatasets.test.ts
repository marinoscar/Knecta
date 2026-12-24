import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor, act } from '@testing-library/react';

const api = vi.hoisted(() => ({ getOntologyGraphOverview: vi.fn() }));
vi.mock('../../services/api', () => api);

import { useReviewDatasets } from '../../hooks/useAnswerReviewNames';
import { overviewOf } from '../fixtures/physicalGraph';

const stored = ['orders', 'dropped'];

beforeEach(() => {
  api.getOntologyGraphOverview.mockReset();
  api.getOntologyGraphOverview.mockResolvedValue(overviewOf({ datasets: ['orders', 'customers'] }));
});

describe('useReviewDatasets (#698)', () => {
  it('offers the datasets of the overview, sorted, and marks the stored names that are gone', async () => {
    const { result } = renderHook(() => useReviewDatasets('o1', stored));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.options.map((o) => o.name)).toEqual(['customers', 'orders']);
    expect([...result.current.stale]).toEqual(['dropped']);
  });

  it('marks nothing as gone when the list was cut', async () => {
    const cut = overviewOf({ datasets: ['orders'] });
    cut.totals.datasets = 6000;
    api.getOntologyGraphOverview.mockResolvedValue(cut);
    const { result } = renderHook(() => useReviewDatasets('o1', stored));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.stale.size).toBe(0);
  });

  it('says that the datasets could not be loaded and asks again when opened', async () => {
    api.getOntologyGraphOverview.mockRejectedValueOnce(new Error('away'));
    const { result } = renderHook(() => useReviewDatasets('o1', stored));
    await waitFor(() => expect(result.current.error).toBe("Couldn't load the datasets."));
    act(() => result.current.open());
    await waitFor(() => expect(result.current.options).toHaveLength(2));
    expect(result.current.error).toBeNull();
  });
});
