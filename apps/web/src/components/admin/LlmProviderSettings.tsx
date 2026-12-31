import { useState } from 'react';
import { Stack } from '@mui/material';
import MemoryOutlinedIcon from '@mui/icons-material/MemoryOutlined';

import { useLlmProvidersCrud } from '../../hooks/useLlmProvidersCrud';
import type { AdminLlmModel, AdminLlmProvider, LlmStructuredOutputWay, CreateLlmProviderRequest, UpdateLlmProviderRequest } from '../../types';
import { CardSkeleton, EmptyState, ErrorBanner, useConfirm } from '../../ui';
import { ShareDialog } from '../access/ShareDialog';
import { useSaveFeedback } from '../settings/useSaveFeedback';
import { LlmModelDialog } from './LlmModelDialog';
import { LlmProviderCard, type LlmProviderCardActions } from './LlmProviderCard';
import { LlmProviderDialog } from './LlmProviderDialog';
import { llmErrorText, type LlmErrorSubject } from './llmErrors';
import { OPENAI_API_KINDS, OpenAiApiSetting, type OpenAiApiKind } from './OpenAiApiSetting';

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

/** Who can use the previous default model once another one is the default: its grants decide again. */
function afterDefault({ name, sharedWith }: AdminLlmModel): string {
  if (sharedWith === 'everyone') return `Everyone can still use "${name}".`;
  if (sharedWith === 'some') return `After this only the people it is shared with and admins can use "${name}".`;
  return `After this only admins can use "${name}".`;
}

/** The providers, one card each, with their models (#1391). */
export function LlmProviderSettings({ adding = false, onAddingChange }: LlmProviderSettingsProps) {
  const crud = useLlmProvidersCrud();
  const { providers, isLoading, error, refresh } = crud;
  const confirm = useConfirm();
  const [editing, setEditing] = useState<AdminLlmProvider | null>(null);
  const [dialogOf, setModelDialog] = useState<{ provider: AdminLlmProvider; model: AdminLlmModel | null } | null>(null);
  const [sharing, setSharing] = useState<AdminLlmModel | null>(null);
  const { succeed, feedback } = useSaveFeedback();

  const currentDefault = providers.flatMap((p) => p.models).find((m) => m.isDefault) ?? null;

  // The provider can change while the dialog is open: a test may lead to another way of structured output.
  const modelDialog = dialogOf && { ...dialogOf, provider: providers.find((p) => p.id === dialogOf.provider.id) ?? dialogOf.provider };

  const acceptStructuredOutput = async (provider: AdminLlmProvider, way: LlmStructuredOutputWay) => {
    await explained(crud.editProvider(provider.id, { config: { ...provider.config, structuredOutput: way } }), { provider: provider.name });
  };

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
      acceptStructuredOutput: (way) => acceptStructuredOutput(provider, way),
      addModel: () => setModelDialog({ provider, model: null }),
      switchModel: async (model, enabled) => {
        await explained(crud.editModel(provider.id, model.id, { enabled }), { ...ofProvider, model: model.name });
        succeed(`${model.name} is ${enabled ? 'on' : 'off'}`);
      },
      testModel: (model) => explained(crud.testModel(provider.id, model.id), { ...ofProvider, model: model.name }),
      editModel: (model) => setModelDialog({ provider, model }),
      shareModel: setSharing,
      deleteModel: async (model) => {
        const yes = await confirm({
          title: `Delete ${model.name}?`,
          body: `People can no longer choose it from ${provider.name}. Earlier chats and answers stay.`,
          confirmLabel: 'Delete',
          destructive: true,
        });
        if (!yes) return;
        await explained(crud.removeModel(provider.id, model.id), { ...ofProvider, model: model.name });
        succeed(`${model.name} was deleted`);
      },
      makeDefault: async (model) => {
        const yes = await confirm({
          title: 'Change the default model?',
          body: currentDefault
            ? `"${model.name}" becomes the default model in place of "${currentDefault.name}". Everyone can use the default model, and it answers when a person chooses none. ${afterDefault(currentDefault)}`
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

  const loadingFirst = isLoading && providers.length === 0;
  // With no saved provider the environment may name either; after a failed load nothing is known.
  const mayUse = (type: OpenAiApiKind) => (providers.length === 0 ? !isLoading && !error : providers.some((p) => p.type === type));
  const openAiApis = OPENAI_API_KINDS.filter(mayUse);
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
            <LlmProviderCard key={provider.id} provider={provider} actions={actionsOf(provider)} />
          ))}
        </Stack>
      )}

      {openAiApis.length > 0 && <OpenAiApiSetting kinds={openAiApis} />}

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
          onEdit={async (data) => {
            const saved = await crud.editModel(modelDialog.provider.id, modelDialog.model!.id, data);
            succeed(`${saved.name} was saved`);
          }}
          onUseStructuredOutput={(way) => acceptStructuredOutput(modelDialog.provider, way)}
          onTestSaved={() => crud.testModel(modelDialog.provider.id, modelDialog.model!.id)}
        />
      )}

      {sharing && (
        <ShareDialog
          type="ai_model"
          id={sharing.id}
          name={sharing.name}
          onClose={() => setSharing(null)}
          onChanged={(shared = 'private') => crud.showSharedWith(sharing.id, shared === 'private' ? 'administrators' : shared)}
        />
      )}

      {feedback}
    </>
  );
}
