// The shared frame of the administration pages that edit the system settings
// object (Agent configuration, Semantic models, Ontology Doctor, Value index,
// Deep research, Web search, Token budgets, Interface, API reference, Change history): the
// card's header with "Last updated by", the read-only notice, the first-load skeleton, the load
// error and the save feedback. Each page renders its settings component
// through `children`.
import { Paper, Typography } from '@mui/material';
import type { ReactNode } from 'react';

import { SettingsPage } from '../../components/settings/SettingsPage';
import { settingsCard } from '../../components/settings/registry';
import { useSaveFeedback } from '../../components/settings/useSaveFeedback';
import { ADMIN_SECTIONS } from '../../config/adminSections';
import { usePermissions } from '../../hooks/usePermissions';
import { useSystemSettings } from '../../hooks/useSystemSettings';
import type { AgentProviderConfig, SystemSettings } from '../../types';
import { CardSkeleton, ErrorBanner, type PageWidth, DateTime } from '../../ui';
import { ADMIN_BACK } from './AdminSettingsPage';

export interface SystemSettingsContext {
  settings: SystemSettings;
  /** Without `system_settings:write`, or while a save is in flight. */
  disabled: boolean;
  /** Save one top-level key, with the success or error snackbar. */
  save: (key: keyof SystemSettings & string, value: unknown) => Promise<void>;
  /** Save one agent's provider configs, with the success or error snackbar. */
  saveAgentConfig: (agentKey: string, configs: Record<string, AgentProviderConfig>) => Promise<void>;
}

export interface SystemSettingsFrameProps {
  /** The card's route in `ADMIN_SECTIONS`. */
  path: string;
  width?: PageWidth;
  /** One outlined panel around the content (the default); `false` for a page that brings its own cards. */
  panel?: boolean;
  children: (context: SystemSettingsContext) => ReactNode;
}

export function SystemSettingsFrame({ path, width = 'wide', panel = true, children }: SystemSettingsFrameProps) {
  const { hasPermission } = usePermissions();
  const { settings, isLoading, error, isSaving, updateSettings } = useSystemSettings();
  const { succeed, fail, feedback } = useSaveFeedback();
  const canWrite = hasPermission('system_settings:write');

  const save = async (key: string, value: unknown) => {
    try {
      await updateSettings({ [key]: value });
      succeed('Settings saved');
    } catch (err) {
      fail(err, 'Failed to save');
    }
  };

  const saveAgentConfig = async (agentKey: string, configs: Record<string, AgentProviderConfig>) => {
    try {
      await updateSettings({ agentConfigs: { ...settings?.agentConfigs, [agentKey]: configs } });
      succeed('Agent configuration saved');
    } catch (err) {
      fail(err, 'Failed to save');
    }
  };

  const context: SystemSettingsContext | null = settings && { settings, disabled: !canWrite || isSaving, save, saveAgentConfig };
  const meta = (
    <>
      {!canWrite && (
        <Typography variant="body2" color="text.secondary">
          Read-only: you can view these settings but not change them.
        </Typography>
      )}
      {settings?.updatedBy && (
        <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
          Last updated by {settings.updatedBy.email} on <DateTime value={settings.updatedAt} />
        </Typography>
      )}
    </>
  );

  return (
    <SettingsPage card={settingsCard(ADMIN_SECTIONS, path)} back={ADMIN_BACK} width={width} meta={!canWrite || settings?.updatedBy ? meta : undefined}>
      {isLoading ? (
        <CardSkeleton rows={2} />
      ) : (
        <>
          <ErrorBanner error={error} />
          {context &&
            (panel ? (
              <Paper variant="outlined" sx={{ p: { xs: 2, sm: 3 }, minWidth: 0 }}>
                {children(context)}
              </Paper>
            ) : (
              children(context)
            ))}
        </>
      )}
      {feedback}
    </SettingsPage>
  );
}
