import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';

vi.mock('../../services/api', () => ({ getLlmModels: vi.fn(), getLlmProviders: vi.fn() }));

import { useLlmModels } from '../../hooks/useLlmModels';
import { getLlmModels, getLlmProviders } from '../../services/api';
import type { LLMProviderInfo } from '../../types';
import { MODELS } from '../helpers/models';

const provider = (enabled: boolean): LLMProviderInfo => ({ name: 'openai', enabled, model: 'gpt', isDefault: true });
const providers = (...list: LLMProviderInfo[]) => vi.mocked(getLlmProviders).mockResolvedValue({ providers: list });

async function loaded() {
  const { result } = renderHook(() => useLlmModels());
  await waitFor(() => expect(result.current.isLoading).toBe(false));
  return result;
}

describe('useLlmModels', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(getLlmModels).mockResolvedValue({ models: [] });
  });

  it('gives the models, and reads no provider for that', async () => {
    vi.mocked(getLlmModels).mockResolvedValue({ models: MODELS });
    const result = await loaded();
    expect(result.current).toMatchObject({ models: MODELS, error: null, noProvider: false });
    expect(getLlmProviders).not.toHaveBeenCalled();
  });

  it('with an empty list, a provider that is on still answers (set up by environment variables, or before its upgrade)', async () => {
    providers(provider(true));
    expect((await loaded()).current).toMatchObject({ models: [], noProvider: false });
  });

  it.each([
    ['none', []],
    ['only ones that are off', [provider(false)]],
  ])('with an empty list and %s there is no provider', async (_case, list) => {
    providers(...list);
    expect((await loaded()).current.noProvider).toBe(true);
  });

  it('is not said while the providers are read, nor when they cannot be read', async () => {
    let fail!: (e: Error) => void;
    vi.mocked(getLlmProviders).mockReturnValue(new Promise((_, reject) => (fail = reject)));
    const { result } = renderHook(() => useLlmModels());
    await waitFor(() => expect(getLlmProviders).toHaveBeenCalled());
    expect(result.current).toMatchObject({ isLoading: true, noProvider: false });
    await act(async () => fail(new Error('403')));
    expect(result.current).toMatchObject({ isLoading: false, error: null, noProvider: false });
  });

  it('is not said when the models cannot be read, and goes away with the first model', async () => {
    providers();
    const result = await loaded();
    expect(result.current.noProvider).toBe(true);
    vi.mocked(getLlmModels).mockResolvedValue({ models: MODELS });
    await act(() => result.current.refresh());
    expect(result.current.noProvider).toBe(false);

    vi.mocked(getLlmModels).mockRejectedValue(new Error('Network error'));
    expect((await loaded()).current).toMatchObject({ error: 'Network error', noProvider: false });
  });
});
