import {
  Typography,
  Box,
  Alert,
  Snackbar,
  Tabs,
  Tab,
  Paper,
  Divider,
} from '@mui/material';
import { useState } from 'react';
import { Navigate } from 'react-router-dom';
import { usePermissions } from '../hooks/usePermissions';
import { useSystemSettings } from '../hooks/useSystemSettings';
import { CardSkeleton, ErrorBanner, PageContainer, PageHeader } from '../ui';
import { SystemSettingsEditor } from '../components/admin/SystemSettingsEditor';
import { FeatureFlagsList } from '../components/admin/FeatureFlagsList';
import { UISettings } from '../components/admin/UISettings';
import { LlmProviderSettings } from '../components/admin/LlmProviderSettings';
import { AgentConfigSettings } from '../components/admin/AgentConfigSettings';
import type { AgentProviderConfig } from '../types';

interface TabPanelProps {
  children?: React.ReactNode;
  index: number;
  value: number;
}

function TabPanel({ children, value, index }: TabPanelProps) {
  return (
    <div role="tabpanel" hidden={value !== index}>
      {value === index && children}
    </div>
  );
}

export default function SystemSettingsPage() {
  const { hasPermission } = usePermissions();
  const {
    settings,
    isLoading,
    error,
    isSaving,
    updateSettings,
  } = useSystemSettings();

  const [tabIndex, setTabIndex] = useState(0);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);

  // Check permission
  if (!hasPermission('system_settings:read')) {
    return <Navigate to="/" replace />;
  }

  const canWrite = hasPermission('system_settings:write');

  const handleSave = async (key: string, value: unknown) => {
    try {
      await updateSettings({ [key]: value });
      setSuccessMessage('Settings saved');
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Failed to save');
    }
  };

  const handleAgentConfigSave = async (
    agentKey: string,
    providerConfigs: Record<string, AgentProviderConfig>,
  ) => {
    try {
      await updateSettings({
        agentConfigs: {
          ...settings?.agentConfigs,
          [agentKey]: providerConfigs,
        },
      });
      setSuccessMessage('Agent configuration saved');
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Failed to save');
    }
  };

  const subtitle = `Configure application-wide settings${canWrite ? '' : ' (read-only)'}`;

  if (isLoading) {
    return (
      <PageContainer width="wide">
        <PageHeader title="System Settings" subtitle={subtitle} />
        <CardSkeleton rows={2} />
      </PageContainer>
    );
  }

  return (
    <PageContainer width="wide">
      <PageHeader title="System Settings" subtitle={subtitle}>
        {/* Last Updated Info */}
        {settings?.updatedBy && (
          <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
            Last updated by {settings.updatedBy.email} on{' '}
            {new Date(settings.updatedAt).toLocaleString()}
          </Typography>
        )}
      </PageHeader>

      <ErrorBanner error={error} />

      {settings && (
        <Paper variant="outlined">
          <Tabs
            value={tabIndex}
            onChange={(_, newValue) => setTabIndex(newValue)}
            variant="scrollable"
            allowScrollButtonsMobile
            sx={{ borderBottom: 1, borderColor: 'divider' }}
          >
            <Tab label="UI Settings" />
            <Tab label="Feature Flags" />
            <Tab label="LLM Providers" />
            <Tab label="Agent Configuration" />
            <Tab label="Advanced (JSON)" />
          </Tabs>

          <Box sx={{ p: { xs: 2, sm: 3 } }}>
            {/* Tab 0: UI Settings */}
            <TabPanel value={tabIndex} index={0}>
              <UISettings
                settings={settings.ui}
                onSave={(ui) => handleSave('ui', ui)}
                disabled={!canWrite || isSaving}
              />
            </TabPanel>

            {/* Tab 1: Feature Flags */}
            <TabPanel value={tabIndex} index={1}>
              <FeatureFlagsList
                flags={settings.features}
                onSave={(features) => handleSave('features', features)}
                disabled={!canWrite || isSaving}
              />
            </TabPanel>

            {/* Tab 2: LLM Providers */}
            <TabPanel value={tabIndex} index={2}>
              <LlmProviderSettings />
            </TabPanel>

            {/* Tab 3: Agent Configuration */}
            <TabPanel value={tabIndex} index={3}>
              <AgentConfigSettings
                agentKey="dataAgent"
                agentDisplayName="Data Agent"
                settings={settings}
                onSave={(configs) => handleAgentConfigSave('dataAgent', configs)}
                disabled={!canWrite || isSaving}
              />

              <Divider sx={{ my: 4 }} />

              <AgentConfigSettings
                agentKey="semanticModel"
                agentDisplayName="Semantic Model Agent"
                settings={settings}
                onSave={(configs) => handleAgentConfigSave('semanticModel', configs)}
                disabled={!canWrite || isSaving}
              />
            </TabPanel>

            {/* Tab 4: Advanced (JSON) */}
            <TabPanel value={tabIndex} index={4}>
              <SystemSettingsEditor
                settings={settings}
                onSave={updateSettings}
                disabled={!canWrite || isSaving}
              />
            </TabPanel>
          </Box>
        </Paper>
      )}

      {/* Success Snackbar */}
      <Snackbar
        open={!!successMessage}
        autoHideDuration={3000}
        onClose={() => setSuccessMessage(null)}
        message={successMessage}
      />

      {/* Error Snackbar */}
      <Snackbar
        open={!!localError}
        autoHideDuration={5000}
        onClose={() => setLocalError(null)}
      >
        <Alert severity="error" onClose={() => setLocalError(null)}>
          {localError}
        </Alert>
      </Snackbar>
    </PageContainer>
  );
}
