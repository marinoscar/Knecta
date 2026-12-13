// `/oauth/consent?request=<id>`: an AI app (ChatGPT, Claude, Copilot Studio…)
// asks to use the signed-in person's Knecta account over MCP. Protected,
// outside the shell, in the branded auth card (UX design system §9.7).
//
// The page only shows the request and sends the person's decision: the API
// checks the client, the redirect URI, the scopes and the request's expiry,
// and returns where the browser goes next (contract §5, §7).
import { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Alert,
  Box,
  Button,
  Checkbox,
  CircularProgress,
  FormControlLabel,
  FormGroup,
  Stack,
  Typography,
} from '@mui/material';

import { AuthCard } from '../../components/auth/AuthCard';
import { ApiError } from '../../services/api';
import { decideConsentRequest, getConsentRequest } from '../../services/oauth';
import type { OAuthConsentRequest } from '../../types/oauth';
import { ErrorBanner } from '../../ui';
import { leavePage } from '../../utils/leavePage';

type PageState =
  | { step: 'loading' }
  | { step: 'failed'; message: string }
  | { step: 'review'; request: OAuthConsentRequest }
  | { step: 'reconnecting' }
  | { step: 'leaving' };

const EXPIRED_MESSAGE = 'This connection request has expired or was already used.';
const CLOSE_HINT = 'Close this window and connect again from your AI app.';

function loadError(err: unknown): string {
  if (err instanceof ApiError && (err.status === 404 || err.status === 410)) return EXPIRED_MESSAGE;
  return "Couldn't load this connection request.";
}

/** A row of the request's facts: a label and a value. */
function Fact({ label, value }: { label: string; value: string }) {
  return (
    <Box sx={{ minWidth: 0 }}>
      <Typography variant="body2" color="text.secondary">
        {label}
      </Typography>
      <Typography sx={{ fontWeight: 500, overflowWrap: 'anywhere' }}>{value}</Typography>
    </Box>
  );
}

export default function OAuthConsentPage() {
  const [searchParams] = useSearchParams();
  const requestId = searchParams.get('request');
  const [state, setState] = useState<PageState>({ step: 'loading' });
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [submitting, setSubmitting] = useState<'allow' | 'deny' | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  // StrictMode runs effects twice in development: load (and auto-approve) once.
  const started = useRef(false);

  const go = useCallback((redirectTo: string) => {
    setState({ step: 'leaving' });
    if (!leavePage(redirectTo)) setState({ step: 'failed', message: "Couldn't return to the app." });
  }, []);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    if (!requestId) {
      setState({ step: 'failed', message: 'This link has no connection request.' });
      return;
    }
    (async () => {
      let request: OAuthConsentRequest;
      try {
        request = await getConsentRequest(requestId);
      } catch (err) {
        setState({ step: 'failed', message: loadError(err) });
        return;
      }
      if (request.coveredByExistingGrant) {
        // Already allowed everything it asks for: approve without asking again.
        setState({ step: 'reconnecting' });
        try {
          const { redirectTo } = await decideConsentRequest(request.id, { approve: true });
          go(redirectTo);
        } catch (err) {
          setState({ step: 'failed', message: loadError(err) });
        }
        return;
      }
      setSelected(new Set(request.scopes.map((s) => s.scope)));
      setState({ step: 'review', request });
    })();
  }, [requestId, go]);

  const decide = async (approve: boolean) => {
    if (state.step !== 'review') return;
    setSubmitting(approve ? 'allow' : 'deny');
    setSubmitError(null);
    try {
      const scopes = approve ? state.request.scopes.map((s) => s.scope).filter((s) => selected.has(s)) : undefined;
      const { redirectTo } = await decideConsentRequest(state.request.id, approve ? { approve, scopes } : { approve });
      go(redirectTo);
    } catch (err) {
      if (err instanceof ApiError && (err.status === 404 || err.status === 410)) {
        setState({ step: 'failed', message: EXPIRED_MESSAGE });
      } else {
        setSubmitError(err instanceof Error && err.message ? err.message : 'Failed to send your answer');
      }
    } finally {
      setSubmitting(null);
    }
  };

  const toggle = (scope: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(scope)) next.delete(scope);
      else next.add(scope);
      return next;
    });

  if (state.step === 'loading' || state.step === 'reconnecting' || state.step === 'leaving') {
    const label = state.step === 'loading' ? 'Loading…' : state.step === 'reconnecting' ? 'Reconnecting…' : 'Returning to the app…';
    return (
      <AuthCard>
        <Box role="status" sx={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2, py: 2 }}>
          <CircularProgress aria-hidden />
          <Typography>{label}</Typography>
        </Box>
      </AuthCard>
    );
  }

  if (state.step === 'failed') {
    return (
      <AuthCard title="Can't connect this app">
        <ErrorBanner error={state.message} />
        <Typography color="text.secondary">{CLOSE_HINT}</Typography>
      </AuthCard>
    );
  }

  const { request } = state;
  const selfNamed = request.client.source === 'dynamic' || request.client.source === 'metadata_document';
  const newlySelected = request.scopes.some((s) => !s.previouslyGranted && selected.has(s.scope));
  const busy = submitting !== null;

  return (
    <AuthCard maxWidth={480} title={request.client.name} subtitle="wants to access your Knecta account">
      <Stack spacing={2.5}>
        <Stack spacing={1.5}>
          <Fact label="Signed in as" value={request.account.email} />
          <Fact label="Will return to" value={request.client.redirectHost} />
        </Stack>

        {selfNamed && (
          <Alert severity="warning" sx={{ overflowWrap: 'anywhere' }}>
            This app named itself. Only continue if you started this connection.
          </Alert>
        )}

        <Box component="fieldset" sx={{ border: 0, m: 0, p: 0, minWidth: 0 }}>
          <Typography component="legend" variant="subtitle2" sx={{ mb: 1 }}>
            {request.client.name} will be able to:
          </Typography>
          <FormGroup>
            {request.scopes.map((s) => (
              <FormControlLabel
                key={s.scope}
                sx={{ alignItems: 'flex-start', mr: 0, '& .MuiCheckbox-root': { pt: 0.5 } }}
                control={
                  <Checkbox
                    checked={s.previouslyGranted || selected.has(s.scope)}
                    disabled={s.previouslyGranted || busy}
                    onChange={() => toggle(s.scope)}
                  />
                }
                label={
                  <Box sx={{ py: 0.75 }}>
                    <Typography component="span" sx={{ display: 'block' }}>
                      {s.label}
                    </Typography>
                    {s.previouslyGranted && (
                      <Typography component="span" variant="body2" color="text.secondary" sx={{ display: 'block' }}>
                        Already allowed
                      </Typography>
                    )}
                  </Box>
                }
              />
            ))}
          </FormGroup>
        </Box>

        <ErrorBanner error={submitError} />

        <Stack direction={{ xs: 'column-reverse', sm: 'row' }} spacing={1.5} sx={{ justifyContent: 'flex-end' }}>
          <Button variant="outlined" size="large" onClick={() => decide(false)} disabled={busy} sx={{ minHeight: 44 }}>
            {submitting === 'deny' ? 'Denying…' : 'Deny'}
          </Button>
          <Button variant="contained" size="large" onClick={() => decide(true)} disabled={busy || !newlySelected} sx={{ minHeight: 44 }}>
            {submitting === 'allow' ? 'Allowing…' : 'Allow'}
          </Button>
        </Stack>
      </Stack>
    </AuthCard>
  );
}
