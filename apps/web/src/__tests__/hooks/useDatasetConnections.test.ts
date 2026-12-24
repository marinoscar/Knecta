import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';

const api = vi.hoisted(() => ({ getOntologyGraphOverview: vi.fn(), getSemanticModel: vi.fn() }));
vi.mock('../../services/api', () => api);
vi.mock('../../hooks/usePermissions', () => ({ usePermissions: () => ({ hasPermission: () => true }) }));

import { useDatasetConnections } from '../../hooks/useDatasetConnections';
import type { Ontology } from '../../types';
import { overviewOf, type Shape } from '../fixtures/physicalGraph';

const ontology = (over: Partial<Ontology> = {}) => ({ id: 'o1', semanticModelId: 'sm-1', updatedAt: '2026-12-01T00:00:00Z', ...over }) as Ontology;
const two: Shape = { datasets: ['orders', 'invoices'], sources: { orders: 'crm', invoices: 'lake' } };
const start = () => renderHook(({ value }) => useDatasetConnections(value), { initialProps: { value: ontology() } });

describe('useDatasetConnections (#648, #698)', () => {
  beforeEach(() => {
    api.getOntologyGraphOverview.mockReset().mockResolvedValue(overviewOf(two));
    api.getSemanticModel.mockReset().mockResolvedValue({ sources: [{ key: 'lake', connectionId: 'c', connectionName: 'Billing lake', dbType: 's3', databaseName: null }] });
  });

  it('uses the overview the panel loaded, and reads names only when one is needed', async () => {
    const { result } = start();
    act(() => result.current.keep(overviewOf(two)));
    expect(api.getSemanticModel).not.toHaveBeenCalled();
    act(() => result.current.load());
    await waitFor(() => expect(result.current.connectionOf('invoices')).toBe('Billing lake'));
    expect(result.current.connectionOf('unknown')).toBeNull();
    expect(api.getOntologyGraphOverview).not.toHaveBeenCalled();
  });

  it('asks for the overview once per build', async () => {
    const { result, rerender } = start();
    act(() => {
      result.current.load();
      result.current.load();
    });
    await waitFor(() => expect(result.current.connectionOf('invoices')).toBe('Billing lake'));
    expect(api.getOntologyGraphOverview).toHaveBeenCalledTimes(1);

    api.getOntologyGraphOverview.mockResolvedValue(overviewOf({ ...two, sources: { orders: 'lake', invoices: 'crm' } }));
    rerender({ value: ontology({ updatedAt: '2026-12-02T00:00:00Z' }) });
    act(() => result.current.load());
    await waitFor(() => expect(result.current.connectionOf('orders')).toBe('Billing lake'));
    expect(api.getOntologyGraphOverview).toHaveBeenCalledTimes(2);
  });

  it('asks again after a failure, on the next need', async () => {
    api.getOntologyGraphOverview.mockRejectedValueOnce(new Error('away'));
    const { result } = start();
    await act(async () => result.current.load());
    expect(result.current.connectionOf('invoices')).toBeNull();
    act(() => result.current.load());
    await waitFor(() => expect(result.current.connectionOf('invoices')).toBe('Billing lake'));
  });
});
