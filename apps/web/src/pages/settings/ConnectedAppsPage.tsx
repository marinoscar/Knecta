// `/settings/connected-apps`: the AI apps the person allowed to use their
// account over MCP, the address to connect a new one, and Disconnect.
import LinkOffOutlinedIcon from '@mui/icons-material/LinkOffOutlined';
import { Box, Button, Paper, Stack, Typography } from '@mui/material';
import { useCallback, useEffect, useState } from 'react';

import { CopyField } from '../../components/oauth/CopyField';
import { ScopeChips } from '../../components/oauth/ScopeChips';
import { SettingsPage } from '../../components/settings/SettingsPage';
import { settingsCard } from '../../components/settings/registry';
import { useSaveFeedback } from '../../components/settings/useSaveFeedback';
import { USER_SETTINGS_HUB_PATH, USER_SETTINGS_HUB_TITLE, USER_SETTINGS_SECTIONS } from '../../config/userSettingsSections';
import { getMcpInfo, getMyGrants, revokeMyGrant } from '../../services/oauth';
import type { McpInfo, OAuthGrant } from '../../types/oauth';
import { EmptyState, ErrorBanner, ListSkeleton, ResponsiveList, useConfirm, type Column } from '../../ui';
import { formatRelativeTime } from '../../utils/formatRelativeTime';

const PATH = '/settings/connected-apps';

function SectionTitle({ children }: { children: string }) {
  return (
    <Typography variant="h6" component="h2" sx={{ mb: 1.5 }}>
      {children}
    </Typography>
  );
}

function lastUsed(grant: OAuthGrant): string {
  return grant.lastUsedAt ? formatRelativeTime(grant.lastUsedAt) : 'Never';
}

export default function ConnectedAppsPage() {
  const confirm = useConfirm();
  const { succeed, fail, feedback } = useSaveFeedback();
  const [info, setInfo] = useState<McpInfo | null>(null);
  const [infoError, setInfoError] = useState<string | null>(null);
  const [grants, setGrants] = useState<OAuthGrant[] | null>(null);
  const [grantsError, setGrantsError] = useState<string | null>(null);
  const [revoking, setRevoking] = useState<string | null>(null);

  const loadInfo = useCallback(async () => {
    setInfoError(null);
    try {
      setInfo(await getMcpInfo());
    } catch {
      setInfoError("Couldn't load the connection details.");
    }
  }, []);

  const loadGrants = useCallback(async () => {
    setGrantsError(null);
    try {
      setGrants(await getMyGrants());
    } catch {
      setGrantsError("Couldn't load your connected apps.");
    }
  }, []);

  useEffect(() => {
    loadInfo();
    loadGrants();
  }, [loadInfo, loadGrants]);

  const disconnect = async (grant: OAuthGrant) => {
    const ok = await confirm({
      title: `Disconnect ${grant.client.name}?`,
      body: 'It loses access to your Knecta account at once. To use it again, connect it again from the app.',
      confirmLabel: 'Disconnect',
      destructive: true,
    });
    if (!ok) return;
    setRevoking(grant.id);
    try {
      await revokeMyGrant(grant.id);
      setGrants((prev) => prev?.filter((g) => g.id !== grant.id) ?? prev);
      succeed('App disconnected');
    } catch (err) {
      fail(err, 'Failed to disconnect app');
    } finally {
      setRevoking(null);
    }
  };

  const disconnectButton = (grant: OAuthGrant, fullWidth = false) => (
    <Button
      variant="outlined"
      color="error"
      size="small"
      fullWidth={fullWidth}
      disabled={revoking === grant.id}
      onClick={() => disconnect(grant)}
      aria-label={`Disconnect ${grant.client.name}`}
      sx={{ minHeight: { xs: 44, md: 'auto' } }}
    >
      Disconnect
    </Button>
  );

  const columns: Column<OAuthGrant>[] = [
    {
      key: 'app',
      header: 'App',
      render: (g) => (
        <Typography variant="body2" sx={{ fontWeight: 600 }}>
          {g.client.name}
        </Typography>
      ),
    },
    { key: 'host', header: 'Returns to', render: (g) => g.client.redirectHost },
    { key: 'scopes', header: 'Access', render: (g) => <ScopeChips scopes={g.scopes} /> },
    { key: 'connected', header: 'Connected', render: (g) => formatRelativeTime(g.createdAt) },
    { key: 'used', header: 'Last used', render: lastUsed },
    { key: 'actions', header: <Box component="span" sx={visuallyHidden}>Actions</Box>, align: 'right', render: (g) => disconnectButton(g) },
  ];

  const renderCard = (g: OAuthGrant) => (
    <Paper variant="outlined" sx={{ p: 2, minWidth: 0 }}>
      <Typography sx={{ fontWeight: 600, overflowWrap: 'anywhere' }}>{g.client.name}</Typography>
      <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere', mb: 1 }}>
        Returns to {g.client.redirectHost}
      </Typography>
      <ScopeChips scopes={g.scopes} />
      <Typography variant="body2" color="text.secondary" sx={{ mt: 1, mb: 1.5 }}>
        Connected {formatRelativeTime(g.createdAt)} · Last used {lastUsed(g).toLowerCase()}
      </Typography>
      {disconnectButton(g, true)}
    </Paper>
  );

  return (
    <SettingsPage
      card={settingsCard(USER_SETTINGS_SECTIONS, PATH)}
      back={{ to: USER_SETTINGS_HUB_PATH, label: USER_SETTINGS_HUB_TITLE }}
      width="default"
    >
      <Stack spacing={{ xs: 2, sm: 3 }}>
        <Paper variant="outlined" component="section" sx={{ p: { xs: 2, sm: 3 }, minWidth: 0 }}>
          <SectionTitle>Connect an AI app</SectionTitle>
          <ErrorBanner error={infoError} onRetry={loadInfo} />
          {!info && !infoError && <ListSkeleton rows={1} />}
          {info &&
            (info.enabled ? (
              <Stack spacing={1.5}>
                <CopyField label="MCP server URL" value={info.mcpUrl} />
                <Typography variant="body2" color="text.secondary">
                  In ChatGPT, Claude or Copilot Studio, add a custom connector (MCP server) with this URL, then sign in to Knecta when it asks.
                </Typography>
              </Stack>
            ) : (
              <Typography color="text.secondary">An administrator has turned off connections from AI apps.</Typography>
            ))}
        </Paper>

        <Paper variant="outlined" component="section" sx={{ p: { xs: 2, sm: 3 }, minWidth: 0 }}>
          <SectionTitle>Your connected apps</SectionTitle>
          <ErrorBanner error={grantsError} onRetry={loadGrants} />
          {grants === null && !grantsError && <ListSkeleton rows={2} />}
          {grants !== null && grants.length === 0 && (
            <EmptyState
              Icon={LinkOffOutlinedIcon}
              title="No connected apps"
              body="Apps you allow from ChatGPT, Claude or Copilot appear here, and you can disconnect them at any time."
            />
          )}
          {grants !== null && grants.length > 0 && (
            <ResponsiveList
              aria-label="Connected apps"
              items={grants}
              columns={columns}
              renderCard={renderCard}
              getKey={(g) => g.id}
            />
          )}
        </Paper>
      </Stack>
      {feedback}
    </SettingsPage>
  );
}

const visuallyHidden = {
  border: 0,
  clip: 'rect(0 0 0 0)',
  height: 1,
  margin: -1,
  overflow: 'hidden',
  padding: 0,
  position: 'absolute',
  whiteSpace: 'nowrap',
  width: 1,
} as const;
