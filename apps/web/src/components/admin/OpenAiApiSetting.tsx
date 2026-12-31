// The way back from OpenAI's Responses API to Chat Completions (#1562,
// docs/specs/LLM-PROVIDERS.md). It loads on its own, so that a failure here
// leaves the providers above it as they are.
import { Box, Paper, Switch, Typography } from '@mui/material';
import { useId, useState } from 'react';

import { usePermissions } from '../../hooks/usePermissions';
import { useSystemSettings } from '../../hooks/useSystemSettings';
import { CardSkeleton, ErrorBanner } from '../../ui';
import { useSaveFeedback } from '../settings/useSaveFeedback';

/** The section below the providers; nothing without `system_settings:read`. */
export function OpenAiApiSetting() {
  const { hasPermission } = usePermissions();
  if (!hasPermission('system_settings:read')) return null;
  return <OpenAiApiSection canWrite={hasPermission('system_settings:write')} />;
}

function OpenAiApiSection({ canWrite }: { canWrite: boolean }) {
  const { settings, isLoading, error, updateSettings, refresh } = useSystemSettings();
  const { succeed, fail, feedback } = useSaveFeedback();
  /** The value being saved. */
  const [saving, setSaving] = useState<boolean | null>(null);
  const id = useId();
  const on = saving ?? settings?.llm?.openaiResponsesApi.enabled ?? true;

  const change = async (enabled: boolean) => {
    setSaving(enabled);
    try {
      // The API merges the block it is sent
      await updateSettings({ llm: { openaiResponsesApi: { enabled } } });
      succeed(enabled ? 'OpenAI is called through the Responses API' : 'OpenAI is called through Chat Completions');
    } catch (err) {
      fail(err, 'The change was not saved. Try again.');
    }
    setSaving(null);
  };

  return (
    <Paper variant="outlined" component="section" aria-labelledby={`${id}-title`} sx={{ mt: 3, p: { xs: 2, sm: 3 }, minWidth: 0 }}>
      <Typography id={`${id}-title`} variant="h6" component="h2">
        OpenAI API
      </Typography>
      {settings ? (
        <>
          <Box component="label" sx={{ display: 'flex', alignItems: 'center', gap: 2, minHeight: 44, cursor: canWrite ? 'pointer' : 'default' }}>
            <Typography id={`${id}-label`} component="span" sx={{ flexGrow: 1, minWidth: 0 }}>
              Use the Responses API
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
            OpenAI recommends it, and newer models need it for some features. If calls to OpenAI fail, switch it off: they go back to Chat Completions, except web search and other features that only
            the Responses API has. Applies to new questions and jobs. Azure OpenAI and other providers are not affected.
          </Typography>
          {!canWrite && (
            <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
              Read-only: you can view this setting but not change it.
            </Typography>
          )}
        </>
      ) : isLoading ? (
        <CardSkeleton rows={1} />
      ) : (
        <ErrorBanner error={error ?? 'This setting could not be loaded.'} onRetry={() => void refresh()} />
      )}
      {feedback}
    </Paper>
  );
}
