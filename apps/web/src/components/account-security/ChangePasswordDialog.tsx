// Change password (mock 06), or set a first one when the account has none:
// the current password (left out when there is none), the new one twice, and
// the live checklist. The person stays signed in here; every other session is
// signed out by the API. The entries live in this component's state only and
// are cleared whenever the dialog closes.
import VisibilityIcon from '@mui/icons-material/Visibility';
import VisibilityOffIcon from '@mui/icons-material/VisibilityOff';
import {
  Alert,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  IconButton,
  InputAdornment,
  Stack,
  TextField,
} from '@mui/material';
import { useEffect, useId, useState, type FormEvent } from 'react';

import { changePassword } from '../../services/accountSecurity';
import { hasErrorCode } from '../../services/errorCodes';
import { PASSWORD_POLICY_DEFAULTS, type PasswordPolicyFailure } from '../../types/account-security';
import { useBreakpoint } from '../../ui';
import { PasswordChecklist, StrengthBar } from './PasswordChecklist';
import { passwordAcceptable, passwordChecks, policyFailure, policyMessage } from './passwordChecks';

export interface ChangePasswordDialogProps {
  open: boolean;
  /** False when the account has no password yet: the dialog sets a first one. */
  hasPassword: boolean;
  email: string;
  onClose: () => void;
  onChanged: () => void;
}

function SecretField({
  label,
  value,
  onChange,
  autoComplete,
  error,
  helperText,
  autoFocus,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  autoComplete: string;
  error?: boolean;
  helperText?: string;
  autoFocus?: boolean;
}) {
  const [shown, setShown] = useState(false);
  return (
    <TextField
      label={label}
      type={shown ? 'text' : 'password'}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      autoComplete={autoComplete}
      autoFocus={autoFocus}
      error={error}
      helperText={helperText}
      fullWidth
      inputProps={{ spellCheck: false, autoCapitalize: 'off' }}
      InputProps={{
        endAdornment: (
          <InputAdornment position="end">
            <IconButton
              aria-label={shown ? `Hide ${label.toLowerCase()}` : `Show ${label.toLowerCase()}`}
              onClick={() => setShown((s) => !s)}
              edge="end"
              sx={{ width: 44, height: 44 }}
            >
              {shown ? <VisibilityOffIcon /> : <VisibilityIcon />}
            </IconButton>
          </InputAdornment>
        ),
      }}
    />
  );
}

export function ChangePasswordDialog({ open, hasPassword, email, onClose, onChanged }: ChangePasswordDialogProps) {
  const { isPhone } = useBreakpoint();
  const titleId = useId();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [currentError, setCurrentError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [minLength, setMinLength] = useState(PASSWORD_POLICY_DEFAULTS.minLength);
  // What the server said, and about which value: it stops applying once the value changes.
  const [refused, setRefused] = useState<{ value: string; failures: PasswordPolicyFailure[] } | null>(null);
  const [saving, setSaving] = useState(false);

  // Nothing typed outlives the dialog.
  useEffect(() => {
    if (!open) {
      setCurrent('');
      setNext('');
      setConfirm('');
      setCurrentError(null);
      setError(null);
      setRefused(null);
      setSaving(false);
    }
  }, [open]);

  const checks = passwordChecks({
    password: next,
    minLength,
    email,
    confirm,
    serverFailures: refused?.value === next ? refused.failures : [],
  });
  const canSubmit = !saving && (!hasPassword || current.length > 0) && passwordAcceptable(checks);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    setSaving(true);
    setError(null);
    setCurrentError(null);
    try {
      await changePassword(hasPassword ? { currentPassword: current, newPassword: next } : { newPassword: next });
      onChanged();
    } catch (err) {
      const policy = policyFailure(err);
      if (policy) {
        setMinLength(policy.minLength);
        setRefused({ value: next, failures: policy.failures });
        setError(policyMessage(policy));
      } else if (hasErrorCode(err, 'INVALID_CURRENT_PASSWORD')) {
        setCurrentError('The current password is not correct.');
      } else if (hasErrorCode(err, 'REAUTH_REQUIRED')) {
        setError('For your security, sign out and sign in again, then set your password within 10 minutes.');
      } else {
        setError(err instanceof Error && err.message ? err.message : "Couldn't change the password.");
      }
    } finally {
      setSaving(false);
    }
  };

  const title = hasPassword ? 'Change password' : 'Set a password';
  return (
    <Dialog open={open} onClose={saving ? undefined : onClose} fullWidth maxWidth="sm" fullScreen={isPhone} aria-labelledby={titleId}>
      <form onSubmit={submit} noValidate>
        <DialogTitle id={titleId}>{title}</DialogTitle>
        <DialogContent>
          <DialogContentText sx={{ mb: 2 }}>
            {hasPassword
              ? 'You stay signed in here. Every other device is signed out.'
              : 'Sign in with your email and this password from now on. You stay signed in here; every other device is signed out.'}
          </DialogContentText>
          {error && (
            <Alert severity="error" sx={{ mb: 2 }}>
              {error}
            </Alert>
          )}
          {/* A hidden user name lets a password manager file the new password under the right account. */}
          <input type="email" name="username" autoComplete="username" value={email} readOnly hidden />
          <Stack spacing={2.5} sx={{ pt: 1 }}>
            {hasPassword && (
              <SecretField
                label="Current password"
                value={current}
                onChange={(v) => {
                  setCurrent(v);
                  setCurrentError(null);
                }}
                autoComplete="current-password"
                error={currentError !== null}
                helperText={currentError ?? undefined}
                autoFocus
              />
            )}
            <div>
              <SecretField label="New password" value={next} onChange={setNext} autoComplete="new-password" autoFocus={!hasPassword} />
              <StrengthBar password={next} minLength={minLength} />
            </div>
            <SecretField label="Confirm new password" value={confirm} onChange={setConfirm} autoComplete="new-password" />
          </Stack>
          <PasswordChecklist checks={checks} />
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2, flexDirection: { xs: 'column-reverse', sm: 'row' }, gap: 1 }}>
          <Button onClick={onClose} disabled={saving} fullWidth={isPhone} sx={{ minHeight: 44 }}>
            Cancel
          </Button>
          <Button type="submit" variant="contained" disabled={!canSubmit} fullWidth={isPhone} sx={{ minHeight: 44, ml: { xs: '0 !important', sm: 1 } }}>
            {saving ? 'Saving…' : title}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}
