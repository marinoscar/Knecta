// Set a new password for someone (mock 09), typically a locked-out user: the
// account is unlocked and the user is signed out of every device. "Require a
// new password at next sign-in" is on by default. The password lives in this
// dialog's state only and is cleared on close.
import {
  Alert,
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  Switch,
  Typography,
} from '@mui/material';
import { useEffect, useId, useState, type FormEvent } from 'react';

import { AdminPasswordField, PASSWORD_SHOWN_ONCE } from '../../account-security/AdminPasswordField';
import { passwordAcceptable, passwordChecks, policyFailure, policyMessage } from '../../account-security/passwordChecks';
import { firstName } from '../../account-security/signInLabels';
import { setUserPassword } from '../../../services/adminAuth';
import { hasErrorCode } from '../../../services/errorCodes';
import type { UserListItem } from '../../../types';
import type { PasswordPolicyFailure } from '../../../types/account-security';
import { useBreakpoint } from '../../../ui';

export interface SetPasswordDialogProps {
  /** The user; null closes the dialog. */
  user: UserListItem | null;
  minLength: number;
  onClose: () => void;
  onDone: (message: string) => void;
}

export function userName(user: UserListItem): string {
  return user.displayName || user.providerDisplayName || user.email;
}

export function roleLabel(roles: string[]): string {
  const role = roles[0] ?? 'viewer';
  return role.charAt(0).toUpperCase() + role.slice(1);
}

export function SetPasswordDialog({ user, minLength: policyMinLength, onClose, onDone }: SetPasswordDialogProps) {
  const { isPhone } = useBreakpoint();
  const titleId = useId();
  const open = user !== null;
  const [password, setPassword] = useState('');
  const [mustChange, setMustChange] = useState(true);
  const [minLength, setMinLength] = useState(policyMinLength);
  const [refused, setRefused] = useState<{ value: string; failures: PasswordPolicyFailure[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setPassword('');
    setRefused(null);
    setError(null);
    setSaving(false);
    if (open) {
      setMustChange(true);
      setMinLength(policyMinLength);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, user?.id]);

  if (!user) return <Dialog open={false} />;

  const checks = passwordChecks({ password, minLength, email: user.email, serverFailures: refused?.value === password ? refused.failures : [] });
  const canSubmit = !saving && passwordAcceptable(checks);
  const name = userName(user);
  const first = firstName(user.displayName || user.providerDisplayName, user.email);
  const locked = user.passwordStatus === 'locked';

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    setSaving(true);
    setError(null);
    try {
      await setUserPassword(user.id, { password, mustChange });
      onDone(`New password set for ${name}`);
    } catch (err) {
      const policy = policyFailure(err);
      if (policy) {
        setMinLength(policy.minLength);
        setRefused({ value: password, failures: policy.failures });
        setError(policyMessage(policy));
      } else if (hasErrorCode(err, 'USE_CHANGE_PASSWORD')) {
        setError('To change your own password, use Settings, Sign-in and security.');
      } else {
        setError(err instanceof Error && err.message ? err.message : "Couldn't set the password.");
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onClose={saving ? undefined : onClose} fullWidth maxWidth="sm" fullScreen={isPhone} aria-labelledby={titleId}>
      <form onSubmit={submit} noValidate>
        <DialogTitle id={titleId} sx={{ overflowWrap: 'anywhere' }}>
          Set a new password for {name}
        </DialogTitle>
        <DialogContent>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 2.5, overflowWrap: 'anywhere' }}>
            {[user.email, roleLabel(user.roles), locked ? 'locked after failed attempts' : null].filter(Boolean).join(' · ')}
          </Typography>
          {error && (
            <Alert severity="error" sx={{ mb: 2 }}>
              {error}
            </Alert>
          )}
          <Box sx={{ pt: 1 }}>
            <AdminPasswordField
              value={password}
              onChange={setPassword}
              minLength={minLength}
              email={user.email}
              serverFailures={refused?.value === password ? refused.failures : []}
              disabled={saving}
            />
          </Box>
          <FormControlLabel
            sx={{ alignItems: 'flex-start', ml: 0, mt: 2 }}
            control={<Switch checked={mustChange} onChange={(e) => setMustChange(e.target.checked)} sx={{ mt: -0.5 }} />}
            label={
              <Box>
                <Typography sx={{ fontWeight: 600 }}>Require a new password at next sign-in</Typography>
                <Typography variant="body2" color="text.secondary">
                  The user must choose their own password before they can do anything else.
                </Typography>
              </Box>
            }
          />
          <Box component="ul" sx={{ typography: 'body2', color: 'text.secondary', pl: 2.5, my: 2 }}>
            {locked && <li>The account is unlocked.</li>}
            <li>{first} is signed out of every device.</li>
          </Box>
          <Alert severity="info">
            <strong>You see this password only now.</strong> {PASSWORD_SHOWN_ONCE}
          </Alert>
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2, flexDirection: { xs: 'column-reverse', sm: 'row' }, gap: 1 }}>
          <Button onClick={onClose} disabled={saving} fullWidth={isPhone} sx={{ minHeight: 44 }}>
            Cancel
          </Button>
          <Button type="submit" variant="contained" disabled={!canSubmit} fullWidth={isPhone} sx={{ minHeight: 44, ml: { xs: '0 !important', sm: 1 } }}>
            {saving ? 'Saving…' : 'Set password'}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}
