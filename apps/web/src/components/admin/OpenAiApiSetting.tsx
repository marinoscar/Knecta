// The way back from the Responses API to Chat Completions, one switch for
// OpenAI (#1562) and one for Azure OpenAI (#1563); docs/specs/LLM-PROVIDERS.md.
// It loads on its own, so that a failure here leaves the providers above it as
// they are.
import { Box, Divider, Paper, Stack, Switch, Typography } from '@mui/material';
import { useId, useRef, useState } from 'react';

import { usePermissions } from '../../hooks/usePermissions';
import { useSystemSettings } from '../../hooks/useSystemSettings';
import type { LlmSystemSettings } from '../../types';
import { CardSkeleton, ErrorBanner } from '../../ui';
import { useSaveFeedback } from '../settings/useSaveFeedback';

/** The provider types with a switch, in the order shown. */
export const OPENAI_API_KINDS = ['openai', 'azure_openai'] as const;
export type OpenAiApiKind = (typeof OPENAI_API_KINDS)[number];

const SWITCHES: Record<OpenAiApiKind, { key: keyof LlmSystemSettings; provider: string; help: string }> = {
  openai: {
    key: 'openaiResponsesApi',
    provider: 'OpenAI',
    help: 'OpenAI recommends it, and newer models need it for some features. If calls to OpenAI fail, switch it off: they go back to Chat Completions, except web search and other features that only the Responses API has. Applies to new questions and jobs. Azure OpenAI and other providers are not affected.',
  },
  azure_openai: {
    key: 'azureOpenaiResponsesApi',
    provider: 'Azure OpenAI',
    help: 'Chat calls go to the v1 address of the endpoint, and the saved API version is not used. If the endpoint does not answer there, as in some private or government setups, switch it off: chat calls go back to Chat Completions with the saved API version. Web search still uses the Responses API. Applies to new questions and jobs.',
  },
};

/** The section below the providers; nothing without `system_settings:read`. */
export function OpenAiApiSetting({ kinds }: { kinds: OpenAiApiKind[] }) {
  const { hasPermission } = usePermissions();
  if (!hasPermission('system_settings:read')) return null;
  return <OpenAiApiSection kinds={kinds} canWrite={hasPermission('system_settings:write')} />;
}

function OpenAiApiSection({ kinds, canWrite }: { kinds: OpenAiApiKind[]; canWrite: boolean }) {
  const { settings, isLoading, error, updateSettings, refresh } = useSystemSettings();
  const { succeed, feedback } = useSaveFeedback();
  /** The last save: the next one waits for it, because each raises the version the other sends. */
  const lastSave = useRef<Promise<void>>(Promise.resolve());
  const titleId = useId();

  const save = (key: keyof LlmSystemSettings, enabled: boolean) => {
    // The API merges the block it is sent
    const saved = lastSave.current.then(() => updateSettings({ llm: { [key]: { enabled } } }));
    lastSave.current = saved.catch(() => undefined);
    return saved;
  };

  return (
    <Paper variant="outlined" component="section" aria-labelledby={titleId} sx={{ mt: 3, p: { xs: 2, sm: 3 }, minWidth: 0 }}>
      <Typography id={titleId} variant="h6" component="h2">
        OpenAI API
      </Typography>
      {settings ? (
        <>
          <Stack spacing={1.5} divider={<Divider />}>
            {kinds.map((kind) => (
              <ResponsesApiSwitch
                key={kind}
                kind={kind}
                stored={settings.llm?.[SWITCHES[kind].key]?.enabled ?? true}
                canWrite={canWrite}
                onSave={save}
                onSaved={succeed}
              />
            ))}
          </Stack>
          {!canWrite && (
            <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
              Read-only: you can view {kinds.length === 1 ? 'this setting but not change it' : 'these settings but not change them'}.
            </Typography>
          )}
        </>
      ) : isLoading ? (
        <CardSkeleton rows={kinds.length} />
      ) : (
        <ErrorBanner error={error ?? 'The settings could not be loaded.'} onRetry={() => void refresh()} />
      )}
      {feedback}
    </Paper>
  );
}

interface ResponsesApiSwitchProps {
  kind: OpenAiApiKind;
  stored: boolean;
  canWrite: boolean;
  onSave: (key: keyof LlmSystemSettings, enabled: boolean) => Promise<void>;
  onSaved: (message: string) => void;
}

/** One switch with what it does; it saves, waits and fails on its own. */
function ResponsesApiSwitch({ kind, stored, canWrite, onSave, onSaved }: ResponsesApiSwitchProps) {
  const { key, provider, help } = SWITCHES[kind];
  /** The value being saved. */
  const [saving, setSaving] = useState<boolean | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const id = useId();
  const on = saving ?? stored;

  const change = async (enabled: boolean) => {
    setSaving(enabled);
    setFailure(null);
    try {
      await onSave(key, enabled);
      onSaved(`${provider} is called through ${enabled ? 'the Responses API' : 'Chat Completions'}`);
    } catch (err) {
      setFailure(err instanceof Error && err.message ? err.message : 'The change was not saved. Try again.');
    }
    setSaving(null);
  };

  return (
    <div>
      <Box component="label" sx={{ display: 'flex', alignItems: 'center', gap: 2, minHeight: 44, py: 0.5, cursor: canWrite ? 'pointer' : 'default' }}>
        <Typography id={`${id}-label`} component="span" sx={{ flexGrow: 1, minWidth: 0 }}>
          Use the Responses API for {provider}
        </Typography>
        <Box component="span" sx={{ display: 'flex', alignItems: 'center', flexShrink: 0 }}>
          <Switch
            checked={on}
            onChange={(_, next) => void change(next)}
            disabled={!canWrite || saving !== null}
            inputProps={{ role: 'switch', 'aria-labelledby': `${id}-label`, 'aria-describedby': `${id}-help` }}
          />
          <Typography component="span" variant="body2" aria-hidden sx={{ minWidth: 24 }}>
            {on ? 'On' : 'Off'}
          </Typography>
        </Box>
      </Box>
      <Typography id={`${id}-help`} variant="body2" color="text.secondary">
        {help}
      </Typography>
      {failure && (
        <Box sx={{ mt: 1 }}>
          <ErrorBanner error={failure} />
        </Box>
      )}
    </div>
  );
}
