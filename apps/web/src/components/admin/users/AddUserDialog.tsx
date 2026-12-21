// Add user (mock 08): "How will this person sign in?" Single sign-on invites
// the email with a role (allowlisted, no password); Email and password creates
// the user with a password the administrator types or generates. Each choice is
// offered only when its method is on; with one method on there is no choice.
// The password lives in this dialog's state only and is cleared on close.
import {
  Alert,
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  Divider,
  FormControlLabel,
  MenuItem,
  Stack,
  Switch,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
} from '@mui/material';
import { useEffect, useId, useState, type FormEvent } from 'react';

import { AdminPasswordField, PASSWORD_SHOWN_ONCE } from '../../account-security/AdminPasswordField';
import { passwordAcceptable, passwordChecks, policyFailure, policyMessage } from '../../account-security/passwordChecks';
import { MethodIcon, methodLabel, ssoList } from '../../account-security/signInLabels';
import { createPasswordUser, inviteUser } from '../../../services/adminAuth';
import { hasErrorCode } from '../../../services/errorCodes';
import type { AssignableRole, PasswordPolicyFailure, SignInMethods, SsoProvider } from '../../../types/account-security';
import { StatusChip, useBreakpoint } from '../../../ui';

type Mode = 'sso' | 'password';

const ROLES: Array<{ value: AssignableRole; label: string }> = [
  { value: 'viewer', label: 'Viewer' },
  { value: 'contributor', label: 'Contributor' },
  { value: 'admin', label: 'Admin' },
];

const ALL_SSO: SsoProvider[] = ['google', 'microsoft'];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export interface AddUserDialogProps {
  open: boolean;
  methods: SignInMethods;
  /** The policy's minimum length (system settings `auth.password.minLength`). */
  minLength: number;
  onClose: () => void;
  /** After a user was added or invited: the success message. */
  onAdded: (message: string) => void;
}

function defaultMode(methods: SignInMethods): Mode {
  return methods.sso.length > 0 ? 'sso' : 'password';
}

export function AddUserDialog({ open, methods, minLength: policyMinLength, onClose, onAdded }: AddUserDialogProps) {
  const { isPhone } = useBreakpoint();
  const titleId = useId();
  const [mode, setMode] = useState<Mode>(defaultMode(methods));
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<AssignableRole>('contributor');
  const [password, setPassword] = useState('');
  const [mustChange, setMustChange] = useState(true);
  const [minLength, setMinLength] = useState(policyMinLength);
  const [refused, setRefused] = useState<{ value: string; failures: PasswordPolicyFailure[] } | null>(null);
  const [emailError, setEmailError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const both = methods.password && methods.sso.length > 0;

  // Fresh on every open; nothing typed (above all the password) outlives the dialog.
  useEffect(() => {
    if (!open) {
      setPassword('');
      setRefused(null);
      setError(null);
      setEmailError(null);
      setSaving(false);
      return;
    }
    setMode(defaultMode(methods));
    setEmail('');
    setRole('contributor');
    setPassword('');
    setMustChange(true);
    setMinLength(policyMinLength);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const trimmed = email.trim();
  const emailValid = EMAIL_RE.test(trimmed);
  const checks = passwordChecks({ password, minLength, email: trimmed, serverFailures: refused?.value === password ? refused.failures : [] });
  const canSubmit = !saving && emailValid && (mode === 'sso' || passwordAcceptable(checks));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    setSaving(true);
    setError(null);
    setEmailError(null);
    try {
      if (mode === 'sso') {
        await inviteUser({ email: trimmed, role });
        onAdded(`Invited ${trimmed}`);
      } else {
        await createPasswordUser({ email: trimmed, role, password, mustChange });
        onAdded(`Added ${trimmed}`);
      }
    } catch (err) {
      const policy = policyFailure(err);
      if (policy) {
        setMinLength(policy.minLength);
        setRefused({ value: password, failures: policy.failures });
        setError(policyMessage(policy));
      } else if (hasErrorCode(err, 'USER_EXISTS')) {
        setEmailError('A user or an invitation with this email already exists.');
      } else {
        setError(err instanceof Error && err.message ? err.message : "Couldn't add the user.");
      }
    } finally {
      setSaving(false);
    }
  };

  const nobody = !methods.password && methods.sso.length === 0;
  return (
    <Dialog open={open} onClose={saving ? undefined : onClose} fullWidth maxWidth="sm" fullScreen={isPhone} aria-labelledby={titleId}>
      <form onSubmit={submit} noValidate>
        <DialogTitle id={titleId}>Add user</DialogTitle>
        <DialogContent>
          <DialogContentText sx={{ mb: 2 }}>The email is the user name. It is added to the allowlist.</DialogContentText>
          {error && (
            <Alert severity="error" sx={{ mb: 2 }}>
              {error}
            </Alert>
          )}
          {nobody && <Alert severity="warning">No sign-in method is on, so nobody can be added.</Alert>}

          {both && (
            <Box sx={{ mb: 2.5 }}>
              <Typography variant="overline" component="p" id={`${titleId}-how`} color="text.secondary">
                How will this person sign in?
              </Typography>
              <ToggleButtonGroup
                exclusive
                fullWidth
                color="primary"
                value={mode}
                onChange={(_, value: Mode | null) => value && setMode(value)}
                aria-labelledby={`${titleId}-how`}
              >
                <ToggleButton value="sso" sx={{ minHeight: 44, textTransform: 'none' }}>
                  Single sign-on
                </ToggleButton>
                <ToggleButton value="password" sx={{ minHeight: 44, textTransform: 'none' }}>
                  Email and password
                </ToggleButton>
              </ToggleButtonGroup>
            </Box>
          )}

          {!nobody && (
            <Stack spacing={2.5} sx={{ pt: both ? 0 : 1 }}>
              <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
                <TextField
                  label="Email"
                  type="email"
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value);
                    setEmailError(null);
                  }}
                  error={emailError !== null || (trimmed.length > 0 && !emailValid)}
                  helperText={emailError ?? (trimmed.length > 0 && !emailValid ? 'Enter an email address' : undefined)}
                  autoComplete="off"
                  autoFocus
                  fullWidth
                />
                <TextField select label="Role" value={role} onChange={(e) => setRole(e.target.value as AssignableRole)} fullWidth>
                  {ROLES.map((r) => (
                    <MenuItem key={r.value} value={r.value}>
                      {r.label}
                    </MenuItem>
                  ))}
                </TextField>
              </Stack>

              {mode === 'sso' ? (
                <>
                  <Stack divider={<Divider flexItem />} spacing={1.5} aria-label="Single sign-on providers">
                    {ALL_SSO.map((provider) => {
                      const on = methods.sso.includes(provider);
                      return (
                        <Box key={provider} sx={{ display: 'flex', alignItems: 'center', gap: 1.5 }}>
                          <MethodIcon method={provider} sx={{ color: on ? 'text.primary' : 'text.disabled' }} />
                          <Box sx={{ flexGrow: 1, minWidth: 0 }}>
                            <Typography sx={{ fontWeight: 600 }}>{methodLabel(provider)}</Typography>
                            <Typography variant="body2" color="text.secondary">
                              {on ? 'On for this deployment' : 'Not configured'}
                            </Typography>
                          </Box>
                          {on ? <StatusChip status="active" label="Can sign in" /> : <StatusChip status="draft" label="Off" />}
                        </Box>
                      );
                    })}
                  </Stack>
                  <Alert severity="info">
                    <strong>No password is created.</strong> This person signs in with a {ssoList(methods.sso)} account that has this email,
                    and gets the role above the first time. Share the address of this Knecta with them.
                  </Alert>
                </>
              ) : (
                <>
                  <AdminPasswordField
                    value={password}
                    onChange={setPassword}
                    minLength={minLength}
                    email={trimmed}
                    serverFailures={refused?.value === password ? refused.failures : []}
                    disabled={saving}
                  />
                  <FormControlLabel
                    sx={{ alignItems: 'flex-start', ml: 0 }}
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
                  <Alert severity="info">
                    <strong>You see this password only now.</strong> {PASSWORD_SHOWN_ONCE}
                  </Alert>
                </>
              )}
            </Stack>
          )}
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2, flexDirection: { xs: 'column-reverse', sm: 'row' }, gap: 1 }}>
          <Button onClick={onClose} disabled={saving} fullWidth={isPhone} sx={{ minHeight: 44 }}>
            Cancel
          </Button>
          <Button type="submit" variant="contained" disabled={!canSubmit || nobody} fullWidth={isPhone} sx={{ minHeight: 44, ml: { xs: '0 !important', sm: 1 } }}>
            {saving ? 'Saving…' : mode === 'sso' ? 'Invite' : 'Add user'}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}
