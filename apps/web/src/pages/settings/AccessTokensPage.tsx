// `/settings/tokens` (issue #153): the signed-in person's personal access
// tokens. Create (the raw token is shown once), Revoke an active token, and
// Delete a revoked or expired one for good. Both are confirmed.
import AddIcon from '@mui/icons-material/Add';
import KeyOutlinedIcon from '@mui/icons-material/KeyOutlined';
import OpenInNewIcon from '@mui/icons-material/OpenInNew';
import { Box, Button, Paper, Stack, Typography } from '@mui/material';
import { useState } from 'react';

import { CreatePatDialog } from '../../components/pat/CreatePatDialog';
import { PatTokenRevealDialog } from '../../components/pat/PatTokenRevealDialog';
import { SettingsPage } from '../../components/settings/SettingsPage';
import { settingsCard } from '../../components/settings/registry';
import { useSaveFeedback } from '../../components/settings/useSaveFeedback';
import { USER_SETTINGS_HUB_PATH, USER_SETTINGS_HUB_TITLE, USER_SETTINGS_SECTIONS } from '../../config/userSettingsSections';
import { useApiReferenceEnabled } from '../../hooks/useApiReferenceEnabled';
import { usePersonalAccessTokens } from '../../hooks/usePersonalAccessTokens';
import { API_REFERENCE_PATH } from '../../services/apiDocs';
import { patStatus, type CreatePatResponse, type PatStatus, type PersonalAccessToken } from '../../types/pat';
import {
  DateTime,
  EmptyState,
  ErrorBanner,
  ListSkeleton,
  RelativeTime,
  ResponsiveList,
  StatusChip,
  useConfirm,
  type Column,
} from '../../ui';

const PATH = '/settings/tokens';

const STATUS_LABEL: Record<PatStatus, string> = { active: 'Active', expired: 'Expired', revoked: 'Revoked' };

function LastUsed({ token, never }: { token: PersonalAccessToken; never: string }) {
  return token.lastUsedAt ? <RelativeTime value={token.lastUsedAt} /> : <>{never}</>;
}

function Prefix({ token }: { token: PersonalAccessToken }) {
  return (
    <Typography component="code" variant="body2" sx={{ fontFamily: 'monospace', whiteSpace: 'nowrap' }}>
      {token.tokenPrefix}…
    </Typography>
  );
}

function Status({ token }: { token: PersonalAccessToken }) {
  const status = patStatus(token);
  return <StatusChip status={status} label={STATUS_LABEL[status]} />;
}

export default function AccessTokensPage() {
  const confirm = useConfirm();
  const { succeed, fail, feedback } = useSaveFeedback();
  const { tokens, error, fetchTokens, createToken, revokeToken, deleteToken } = usePersonalAccessTokens();
  const showReference = useApiReferenceEnabled();
  const [createOpen, setCreateOpen] = useState(false);
  const [revealed, setRevealed] = useState<string | null>(null);
  // The row whose revoke or delete is in flight: its buttons are disabled.
  const [busy, setBusy] = useState<string | null>(null);

  const onCreated = (created: CreatePatResponse) => {
    setRevealed(created.token);
    succeed('Token created');
  };

  const revoke = async (token: PersonalAccessToken) => {
    const ok = await confirm({
      title: `Revoke ${token.name}?`,
      body: 'It stops working at once. Scripts and tools that use it lose access. This cannot be undone.',
      confirmLabel: 'Revoke',
      destructive: true,
    });
    if (!ok) return;
    setBusy(token.id);
    try {
      await revokeToken(token.id);
      succeed('Token revoked');
    } catch (err) {
      fail(err, 'Failed to revoke token');
    } finally {
      setBusy(null);
    }
  };

  const remove = async (token: PersonalAccessToken) => {
    const ok = await confirm({
      title: `Delete ${token.name}?`,
      body: 'It is removed from your list for good. This cannot be undone.',
      confirmLabel: 'Delete',
      destructive: true,
    });
    if (!ok) return;
    setBusy(token.id);
    try {
      await deleteToken(token.id);
      succeed('Token deleted');
    } catch (err) {
      fail(err, 'Failed to delete token');
    } finally {
      setBusy(null);
    }
  };

  // Both buttons on every row, so its shape never changes with its status:
  // Revoke only for an active token, Delete only for a revoked or expired one
  // (the API refuses to delete an active token). Both are off while the
  // row's request is in flight.
  const actionButtons = (token: PersonalAccessToken, fullWidth = false) => {
    const active = patStatus(token) === 'active';
    const inFlight = busy === token.id;
    const sx = { minHeight: { xs: 44, md: 'auto' }, whiteSpace: 'nowrap' } as const;
    return (
      <Stack direction="row" spacing={1} sx={{ justifyContent: 'flex-end' }}>
        <Button
          variant="outlined"
          color="error"
          size="small"
          fullWidth={fullWidth}
          disabled={!active || inFlight}
          onClick={() => revoke(token)}
          aria-label={`Revoke ${token.name}`}
          sx={sx}
        >
          Revoke
        </Button>
        <Button
          variant="outlined"
          color="error"
          size="small"
          fullWidth={fullWidth}
          disabled={active || inFlight}
          onClick={() => remove(token)}
          aria-label={`Delete ${token.name}`}
          sx={sx}
        >
          Delete
        </Button>
      </Stack>
    );
  };

  const columns: Column<PersonalAccessToken>[] = [
    {
      key: 'name',
      header: 'Name',
      render: (t) => (
        <Typography variant="body2" sx={{ fontWeight: 600, minWidth: 120, whiteSpace: 'normal', overflowWrap: 'anywhere' }}>
          {t.name}
        </Typography>
      ),
    },
    { key: 'status', header: 'Status', render: (t) => <Status token={t} /> },
    { key: 'prefix', header: 'Token', render: (t) => <Prefix token={t} /> },
    { key: 'created', header: 'Created', render: (t) => <DateTime value={t.createdAt} format="date" /> },
    { key: 'expires', header: 'Expires', render: (t) => <DateTime value={t.expiresAt} format="date" /> },
    { key: 'used', header: 'Last used', render: (t) => <LastUsed token={t} never="Never" /> },
    { key: 'actions', header: <Box component="span" sx={visuallyHidden}>Actions</Box>, align: 'right', render: (t) => actionButtons(t) },
  ];

  const renderCard = (t: PersonalAccessToken) => (
    <Paper variant="outlined" sx={{ p: 2, minWidth: 0 }}>
      <Stack direction="row" spacing={1} sx={{ alignItems: 'flex-start', mb: 0.5 }}>
        <Typography sx={{ fontWeight: 600, overflowWrap: 'anywhere', flexGrow: 1, minWidth: 0 }}>{t.name}</Typography>
        <Status token={t} />
      </Stack>
      <Prefix token={t} />
      <Typography variant="body2" color="text.secondary" sx={{ mt: 1, mb: 1.5 }}>
        Created <DateTime value={t.createdAt} format="date" /> · Expires <DateTime value={t.expiresAt} format="date" /> · Last used{' '}
        <LastUsed token={t} never="never" />
      </Typography>
      {actionButtons(t, true)}
    </Paper>
  );

  return (
    <SettingsPage
      card={settingsCard(USER_SETTINGS_SECTIONS, PATH)}
      back={{ to: USER_SETTINGS_HUB_PATH, label: USER_SETTINGS_HUB_TITLE }}
      width="wide"
      primary={{ key: 'create', label: 'Create token', Icon: AddIcon, onClick: () => setCreateOpen(true) }}
    >
      <Paper variant="outlined" component="section" sx={{ p: { xs: 2, sm: 3 }, minWidth: 0 }}>
        <Typography color="text.secondary" sx={{ mb: showReference ? 1 : 2 }}>
          Create tokens to call the Knecta API from scripts, the CLI or CI. A token has your full permissions.
        </Typography>
        {showReference && (
          <Button
            href={API_REFERENCE_PATH}
            target="_blank"
            rel="noopener noreferrer"
            endIcon={<OpenInNewIcon />}
            sx={{ minHeight: 44, ml: -1, mb: 1 }}
          >
            Open the API reference
          </Button>
        )}
        <ErrorBanner error={error} onRetry={fetchTokens} />
        {tokens === null && !error && <ListSkeleton rows={2} />}
        {tokens !== null && tokens.length === 0 && (
          <EmptyState
            Icon={KeyOutlinedIcon}
            title="No access tokens"
            body="Create a token to call the API from a script, the CLI or CI. You can revoke it at any time."
          />
        )}
        {tokens !== null && tokens.length > 0 && (
          <ResponsiveList
            aria-label="Access tokens"
            items={tokens}
            columns={columns}
            renderCard={renderCard}
            getKey={(t) => t.id}
          />
        )}
      </Paper>
      <CreatePatDialog open={createOpen} onClose={() => setCreateOpen(false)} onCreate={createToken} onCreated={onCreated} />
      <PatTokenRevealDialog token={revealed} onClose={() => setRevealed(null)} />
      {feedback}
    </SettingsPage>
  );
}

// Lengths are strings: in `sx` a number up to 1 is a fraction.
const visuallyHidden = {
  border: 0,
  clip: 'rect(0 0 0 0)',
  height: '1px',
  margin: '-1px',
  overflow: 'hidden',
  padding: 0,
  position: 'absolute',
  whiteSpace: 'nowrap',
  width: '1px',
} as const;
