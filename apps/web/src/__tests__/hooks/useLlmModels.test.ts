import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';

vi.mock('../../services/api', () => ({ getLlmModels: vi.fn() }));

import { useLlmModels } from '../../hooks/useLlmModels';
import { getLlmModels } from '../../services/api';
import { MODELS } from '../helpers/models';

async function loaded() {
  const { result } = renderHook(() => useLlmModels());
  await waitFor(() => expect(result.current.isLoading).toBe(false));
  return result;
}

describe('useLlmModels', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('gives the models', async () => {
    vi.mocked(getLlmModels).mockResolvedValue({ models: MODELS, available: true });
    expect((await loaded()).current).toMatchObject({ models: MODELS, error: null, noProvider: false });
  });

  it.each([
    ['something answers without one (the environment, or a provider before its upgrade)', true, false],
    ['nothing answers', false, true],
    ['a server of the version before does not say', undefined, false],
  ])('with an empty list, %s', async (_case, available, noProvider) => {
    vi.mocked(getLlmModels).mockResolvedValue({ models: [], available: available as boolean });
    expect((await loaded()).current).toMatchObject({ models: [], error: null, noProvider });
  });

  it('gives whether a question with no model from the list can search the web', async () => {
    vi.mocked(getLlmModels).mockResolvedValue({ models: MODELS, available: true, defaultWebSearch: false });
    expect((await loaded()).current.defaultWebSearch).toBe(false);
  });

  it('is not said while the list is read, nor when it cannot be read', async () => {
    let fail!: (e: Error) => void;
    vi.mocked(getLlmModels).mockReturnValue(new Promise((_, reject) => (fail = reject)));
    const { result } = renderHook(() => useLlmModels());
    expect(result.current).toMatchObject({ isLoading: true, noProvider: false });
    await act(async () => fail(new Error('Network error')));
    expect(result.current).toMatchObject({ isLoading: false, error: 'Network error', noProvider: false });
  });

  it('goes away when something answers', async () => {
    vi.mocked(getLlmModels).mockResolvedValue({ models: [], available: false });
    const result = await loaded();
    expect(result.current.noProvider).toBe(true);
    vi.mocked(getLlmModels).mockResolvedValue({ models: MODELS, available: true });
    await act(() => result.current.refresh());
    expect(result.current.noProvider).toBe(false);
  });
});
