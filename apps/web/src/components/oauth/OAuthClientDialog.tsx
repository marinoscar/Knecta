// New OAuth client, or edit a client's redirect URIs (administration, AI clients).
import {
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControl,
  FormControlLabel,
  FormLabel,
  Radio,
  RadioGroup,
  Stack,
  TextField,
} from '@mui/material';
import { useEffect, useState } from 'react';

import type { CreateOAuthClientBody, OAuthClient, OAuthClientType } from '../../types/oauth';
import { ErrorBanner, useBreakpoint } from '../../ui';

/** Lines of the redirect URI box, trimmed, without blanks. */
export function parseRedirectUris(text: string): string[] {
  return text
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

/** Why a redirect URI is refused (https, or http on a loopback address), or null. */
export function redirectUriProblem(uri: string): string | null {
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    return `“${uri}” is not a valid URL.`;
  }
  if (url.hash) return `“${uri}” must not have a fragment (#).`;
  if (url.protocol === 'https:') return null;
  if (url.protocol === 'http:' && LOOPBACK.has(url.hostname)) return null;
  return `“${uri}” must use https (http is allowed only for localhost).`;
}

export type OAuthClientDialogProps =
  | {
      mode: 'create';
      open: boolean;
      onClose: () => void;
      onSubmit: (body: CreateOAuthClientBody) => Promise<void>;
    }
  | {
      mode: 'edit';
      open: boolean;
      client: OAuthClient;
      onClose: () => void;
      onSubmit: (body: { redirectUris: string[] }) => Promise<void>;
    };

export function OAuthClientDialog(props: OAuthClientDialogProps) {
  const { open, onClose, mode } = props;
  const { isPhone } = useBreakpoint();
  const editing = mode === 'edit' ? props.client : null;
  const [name, setName] = useState('');
  const [uris, setUris] = useState('');
  const [type, setType] = useState<OAuthClientType>('confidential');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setName(editing?.name ?? '');
    setUris(editing?.redirectUris.join('\n') ?? '');
    setType('confidential');
    setError(null);
    setSaving(false);
  }, [open, editing]);

  const submit = async () => {
    const redirectUris = parseRedirectUris(uris);
    if (mode === 'create' && !name.trim()) return setError('Enter a name.');
    if (redirectUris.length === 0) return setError('Enter at least one redirect URI.');
    const problem = redirectUris.map(redirectUriProblem).find((p) => p !== null);
    if (problem) return setError(problem);
    setError(null);
    setSaving(true);
    try {
      if (props.mode === 'create') await props.onSubmit({ name: name.trim(), redirectUris, type });
      else await props.onSubmit({ redirectUris });
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : 'Failed to save the client');
      setSaving(false);
    }
  };

  const title = mode === 'create' ? 'New client' : `Redirect URIs of ${editing?.name ?? ''}`;

  return (
    <Dialog open={open} onClose={saving ? undefined : onClose} maxWidth="sm" fullWidth fullScreen={isPhone} aria-labelledby="oauth-client-dialog-title">
      <DialogTitle id="oauth-client-dialog-title" sx={{ overflowWrap: 'anywhere' }}>
        {title}
      </DialogTitle>
      <DialogContent>
        <Stack spacing={2.5} sx={{ pt: 1 }}>
          <ErrorBanner error={error} />
          {mode === 'create' && (
            <TextField label="Name" value={name} onChange={(e) => setName(e.target.value)} required autoFocus fullWidth helperText="Shown to people on the consent page." />
          )}
          <TextField
            label="Redirect URIs"
            value={uris}
            onChange={(e) => setUris(e.target.value)}
            required
            multiline
            minRows={3}
            fullWidth
            autoFocus={mode === 'edit'}
            helperText="One per line. The app's callback address, exactly as it sends it."
            inputProps={{ spellCheck: false }}
          />
          {mode === 'create' && (
            <FormControl>
              <FormLabel id="oauth-client-type">Type</FormLabel>
              <RadioGroup aria-labelledby="oauth-client-type" value={type} onChange={(e) => setType(e.target.value as OAuthClientType)}>
                <FormControlLabel value="confidential" control={<Radio />} label="Confidential: has a client secret (Copilot Studio, server apps)" />
                <FormControlLabel value="public" control={<Radio />} label="Public: no secret, uses PKCE only (desktop and browser apps)" />
              </RadioGroup>
            </FormControl>
          )}
        </Stack>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}>
        <Button onClick={onClose} disabled={saving}>
          Cancel
        </Button>
        <Button variant="contained" onClick={submit} disabled={saving}>
          {mode === 'create' ? 'Create' : 'Save'}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
