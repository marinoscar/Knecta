import { useState, type FormEvent } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { Alert, Box, Button, Stack } from '@mui/material';
import { WarningAmber } from '@mui/icons-material';
import { useAuth } from '../contexts/AuthContext';
import { AuthCard } from '../components/auth/AuthCard';
import { PasswordField } from '../components/auth/PasswordField';
import { PasswordRuleChecklist, type PasswordRule } from '../components/auth/PasswordRuleChecklist';
import { LoadingSpinner } from '../components/common/LoadingSpinner';
import { CHANGE_PASSWORD_PATH } from '../components/common/ProtectedRoute';
import { api, ApiError } from '../services/api';
import { UNAVAILABLE_ERROR_MESSAGE, gotNoAnswer, isTemporaryFailure } from '../services/http';
import { changePassword, passwordPolicyDetails } from '../services/passwordAuth';
import {
  DEFAULT_PASSWORD_MIN_LENGTH,
  PASSWORD_MAX_LENGTH,
  type PasswordPolicyFailure,
} from '../types/password-auth';
import { ErrorBanner } from '../ui';
import { takeReturnPath } from '../utils/returnUrl';

export interface PasswordRuleInput {
  newPassword: string;
  confirm: string;
  email: string;
  minLength: number;
  /** The failures of the last `PASSWORD_POLICY` answer for this exact password. */
  serverFailures: PasswordPolicyFailure[];
}

/**
 * The rules of the checklist. Length, email and match are checked live; "not a
 * commonly used password" only the server can check, so it is `pending` until
 * the server refuses the password.
 */
export function buildPasswordRules({ newPassword, confirm, email, minLength, serverFailures }: PasswordRuleInput): PasswordRule[] {
  const tooLong = newPassword.length > PASSWORD_MAX_LENGTH;
  const lengthOk = newPassword.length >= minLength && !tooLong;
  const lengthRefused = serverFailures.includes('too_short') || serverFailures.includes('too_long');
  const sameAsEmail = newPassword.length > 0 && newPassword.trim().toLowerCase() === email.trim().toLowerCase();
  return [
    {
      id: 'length',
      label: tooLong ? `At most ${PASSWORD_MAX_LENGTH} characters` : `At least ${minLength} characters`,
      state: lengthOk ? 'met' : lengthRefused || tooLong ? 'failed' : 'unmet',
    },
    {
      id: 'common',
      label: 'Not a commonly used password',
      state: serverFailures.includes('common') ? 'failed' : 'pending',
    },
    {
      id: 'email',
      label: 'Not the same as your email',
      state: sameAsEmail || serverFailures.includes('same_as_email') ? 'failed' : newPassword ? 'met' : 'unmet',
    },
    {
      id: 'match',
      label: 'Both entries match',
      state: confirm.length > 0 && confirm === newPassword ? 'met' : 'unmet',
    },
  ];
}

/**
 * The forced change (epic #381, mock 04): a user signed in with a password an
 * administrator set must choose their own before anything else.
 * `ProtectedRoute` sends every protected page here until it is done.
 */
export default function ChangePasswordPage() {
  const { user, passwordChangeRequired, logout, refreshUser } = useAuth();
  const navigate = useNavigate();

  const [newPassword, setNewPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [minLength, setMinLength] = useState(DEFAULT_PASSWORD_MIN_LENGTH);
  const [serverFailures, setServerFailures] = useState<PasswordPolicyFailure[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  // Set once the change is saved, so the page does not bounce home while the
  // new session loads.
  const [finishing, setFinishing] = useState(false);
  // The change is saved, but Knecta did not answer when the session was renewed.
  const [finishError, setFinishError] = useState<string | null>(null);

  if (finishError) {
    return (
      <AuthCard title="Your password was changed">
        <ErrorBanner error={finishError} onRetry={() => void finish()} />
      </AuthCard>
    );
  }
  if (finishing) return <LoadingSpinner fullScreen />;
  if (!user) return <Navigate to="/login" replace />;
  if (!passwordChangeRequired) return <Navigate to="/" replace />;

  const rules = buildPasswordRules({ newPassword, confirm, email: user.email, minLength, serverFailures });
  const ready = rules.every((r) => r.state === 'met' || r.state === 'pending');

  /** After the change is saved: a new session, then the page the person came for. */
  async function finish() {
    setFinishing(true);
    setFinishError(null);
    try {
      // A new access token without the "must change" claim, then the user.
      const refreshed = await api.refreshToken();
      if (!refreshed) throw new Error('refresh failed');
      await refreshUser();
    } catch (err) {
      if (isTemporaryFailure(err)) {
        setFinishError((err as ApiError).message);
        return;
      }
      // The password is changed but the session could not continue: sign in again.
      await logout('/login?passwordChanged=1');
      return;
    }
    const next = takeReturnPath();
    navigate(next === CHANGE_PASSWORD_PATH ? '/' : next, { replace: true });
  }

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!ready || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      // The user has just signed in with the temporary password; the server
      // accepts the change without it within the fresh-session window.
      await changePassword({ newPassword });
    } catch (err) {
      const policy = passwordPolicyDetails(err);
      if (policy) {
        if (policy.minLength) setMinLength(policy.minLength);
        setServerFailures(policy.failures);
        setError('This password does not meet the rules below. Choose another one.');
      } else if (err instanceof ApiError && err.code === 'REAUTH_REQUIRED') {
        setError('Your sign-in is too old to change the password here. Sign out and sign in again.');
      } else if (gotNoAnswer(err)) {
        // The change may have been stored before the answer was lost
        const why = err instanceof ApiError ? err.message : UNAVAILABLE_ERROR_MESSAGE;
        setError(`${why} Your password may already be changed: sign out and try the new one first.`);
      } else {
        setError('The password could not be changed. Try again.');
      }
      setSubmitting(false);
      return;
    }

    await finish();
  };

  return (
    <AuthCard title="Choose a new password" subtitle={`Signed in as ${user.email}`}>
      <Alert severity="warning" role="note" icon={<WarningAmber />} sx={{ mb: 3 }}>
        An administrator set your password. Choose your own before you continue.
      </Alert>
      {error && (
        <Alert severity="error" role="alert" sx={{ mb: 3 }}>
          {error}
        </Alert>
      )}
      <Box component="form" noValidate onSubmit={handleSubmit} aria-label="Choose a new password">
        {/* For password managers: the account the new password belongs to. */}
        <input type="email" name="username" autoComplete="username" value={user.email} readOnly hidden />
        <Stack spacing={2.5}>
          <PasswordField
            label="New password"
            name="new-password"
            autoComplete="new-password"
            fullWidth
            value={newPassword}
            onChange={(e) => {
              setNewPassword(e.target.value);
              setServerFailures([]);
            }}
          />
          <PasswordField
            label="Confirm password"
            name="confirm-password"
            autoComplete="new-password"
            fullWidth
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
          />
          <PasswordRuleChecklist rules={rules} />
          <Button
            type="submit"
            variant="contained"
            size="large"
            fullWidth
            disabled={!ready || submitting}
            sx={{ minHeight: 48 }}
          >
            {submitting ? 'Saving…' : 'Save and continue'}
          </Button>
        </Stack>
      </Box>
      <Box sx={{ textAlign: 'center', mt: 2 }}>
        <Button variant="text" onClick={() => logout()} sx={{ minHeight: 44 }}>
          Sign out
        </Button>
      </Box>
    </AuthCard>
  );
}
