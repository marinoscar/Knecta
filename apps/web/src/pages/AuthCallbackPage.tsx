import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Box, Typography, CircularProgress, Alert, Button } from '@mui/material';
import { api } from '../services/api';
import { useAuth } from '../contexts/AuthContext';
import { AuthCard } from '../components/auth/AuthCard';
import { takeReturnPath } from '../utils/returnUrl';

interface RefusedSignIn {
  title: string;
  message: string;
  severity: 'error' | 'warning' | 'info';
}

/**
 * The fixed codes the API sends when a Google or Microsoft sign-in is refused.
 * A `Map`, because the code comes from the address: a name such as
 * `constructor` must not match anything. Any other text is shown as it is.
 */
const REFUSED_SIGN_INS: ReadonlyMap<string, RefusedSignIn> = new Map<string, RefusedSignIn>([
  [
    'sign_in_cancelled',
    {
      title: 'Sign-in cancelled',
      message: 'You cancelled the sign-in. Return to login when you want to try again.',
      severity: 'info',
    },
  ],
  [
    'sign_in_expired',
    {
      title: 'Sign-in expired',
      message:
        'The sign-in took too long or was not started in this browser. Return to login and sign in again.',
      severity: 'warning',
    },
  ],
  [
    'authentication_failed',
    {
      title: 'Sign-in failed',
      message:
        'Sign-in could not be completed. Return to login and try again. If it keeps failing, contact your system administrator.',
      severity: 'error',
    },
  ],
]);

export default function AuthCallbackPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const { refreshUser } = useAuth();
  const [error, setError] = useState<string | null>(null);
  const handled = useRef(false);

  useEffect(() => {
    // Once per sign-in: removing the fragment below changes the location, and
    // StrictMode runs effects twice. Neither may handle the callback again.
    if (handled.current) return;
    handled.current = true;

    // The API sends the access token in the fragment, which a browser never
    // sends to a server; a token in the query is not read.
    const token = new URLSearchParams(location.hash.slice(1)).get('token');
    const errorParam = new URLSearchParams(location.search).get('error');

    // Take the token out of the address, the history entry and the router's
    // location before anything else, whatever the outcome of the sign-in.
    if (location.hash) {
      navigate({ pathname: location.pathname, search: location.search }, { replace: true });
    }

    const handleCallback = async () => {
      if (errorParam) {
        setError(errorParam);
        return;
      }

      if (!token) {
        setError('No authentication token received');
        return;
      }

      try {
        // Store the access token
        api.setAccessToken(token);

        // Fetch user data
        await refreshUser();

        // Get the return path and clear it: only a same-origin path (one
        // leading `/`, never `//` or `/\`) is followed, anything else goes home.
        const returnUrl = takeReturnPath();

        // Navigate to return URL
        navigate(returnUrl, { replace: true });
      } catch (err) {
        setError('Failed to complete authentication');
        api.setAccessToken(null);
      }
    };

    handleCallback();
  }, [location, navigate, refreshUser]);

  if (error) {
    const isNotAuthorized = error.toLowerCase().includes('not authorized');
    const { title, message, severity } = REFUSED_SIGN_INS.get(error) ?? {
      title: 'Sign-in failed',
      message: error,
      severity: 'error' as const,
    };

    return (
      <AuthCard title={title}>
        <Alert severity={severity} sx={{ mb: 3, overflowWrap: 'anywhere' }}>
          <Typography variant="body1" gutterBottom>
            {message}
          </Typography>
          {isNotAuthorized && (
            <Typography variant="body2" sx={{ mt: 1 }}>
              If you believe this is an error, please contact your system
              administrator.
            </Typography>
          )}
        </Alert>
        <Button component="a" href="/login" variant="contained" fullWidth size="large" sx={{ minHeight: 44 }}>
          Return to login
        </Button>
      </AuthCard>
    );
  }

  return (
    <AuthCard>
      <Box
        role="status"
        sx={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2, py: 2 }}
      >
        <CircularProgress />
        <Typography>Completing authentication...</Typography>
      </Box>
    </AuthCard>
  );
}
