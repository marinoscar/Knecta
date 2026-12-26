import { describe, it, expect, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../mocks/server';
import { heldAnswer, stateChangesDuring } from '../helpers/lateAnswer';
import { useModelSources } from '../../hooks/useModelSources';

vi.mock('../../hooks/usePermissions', () => ({ usePermissions: () => ({ hasPermission: () => true }) }));

const answer = () =>
  HttpResponse.json({ data: { id: 'sm-1', sources: [{ key: 'lake', connectionId: 'c-1', connectionName: 'Billing lake', dbType: 's3', databaseName: null }] } });

describe('useModelSources', () => {
  it('names a connection once the model is read, with one request', async () => {
    const asked = vi.fn();
    server.use(
      http.get('*/api/semantic-models/sm-1', () => {
        asked();
        return answer();
      }),
    );
    const { result } = renderHook(() => useModelSources('sm-1', true));
    await waitFor(() => expect(result.current.nameOf('lake')).toBe('Billing lake'));
    await result.current.load();
    expect(asked).toHaveBeenCalledTimes(1);
  });

  it('changes no state when the model is read after the unmount', async () => {
    const request = heldAnswer();
    const asked = vi.fn();
    server.use(
      http.get('*/api/semantic-models/sm-1', () => {
        asked();
        return request.held;
      }),
    );
    const { unmount } = renderHook(() => useModelSources('sm-1', true));
    await waitFor(() => expect(asked).toHaveBeenCalled());
    unmount();
    expect(await stateChangesDuring(() => request.answer(answer()))).toBe(0);
  });
});
