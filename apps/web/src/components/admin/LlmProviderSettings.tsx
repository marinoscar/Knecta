import { useState } from 'react';
import { Stack } from '@mui/material';
import MemoryOutlinedIcon from '@mui/icons-material/MemoryOutlined';

import { useLlmProvidersCrud } from '../../hooks/useLlmProvidersCrud';
import type { AdminLlmModel, AdminLlmProvider, CreateLlmProviderRequest, UpdateLlmProviderRequest } from '../../types';
import { CardSkeleton, EmptyState, ErrorBanner, useConfirm } from '../../ui';
import { useSaveFeedback } from '../settings/useSaveFeedback';
import { LlmModelDialog } from './LlmModelDialog';
import { LlmProviderCard, type LlmProviderCardActions } from './LlmProviderCard';
import { LlmProviderDialog } from './LlmProviderDialog';
import { llmErrorText, type LlmErrorSubject } from './llmErrors';

export interface LlmProviderSettingsProps {
  /** "Add provider" of the page header was pressed. */
  adding?: boolean;
  onAddingChange?: (adding: boolean) => void;
}

/** Waits for a change; a refusal becomes the sentence a person reads. */
async function explained<T>(change: Promise<T>, subject: LlmErrorSubject): Promise<T> {
  try {
    return await change;
  } catch (err) {
    throw new Error(llmErrorText(err, subject));
  }
}

/** The providers, one card each, with their models (#1391). */
export function LlmProviderSettings({ adding = false, onAddingChange }: LlmProviderSettingsProps) {
  const crud = useLlmProvidersCrud();
  const { providers, isLoading, error, refresh } = crud;
  const confirm = useConfirm();
  const [editing, setEditing] = useState<AdminLlmProvider | null>(null);
  const [modelDialog, setModelDialog] = useState<{ provider: AdminLlmProvider; model: AdminLlmModel | null } | null>(null);
  const [testingModelId, setTestingModelId] = useState<string | null>(null);
  const { succeed, feedback } = useSaveFeedback();

  const currentDefault = providers.flatMap((p) => p.models).find((m) => m.isDefault) ?? null;

  const actionsOf = (provider: AdminLlmProvider): LlmProviderCardActions => {
    const ofProvider = { provider: provider.name };
    return {
      switchProvider: async (enabled) => {
        await explained(crud.editProvider(provider.id, { enabled }), ofProvider);
        succeed(`${provider.name} is ${enabled ? 'on' : 'off'}`);
      },
      testProvider: () => explained(crud.testProviderConnection(provider.id), ofProvider),
      editProvider: () => setEditing(provider),
      deleteProvider: async () => {
        const count = provider.models.length;
        const yes = await confirm({
          title: `Delete ${provider.name}?`,
          body: `${count === 0 ? 'Its address and key are' : count === 1 ? 'Its model, address and key are' : `Its ${count} models, address and key are`} deleted. This cannot be undone.`,
          confirmLabel: 'Delete',
          destructive: true,
        });
        if (!yes) return;
        await explained(crud.removeProvider(provider.id), ofProvider);
        succeed(`${provider.name} was deleted`);
      },
      addModel: () => setModelDialog({ provider, model: null }),
      switchModel: async (model, enabled) => {
        await explained(crud.editModel(provider.id, model.id, { enabled }), { ...ofProvider, model: model.name });
        succeed(`${model.name} is ${enabled ? 'on' : 'off'}`);
      },
      testModel: (model) => explained(crud.testModel(provider.id, model.id), { ...ofProvider, model: model.name }),
      editModel: (model) => setModelDialog({ provider, model }),
      deleteModel: async (model) => {
        const yes = await confirm({
          title: `Delete ${model.name}?`,
          body: `People can no longer choose it from ${provider.name}. Earlier chats and answers stay.`,
          confirmLabel: 'Delete',
          destructive: true,
        });
        if (!yes) return;
        const usedBy = provider.models.filter((m) => m.id !== model.id && Object.values(m.steps ?? {}).some((s) => s?.model === model.model)).map((m) => m.name);
        await explained(crud.removeModel(provider.id, model.id), { ...ofProvider, model: model.name, usedBy });
        succeed(`${model.name} was deleted`);
      },
      makeDefault: async (model) => {
        const yes = await confirm({
          title: 'Change the default model?',
          body: currentDefault
            ? `"${model.name}" becomes the default model in place of "${currentDefault.name}". Everyone can use the default model, and it answers when a person chooses none. After this only administrators can use "${currentDefault.name}".`
            : `"${model.name}" becomes the default model. Everyone can use the default model, and it answers when a person chooses none.`,
          confirmLabel: 'Make default',
        });
        if (!yes) return;
        await explained(crud.makeDefault(model.id), { ...ofProvider, model: model.name });
        succeed(`${model.name} is the default model`);
      },
    };
  };

  const saveProvider = async (data: CreateLlmProviderRequest | UpdateLlmProviderRequest) => {
    if (editing) {
      await crud.editProvider(editing.id, data);
      succeed(data.config && editing.models.length > 0 ? `${data.name ?? editing.name} was saved. Test its models again.` : `${data.name ?? editing.name} was saved`);
    } else {
      const created = await crud.addProvider(data as CreateLlmProviderRequest);
      succeed(`${created.name} was added`);
    }
  };

  /** A step change needs a new stored test. The form's own test has passed, but only a new model can hand its result over. */
  const testAfterEdit = async (provider: AdminLlmProvider, model: AdminLlmModel) => {
    setTestingModelId(model.id);
    try {
      await crud.testModel(provider.id, model.id);
    } catch {
      // The model keeps its "Test again"
    } finally {
      setTestingModelId(null);
    }
  };

  const loadingFirst = isLoading && providers.length === 0;
  return (
    <>
      <ErrorBanner error={error} onRetry={refresh} />
      {loadingFirst ? (
        <CardSkeleton rows={4} />
      ) : providers.length === 0 && !error ? (
        <EmptyState
          Icon={MemoryOutlinedIcon}
          title="No LLM providers yet"
          body="Connect an AI provider, or a model server of your own, then add the models people can use."
          action={{ key: 'add', label: 'Add a provider', onClick: () => onAddingChange?.(true) }}
        />
      ) : (
        <Stack spacing={3}>
          {providers.map((provider) => (
            <LlmProviderCard key={provider.id} provider={provider} actions={actionsOf(provider)} testingModelId={testingModelId} />
          ))}
        </Stack>
      )}

      {(adding || editing) && (
        <LlmProviderDialog
          provider={editing}
          existingNames={providers.filter((p) => p.id !== editing?.id).map((p) => p.name)}
          onClose={() => {
            setEditing(null);
            onAddingChange?.(false);
          }}
          onSave={saveProvider}
        />
      )}

      {modelDialog && (
        <LlmModelDialog
          provider={modelDialog.provider}
          model={modelDialog.model}
          onClose={() => setModelDialog(null)}
          onAdd={async (data) => {
            const model = await crud.addModel(modelDialog.provider.id, data);
            succeed(model.isDefault ? `${model.name} was added. It is on and is the default model.` : model.enabled ? `${model.name} was added` : `${model.name} was added. Switch it on when people may use it.`);
          }}
          onEdit={async (data, stepsChanged) => {
            const { provider, model } = modelDialog;
            const saved = await crud.editModel(provider.id, model!.id, data);
            succeed(`${saved.name} was saved`);
            if (stepsChanged && saved.needsTest) void testAfterEdit(provider, saved);
          }}
          onTestSaved={() => crud.testModel(modelDialog.provider.id, modelDialog.model!.id)}
        />
      )}

      {feedback}
    </>
  );
}
