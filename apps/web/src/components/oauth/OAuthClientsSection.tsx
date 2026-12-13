// Administration → AI clients → Clients: every OAuth client (admin-created,
// self-registered, metadata documents), New client, and per client Disable or
// Enable, Rotate secret and Edit redirect URIs. Write actions need
// `oauth_clients:write`; without it they are not rendered.
import AddIcon from '@mui/icons-material/Add';
import DnsOutlinedIcon from '@mui/icons-material/DnsOutlined';
import { Box, Button, Chip, Paper, Stack, Typography } from '@mui/material';
import { useCallback, useEffect, useState } from 'react';

import { useSaveFeedback } from '../settings/useSaveFeedback';
import { createOAuthClient, getOAuthClients, rotateOAuthClientSecret, updateOAuthClient } from '../../services/oauth';
import type { CreateOAuthClientBody, OAuthClient, OAuthClientSource } from '../../types/oauth';
import { EmptyState, ErrorBanner, ListSkeleton, ResponsiveList, useConfirm, type Column } from '../../ui';
import { formatRelativeTime } from '../../utils/formatRelativeTime';
import { ClientSecretDialog, type ClientSecretDialogProps } from './ClientSecretDialog';
import { OAuthClientDialog } from './OAuthClientDialog';

export const SOURCE_LABELS: Record<OAuthClientSource, string> = {
  admin: 'Added by admin',
  dynamic: 'Self-registered',
  metadata_document: 'Metadata document',
};

const TYPE_LABELS = { public: 'Public', confidential: 'Confidential' } as const;

export interface OAuthClientsSectionProps {
  canWrite: boolean;
}

export function OAuthClientsSection({ canWrite }: OAuthClientsSectionProps) {
  const confirm = useConfirm();
  const { succeed, fail, feedback } = useSaveFeedback();
  const [clients, setClients] = useState<OAuthClient[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<OAuthClient | null>(null);
  const [secret, setSecret] = useState<ClientSecretDialogProps['secret']>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      setClients(await getOAuthClients({ includeDisabled: true }));
    } catch {
      setError("Couldn't load the clients.");
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const replace = (client: OAuthClient) => setClients((prev) => prev?.map((c) => (c.id === client.id ? { ...c, ...client } : c)) ?? prev);

  const create = async (body: CreateOAuthClientBody) => {
    const { client, clientSecret } = await createOAuthClient(body);
    setClients((prev) => [client, ...(prev ?? [])]);
    setCreating(false);
    if (clientSecret) setSecret({ clientName: client.name, clientId: client.clientId, clientSecret });
    succeed('Client created');
  };

  const saveUris = async (client: OAuthClient, redirectUris: string[]) => {
    const updated = await updateOAuthClient(client.id, { redirectUris });
    replace({ ...client, ...updated, redirectUris: updated?.redirectUris ?? redirectUris });
    setEditing(null);
    succeed('Redirect URIs saved');
  };

  const setDisabled = async (client: OAuthClient, disabled: boolean) => {
    if (disabled) {
      const ok = await confirm({
        title: `Disable ${client.name}?`,
        body: 'People can no longer connect it, and the apps already connected through it stop working until you enable it again.',
        confirmLabel: 'Disable',
        destructive: true,
      });
      if (!ok) return;
    }
    setBusy(client.id);
    try {
      const updated = await updateOAuthClient(client.id, { disabled });
      replace({ ...client, ...updated, disabledAt: updated?.disabledAt !== undefined ? updated.disabledAt : disabled ? new Date().toISOString() : null });
      succeed(disabled ? 'Client disabled' : 'Client enabled');
    } catch (err) {
      fail(err, disabled ? 'Failed to disable client' : 'Failed to enable client');
    } finally {
      setBusy(null);
    }
  };

  const rotate = async (client: OAuthClient) => {
    const ok = await confirm({
      title: `Rotate the secret of ${client.name}?`,
      body: 'The current secret stops working at once. Update the app with the new one.',
      confirmLabel: 'Rotate',
      destructive: true,
    });
    if (!ok) return;
    setBusy(client.id);
    try {
      const { clientSecret } = await rotateOAuthClientSecret(client.id);
      setSecret({ clientName: client.name, clientId: client.clientId, clientSecret });
    } catch (err) {
      fail(err, 'Failed to rotate secret');
    } finally {
      setBusy(null);
    }
  };

  const status = (c: OAuthClient) =>
    c.disabledAt ? <Chip size="small" label="Disabled" /> : <Chip size="small" color="success" variant="outlined" label="Active" />;

  const actions = (c: OAuthClient, stacked = false) =>
    canWrite ? (
      // In the table the buttons wrap: two to a line from 1400 px, one to a line on narrower rows.
      <Stack direction={stacked ? 'column' : 'row'} spacing={1} useFlexGap sx={stacked ? { justifyContent: 'flex-end' } : { justifyContent: 'flex-end', flexWrap: 'wrap', '@media (min-width: 1400px)': { minWidth: 260 } }}>
        <Button size="small" variant="outlined" disabled={busy === c.id} onClick={() => setEditing(c)} aria-label={`Edit redirect URIs of ${c.name}`} sx={{ minHeight: { xs: 44, md: 'auto' } }}>
          Edit redirect URIs
        </Button>
        {c.type === 'confidential' && (
          <Button size="small" variant="outlined" disabled={busy === c.id} onClick={() => rotate(c)} aria-label={`Rotate secret of ${c.name}`} sx={{ minHeight: { xs: 44, md: 'auto' } }}>
            Rotate secret
          </Button>
        )}
        <Button
          size="small"
          variant="outlined"
          color={c.disabledAt ? 'primary' : 'error'}
          disabled={busy === c.id}
          onClick={() => setDisabled(c, !c.disabledAt)}
          aria-label={`${c.disabledAt ? 'Enable' : 'Disable'} ${c.name}`}
          sx={{ minHeight: { xs: 44, md: 'auto' } }}
        >
          {c.disabledAt ? 'Enable' : 'Disable'}
        </Button>
      </Stack>
    ) : null;

  const lastUsed = (c: OAuthClient) => (c.lastUsedAt ? formatRelativeTime(c.lastUsedAt) : 'Never');

  const columns: Column<OAuthClient>[] = [
    {
      key: 'name',
      header: 'Client',
      render: (c) => (
        // A floor for the growing column, so the wrapping client id never squeezes it to a letter a line.
        <Box sx={{ minWidth: 128 }}>
          <Typography variant="body2" sx={{ fontWeight: 600, overflowWrap: 'break-word' }}>
            {c.name}
          </Typography>
          {/* Below lg the Status column is hidden and the chip shows here. */}
          <Box sx={{ display: { xs: 'block', lg: 'none' }, my: 0.5 }}>{status(c)}</Box>
          <Typography variant="caption" color="text.secondary" sx={{ fontFamily: 'monospace', overflowWrap: 'anywhere' }}>
            {c.clientId}
          </Typography>
        </Box>
      ),
    },
    // Below xl the Type column is hidden and the type shows under the source chip, so the row fits from 900 px.
    {
      key: 'source',
      header: 'Source',
      render: (c) => (
        <Box>
          <Chip size="small" variant="outlined" label={SOURCE_LABELS[c.source] ?? c.source} />
          <Typography variant="caption" color="text.secondary" component="div" sx={{ display: { xl: 'none' }, mt: 0.5 }}>
            {TYPE_LABELS[c.type] ?? c.type}
          </Typography>
        </Box>
      ),
    },
    { key: 'type', header: 'Type', render: (c) => TYPE_LABELS[c.type] ?? c.type, hideBelow: 'xl' },
    { key: 'used', header: 'Last used', render: lastUsed },
    { key: 'grants', header: 'Active grants', align: 'right', render: (c) => c.activeGrantCount },
    { key: 'status', header: 'Status', render: status, hideBelow: 'lg' },
    ...(canWrite ? [{ key: 'actions', header: 'Actions', align: 'right' as const, render: (c: OAuthClient) => actions(c) }] : []),
  ];

  const renderCard = (c: OAuthClient) => (
    <Paper variant="outlined" sx={{ p: 2, minWidth: 0 }}>
      <Stack direction="row" spacing={1} sx={{ alignItems: 'flex-start', mb: 0.5 }}>
        <Typography sx={{ fontWeight: 600, flexGrow: 1, minWidth: 0, overflowWrap: 'anywhere' }}>{c.name}</Typography>
        {status(c)}
      </Stack>
      <Typography variant="caption" color="text.secondary" component="div" sx={{ fontFamily: 'monospace', overflowWrap: 'anywhere', mb: 1 }}>
        {c.clientId}
      </Typography>
      <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap', mb: 1 }}>
        <Chip size="small" variant="outlined" label={SOURCE_LABELS[c.source] ?? c.source} />
        <Chip size="small" variant="outlined" label={TYPE_LABELS[c.type] ?? c.type} />
      </Stack>
      <Typography variant="body2" color="text.secondary" sx={{ mb: canWrite ? 1.5 : 0 }}>
        Last used {lastUsed(c).toLowerCase()} · {c.activeGrantCount} active {c.activeGrantCount === 1 ? 'grant' : 'grants'}
      </Typography>
      {actions(c, true)}
    </Paper>
  );

  return (
    <Box>
      <Stack direction="row" spacing={1} sx={{ alignItems: 'center', mb: 1.5 }}>
        <Typography variant="h6" component="h2" sx={{ flexGrow: 1 }}>
          Clients
        </Typography>
        {canWrite && (
          <Button variant="contained" startIcon={<AddIcon />} onClick={() => setCreating(true)} sx={{ minHeight: 44 }}>
            New client
          </Button>
        )}
      </Stack>
      <ErrorBanner error={error} onRetry={load} />
      {clients === null && !error && <ListSkeleton rows={3} />}
      {clients !== null && clients.length === 0 && (
        <EmptyState
          Icon={DnsOutlinedIcon}
          title="No clients yet"
          body="Apps that register themselves appear here. Add a client for apps that need a client ID and secret, such as Copilot Studio."
          action={canWrite ? { key: 'new', label: 'New client', onClick: () => setCreating(true) } : undefined}
        />
      )}
      {clients !== null && clients.length > 0 && (
        <ResponsiveList aria-label="OAuth clients" items={clients} columns={columns} renderCard={renderCard} getKey={(c) => c.id} />
      )}

      <OAuthClientDialog mode="create" open={creating} onClose={() => setCreating(false)} onSubmit={create} />
      {editing && (
        <OAuthClientDialog mode="edit" open client={editing} onClose={() => setEditing(null)} onSubmit={({ redirectUris }) => saveUris(editing, redirectUris)} />
      )}
      <ClientSecretDialog secret={secret} onClose={() => setSecret(null)} />
      {feedback}
    </Box>
  );
}
