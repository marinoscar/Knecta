import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link as RouterLink, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { Alert, Box, Button, Divider, Link, Stack, TextField, Typography } from '@mui/material';
import { CheckCircle, Lock, WarningAmber } from '@mui/icons-material';
import { useAuth } from '../contexts/AuthContext';
import { OAuthButton } from '../components/auth/OAuthButton';
import { AuthCard } from '../components/auth/AuthCard';
import { PasswordField } from '../components/auth/PasswordField';
import { LoadingSpinner } from '../components/common/LoadingSpinner';
import { CHANGE_PASSWORD_PATH } from '../components/common/ProtectedRoute';
import { ApiError } from '../services/api';
import { lockedRetryAfterSeconds, lockoutMinutes } from '../services/passwordAuth';
import { AUTH_RETURN_URL_KEY, peekReturnPath, safeReturnPath, storeReturnPath } from '../utils/returnUrl';

interface LocationState {
  from?: { pathname: string; search: string };
  passwordChanged?: boolean;
}

/** The one message for every refused sign-in, so nobody learns which emails exist. */
export const INVALID_CREDENTIALS_MESSAGE = 'The email or password is not correct.';

type Banner =
  | { kind: 'invalid' }
  | { kind: 'locked'; minutes: number }
  | { kind: 'rate_limited' }
  | { kind: 'refused'; message: string }
  | { kind: 'failed' };

export default function LoginPage() {
  const {
    isAuthenticated,
    isLoading,
    providers,
    providersLoaded,
    passwordEnabled,
    passwordChangeRequired,
    login,
    loginWithPassword,
  } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();

  // Get the return URL from location state (set by ProtectedRoute), else the
  // path stored for the round trip. Only a same-origin path is followed.
  const state = location.state as LocationState | null;
  const returnUrl =
    (state?.from ? safeReturnPath(`${state.from.pathname}${state.from.search || ''}`) : null) ??
    peekReturnPath() ??
    '/';

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [banner, setBanner] = useState<Banner | null>(null);
  const [locked, setLocked] = useState(false);
  const [emailMissing, setEmailMissing] = useState(false);
  const [passwordMissing, setPasswordMissing] = useState(false);
  const [showChanged, setShowChanged] = useState(
    searchParams.get('passwordChanged') === '1' || state?.passwordChanged === true,
  );
  const unlockTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    if (unlockTimer.current) clearTimeout(unlockTimer.current);
  }, []);

  // Redirect if already authenticated (or just signed in with a password).
  useEffect(() => {
    if (!isAuthenticated || isLoading) return;
    if (passwordChangeRequired) {
      // A temporary password: choose a new one first, then continue to the return path.
      storeReturnPath(returnUrl);
      navigate(CHANGE_PASSWORD_PATH, { replace: true });
      return;
    }
    sessionStorage.removeItem(AUTH_RETURN_URL_KEY);
    navigate(returnUrl, { replace: true });
  }, [isAuthenticated, isLoading, passwordChangeRequired, navigate, returnUrl]);

  const clearLock = () => {
    if (unlockTimer.current) clearTimeout(unlockTimer.current);
    unlockTimer.current = null;
    setLocked(false);
    setBanner((b) => (b?.kind === 'locked' ? null : b));
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (locked || submitting) return;
    const trimmed = email.trim();
    setEmailMissing(!trimmed);
    setPasswordMissing(!password);
    if (!trimmed || !password) return;

    setSubmitting(true);
    setBanner(null);
    setShowChanged(false);
    try {
      await loginWithPassword(trimmed, password);
      // The redirect effect takes over once the user is loaded.
    } catch (err) {
      const wait = lockedRetryAfterSeconds(err);
      if (wait !== null) {
        setBanner({ kind: 'locked', minutes: lockoutMinutes(wait) });
        setLocked(true);
        if (unlockTimer.current) clearTimeout(unlockTimer.current);
        unlockTimer.current = setTimeout(clearLock, wait * 1000);
      } else if (err instanceof ApiError && err.status === 401) {
        setBanner({ kind: 'invalid' });
      } else if (err instanceof ApiError && err.status === 429) {
        setBanner({ kind: 'rate_limited' });
      } else if (err instanceof ApiError && err.status === 400) {
        // The request did not validate: says which field, nothing about the account
        setBanner({ kind: 'refused', message: err.message });
      } else {
        setBanner({ kind: 'failed' });
      }
    } finally {
      setSubmitting(false);
    }
  };

  if (isLoading) {
    return <LoadingSpinner fullScreen />;
  }

  const hasSso = providers.length > 0;
  const invalid = banner?.kind === 'invalid';

  return (
    <AuthCard title="Welcome" subtitle="Sign in to continue">
      {showChanged && !banner && (
        <Alert severity="success" role="status" icon={<CheckCircle />} sx={{ mb: 3 }}>
          Your password was changed. Sign in with the new one.
        </Alert>
      )}
      {banner?.kind === 'invalid' && (
        <Alert severity="error" role="alert" icon={<WarningAmber />} sx={{ mb: 3 }}>
          {INVALID_CREDENTIALS_MESSAGE}
        </Alert>
      )}
      {banner?.kind === 'locked' && (
        <Alert severity="warning" role="alert" icon={<Lock />} sx={{ mb: 3 }}>
          <strong>Too many attempts.</strong> Try again in {banner.minutes}{' '}
          {banner.minutes === 1 ? 'minute' : 'minutes'}, or ask an administrator.
        </Alert>
      )}
      {banner?.kind === 'rate_limited' && (
        <Alert severity="warning" role="alert" sx={{ mb: 3 }}>
          Too many sign-in attempts from this network. Wait a minute and try again.
        </Alert>
      )}
      {banner?.kind === 'refused' && (
        <Alert severity="error" role="alert" sx={{ mb: 3 }}>
          {banner.message}
        </Alert>
      )}
      {banner?.kind === 'failed' && (
        <Alert severity="error" role="alert" sx={{ mb: 3 }}>
          Sign-in could not be completed. Check your connection and try again.
        </Alert>
      )}

      {/* Email and password (only when the deployment switches it on) */}
      {passwordEnabled && (
        <Box component="form" noValidate onSubmit={handleSubmit} aria-label="Sign in with email and password">
          <Stack spacing={2.5}>
            <TextField
              label="Email"
              type="email"
              name="email"
              autoComplete="username"
              inputMode="email"
              fullWidth
              value={email}
              error={invalid || emailMissing}
              helperText={emailMissing ? 'Enter your email.' : undefined}
              onChange={(e) => {
                setEmail(e.target.value);
                setEmailMissing(false);
                // The lock is per account: another email may sign in.
                if (locked) clearLock();
              }}
            />
            <PasswordField
              label="Password"
              name="password"
              autoComplete="current-password"
              placeholder="Password"
              fullWidth
              value={password}
              error={invalid || passwordMissing}
              helperText={passwordMissing ? 'Enter your password.' : undefined}
              onChange={(e) => {
                setPassword(e.target.value);
                setPasswordMissing(false);
              }}
            />
          </Stack>
          <Box sx={{ display: 'flex', justifyContent: 'flex-end', mt: 0.5, mb: 2 }}>
            <Link
              component={RouterLink}
              to="/forgot-password"
              variant="body2"
              sx={{ minHeight: 44, display: 'inline-flex', alignItems: 'center' }}
            >
              Forgot password?
            </Link>
          </Box>
          <Button
            type="submit"
            variant="contained"
            size="large"
            fullWidth
            disabled={locked || submitting}
            sx={{ minHeight: 48 }}
          >
            {submitting ? 'Signing in…' : 'Sign in'}
          </Button>
        </Box>
      )}

      {/* Single sign-on (only the providers the deployment switches on) */}
      {hasSso && (
        <>
          <Divider sx={passwordEnabled ? { my: 3 } : { mb: 3 }}>
            <Typography variant="body2" color="text.secondary">
              {passwordEnabled ? 'or continue with' : 'Sign in with'}
            </Typography>
          </Divider>
          <Stack spacing={2}>
            {providers.map((provider) => (
              <OAuthButton
                key={provider.name}
                provider={provider.name}
                onClick={() => login(provider.name)}
              />
            ))}
          </Stack>
        </>
      )}

      {!hasSso && !passwordEnabled && providersLoaded && (
        <Typography color="text.secondary" textAlign="center">
          No authentication providers configured
        </Typography>
      )}

      {/* Footer */}
      <Box sx={{ mt: 4, textAlign: 'center' }}>
        <Typography variant="caption" color="text.secondary">
          By signing in, you agree to our Terms of Service and Privacy Policy
        </Typography>
      </Box>
    </AuthCard>
  );
}
