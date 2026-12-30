import { useState, useEffect, useCallback } from 'react';
import {
  getAdminLlmProviders,
  createLlmModel,
  updateLlmModel,
  deleteLlmModel,
  testLlmModel,
  setDefaultLlmModel,
  createLlmProvider,
  updateLlmProvider,
  deleteLlmProvider,
  testLlmProvider,
} from '../services/api';
import type {
  AdminLlmProvider,
  AdminLlmModel,
  CreateLlmModelRequest,
  UpdateLlmModelRequest,
  LlmModelSharedWith,
  LlmModelTestResult,
  LLMProviderDetail,
  CreateLlmProviderRequest,
  UpdateLlmProviderRequest,
  LlmProviderTestResult,
} from '../types';

interface UseLlmProvidersCrudReturn {
  providers: AdminLlmProvider[];
  isLoading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
  addProvider: (data: CreateLlmProviderRequest) => Promise<LLMProviderDetail>;
  editProvider: (id: string, data: UpdateLlmProviderRequest) => Promise<LLMProviderDetail>;
  removeProvider: (id: string) => Promise<void>;
  testProviderConnection: (id: string) => Promise<LlmProviderTestResult>;
  addModel: (providerId: string, data: CreateLlmModelRequest) => Promise<AdminLlmModel>;
  editModel: (providerId: string, modelId: string, data: UpdateLlmModelRequest) => Promise<AdminLlmModel>;
  removeModel: (providerId: string, modelId: string) => Promise<void>;
  /** Tests a saved model; the result is stored. */
  testModel: (providerId: string, modelId: string) => Promise<LlmModelTestResult>;
  makeDefault: (modelId: string) => Promise<AdminLlmModel>;
  /** Shows whom a model is shared with after the Share dialog saved it; asks the server nothing. */
  showSharedWith: (modelId: string, sharedWith: LlmModelSharedWith) => void;
}

/** Every provider with its models, and the changes an administrator makes to them. */
export function useLlmProvidersCrud(): UseLlmProvidersCrudReturn {
  const [providers, setProviders] = useState<AdminLlmProvider[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      setIsLoading(true);
      setError(null);
      const { providers: data } = await getAdminLlmProviders();
      setProviders(data);
    } catch (err: any) {
      setError(err.message || 'Failed to load providers');
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const addProvider = useCallback(
    async (data: CreateLlmProviderRequest) => {
      const result = await createLlmProvider(data);
      await refresh();
      return result;
    },
    [refresh],
  );

  const editProvider = useCallback(
    async (id: string, data: UpdateLlmProviderRequest) => {
      const result = await updateLlmProvider(id, data);
      await refresh();
      return result;
    },
    [refresh],
  );

  const removeProvider = useCallback(
    async (id: string) => {
      await deleteLlmProvider(id);
      await refresh();
    },
    [refresh],
  );

  const testProviderConnection = useCallback(
    async (id: string) => {
      const result = await testLlmProvider(id);
      await refresh(); // Refresh to show updated test status
      return result;
    },
    [refresh],
  );

  /** Runs a change of a model, then reads the list again: a change can move the default or a test result of another row. */
  const thenRefresh = useCallback(
    async <T,>(change: Promise<T>): Promise<T> => {
      const result = await change;
      await refresh();
      return result;
    },
    [refresh],
  );

  return {
    providers,
    isLoading,
    error,
    refresh,
    addProvider,
    editProvider,
    removeProvider,
    testProviderConnection,
    addModel: (providerId, data) => thenRefresh(createLlmModel(providerId, data)),
    editModel: (providerId, modelId, data) => thenRefresh(updateLlmModel(providerId, modelId, data)),
    removeModel: (providerId, modelId) => thenRefresh(deleteLlmModel(providerId, modelId)),
    testModel: (providerId, modelId) => thenRefresh(testLlmModel(providerId, modelId)),
    makeDefault: (modelId) => thenRefresh(setDefaultLlmModel(modelId)),
    showSharedWith: (modelId, sharedWith) =>
      setProviders((all) => all.map((p) => ({ ...p, models: p.models.map((m) => (m.id === modelId ? { ...m, sharedWith } : m)) }))),
  };
}
