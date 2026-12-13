// `/admin/settings/ai-clients`: MCP for hosted AI clients (epic #92). Three
// sections: Access (the `mcp` system settings), Clients (OAuth clients) and
// Connect a client (the addresses an admin pastes into Copilot Studio).
import { Box, Paper, Stack, Typography } from '@mui/material';
import { useCallback, useEffect, useState, type ReactNode } from 'react';

import { CopyField } from '../../components/oauth/CopyField';
import { McpAccessSettings, effectiveMcpSettings } from '../../components/oauth/McpAccessSettings';
import { OAuthClientsSection } from '../../components/oauth/OAuthClientsSection';
import { SettingsPage } from '../../components/settings/SettingsPage';
import { settingsCard } from '../../components/settings/registry';
import { useSaveFeedback } from '../../components/settings/useSaveFeedback';
import { ADMIN_SECTIONS } from '../../config/adminSections';
import { usePermissions } from '../../hooks/usePermissions';
import { useSystemSettings } from '../../hooks/useSystemSettings';
import { getMcpInfo } from '../../services/oauth';
import type { McpInfo, McpSystemSettings } from '../../types/oauth';
import { CardSkeleton, ErrorBanner, ListSkeleton } from '../../ui';
import { ADMIN_BACK } from './AdminSettingsPage';

const PATH = '/admin/settings/ai-clients';
const DEFAULT_SCOPES = 'ontologies:read data_agent:read data_agent:write';

function Section({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <Paper variant="outlined" component="section" sx={{ p: { xs: 2, sm: 3 }, minWidth: 0 }}>
      {title && (
        <Typography variant="h6" component="h2" sx={{ mb: 1.5 }}>
          {title}
        </Typography>
      )}
      {children}
    </Paper>
  );
}

/**
 * Redirect URIs the hosted clients are known to use (contract §10.2), for an
 * admin who creates a client by hand. Reference only: never an allowlist.
 */
export const KNOWN_REDIRECT_URIS: Array<{ app: string; uris: string[]; note?: string }> = [
  { app: 'ChatGPT', uris: ['https://chatgpt.com/connector_platform_oauth_redirect'] },
  { app: 'Claude', uris: ['https://claude.ai/api/mcp/auth_callback'] },
  { app: 'Claude Code', uris: ['http://localhost:<port>/callback', 'http://127.0.0.1:<port>/callback'], note: 'Any port matches a registered loopback address.' },
  { app: 'Microsoft 365 Copilot', uris: ['https://teams.microsoft.com/api/platform/v1.0/oAuthRedirect'] },
  { app: 'Copilot Studio', uris: ['https://global.consent.azure-apim.net/redirect/<id>'], note: 'Each connector has its own callback: copy it from the connector after you save it.' },
];

/** The OAuth endpoints derived from the MCP URL's origin (contract §5). */
export function connectFields(info: McpInfo): Array<{ label: string; value: string }> {
  let origin: string;
  try {
    origin = new URL(info.mcpUrl).origin;
  } catch {
    origin = window.location.origin;
  }
  const token = `${origin}/api/oauth/token`;
  const scopes = info.scopes.length > 0 ? info.scopes.map((s) => s.scope).join(' ') : DEFAULT_SCOPES;
  return [
    { label: 'MCP server URL', value: info.mcpUrl },
    { label: 'Authorization URL', value: `${origin}/api/oauth/authorize` },
    { label: 'Token URL', value: token },
    { label: 'Refresh URL', value: token },
    { label: 'Scopes', value: scopes },
  ];
}

export default function AiClientsPage() {
  const { hasPermission } = usePermissions();
  const canWriteSettings = hasPermission('system_settings:write');
  const canWriteClients = hasPermission('oauth_clients:write');
  const { settings, isLoading, error, isSaving, updateSettings } = useSystemSettings();
  const { succeed, fail, feedback } = useSaveFeedback();
  const [info, setInfo] = useState<McpInfo | null>(null);
  const [infoError, setInfoError] = useState<string | null>(null);

  const loadInfo = useCallback(async () => {
    setInfoError(null);
    try {
      setInfo(await getMcpInfo());
    } catch {
      setInfoError("Couldn't load the connection details.");
    }
  }, []);

  useEffect(() => {
    loadInfo();
  }, [loadInfo]);

  const saveMcp = async (next: McpSystemSettings) => {
    try {
      // The whole block, so a shallow or a deep merge on the API both keep the other keys.
      await updateSettings({ mcp: next });
      succeed('Settings saved');
      // The MCP URL card reflects the master switch.
      loadInfo();
    } catch (err) {
      fail(err, 'Failed to save');
    }
  };

  return (
    <SettingsPage
      card={settingsCard(ADMIN_SECTIONS, PATH)}
      back={ADMIN_BACK}
      width="wide"
      meta={
        !canWriteSettings ? (
          <Typography variant="body2" color="text.secondary">
            Read-only: you can view the access settings but not change them.
          </Typography>
        ) : undefined
      }
    >
      <Stack spacing={{ xs: 2, sm: 3 }}>
        <Section title="Access">
          {isLoading ? (
            <CardSkeleton rows={1} />
          ) : (
            <>
              <ErrorBanner error={error} />
              {settings && (
                <McpAccessSettings settings={effectiveMcpSettings(settings.mcp)} disabled={!canWriteSettings || isSaving} onSave={saveMcp} />
              )}
            </>
          )}
        </Section>

        <Section>
          <OAuthClientsSection canWrite={canWriteClients} />
        </Section>

        <Section title="Connect a client">
          <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
            ChatGPT and Claude need only the MCP server URL. Copilot Studio also asks for these OAuth fields and a client ID and secret from a confidential client above.
          </Typography>
          <ErrorBanner error={infoError} onRetry={loadInfo} />
          {!info && !infoError && <ListSkeleton rows={2} />}
          {info && (
            <Stack spacing={2}>
              {!info.enabled && (
                <Typography variant="body2" color="text.secondary">
                  MCP is off: apps cannot connect until you switch it on under Access.
                </Typography>
              )}
              {connectFields(info).map((f) => (
                <CopyField key={f.label} label={f.label} value={f.value} />
              ))}
            </Stack>
          )}
          <Typography variant="subtitle1" component="h3" sx={{ fontWeight: 600, mt: 3, mb: 0.5 }}>
            Known redirect URIs
          </Typography>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
            For a client you add by hand. Self-registering apps send their own.
          </Typography>
          <Stack component="dl" spacing={1.5} sx={{ m: 0 }} aria-label="Known redirect URIs">
            {KNOWN_REDIRECT_URIS.map((k) => (
              <Box key={k.app} sx={{ minWidth: 0 }}>
                <Typography component="dt" variant="body2" sx={{ fontWeight: 500 }}>
                  {k.app}
                </Typography>
                {k.uris.map((u) => (
                  <Typography key={u} component="dd" variant="body2" sx={{ m: 0, fontFamily: 'monospace', overflowWrap: 'anywhere' }}>
                    {u}
                  </Typography>
                ))}
                {k.note && (
                  <Typography component="dd" variant="caption" color="text.secondary" sx={{ m: 0, display: 'block' }}>
                    {k.note}
                  </Typography>
                )}
              </Box>
            ))}
          </Stack>
        </Section>
      </Stack>
      {feedback}
    </SettingsPage>
  );
}
