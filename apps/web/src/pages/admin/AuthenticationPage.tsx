// `/admin/settings/authentication` (mock 10, issues #391 and #477): the
// sign-in methods this deployment offers, the user counts, the first
// administrator, the password rules (system settings `auth.password`) and the
// fixed "How passwords are protected" panel. Single sign-on providers show the
// environment variable that switches them; email and password has a switch
// that only the first administrator (the super administrator) can use, and
// that stays on while no single sign-on provider is configured. Viewing needs
// `system_settings:read`; saving the rules needs `system_settings:write`. The
// password parts show only while password sign-in is on.
import CheckCircleIcon from '@mui/icons-material/CheckCircle';
import { Box, Divider, Paper, Stack, Switch, Typography } from '@mui/material';
import { useCallback, useEffect, useState, type ReactNode } from 'react';

import { MethodIcon, methodLabel } from '../../components/account-security/signInLabels';
import { PasswordRulesForm } from '../../components/admin/PasswordRulesForm';
import { SettingsPage } from '../../components/settings/SettingsPage';
import { settingsCard } from '../../components/settings/registry';
import { useSaveFeedback } from '../../components/settings/useSaveFeedback';
import { ADMIN_SECTIONS } from '../../config/adminSections';
import { useAuth } from '../../contexts/AuthContext';
import { usePermissions } from '../../hooks/usePermissions';
import { useSignInMethods } from '../../hooks/useSignInMethods';
import { useSystemSettings } from '../../hooks/useSystemSettings';
import { getAuthStatus, setPasswordSignIn } from '../../services/adminAuth';
import { ApiError } from '../../services/api';
import type { AdminAuthStatus, PasswordPolicySettings } from '../../types/account-security';
import { CardSkeleton, ErrorBanner, StatusChip, useConfirm } from '../../ui';
import { ADMIN_BACK } from './AdminSettingsPage';

const PATH = '/admin/settings/authentication';

const PROTECTIONS = [
  {
    title: 'Hashed with Argon2id and a unique random salt per password',
    body: 'Knecta cannot read a password back, and two users with the same password have different hashes.',
  },
  {
    title: 'Never shown, logged or sent',
    body: 'A password an administrator sets is visible once, in the dialog that creates it. No email is involved.',
  },
  {
    title: 'Guessing is slowed down',
    body: 'Accounts lock after repeated failures, and sign-in attempts are rate limited per address.',
  },
];

function Section({ title, intro, children }: { title: string; intro: string; children: ReactNode }) {
  return (
    <Paper variant="outlined" component="section" aria-label={title} sx={{ p: { xs: 2, sm: 3 }, minWidth: 0 }}>
      <Typography variant="h6" component="h2">
        {title}
      </Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5, mb: 2 }}>
        {intro}
      </Typography>
      {children}
    </Paper>
  );
}

function Line({ icon, title, detail, end }: { icon: ReactNode; title: ReactNode; detail: ReactNode; end?: ReactNode }) {
  return (
    <Box sx={{ display: 'flex', alignItems: { xs: 'flex-start', sm: 'center' }, gap: 1.5, flexWrap: { xs: 'wrap', sm: 'nowrap' }, py: 1.5 }}>
      <Box sx={{ pt: { xs: 0.25, sm: 0 }, display: 'flex' }}>{icon}</Box>
      <Box sx={{ flexGrow: 1, minWidth: 0, flexBasis: { xs: 'calc(100% - 48px)', sm: 'auto' } }}>
        <Typography sx={{ fontWeight: 600, overflowWrap: 'anywhere' }}>{title}</Typography>
        <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
          {detail}
        </Typography>
      </Box>
      {end && <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, flexShrink: 0, ml: { xs: 4.5, sm: 0 } }}>{end}</Box>}
    </Box>
  );
}

function Variable({ children }: { children: string }) {
  return (
    <Box component="code" sx={{ fontFamily: 'monospace', fontSize: '0.85em' }}>
      {children}
    </Box>
  );
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

function initialAdminText(admin: AdminAuthStatus['initialAdmin']): { detail: string; chip: ReactNode } {
  if (admin.state === 'set_up') {
    return {
      detail:
        admin.method === 'password'
          ? 'created at first start with the password from the environment, which was replaced at first sign-in'
          : 'signs in with single sign-on',
      chip: <StatusChip status="active" label="Set up" />,
    };
  }
  if (admin.state === 'temporary_password') {
    return {
      detail: 'still on the temporary password from the environment; it must be replaced at first sign-in',
      chip: <StatusChip status="partial" label="Temporary password" />,
    };
  }
  return {
    detail: admin.method === 'password' ? 'created at the next start, with the password from the environment' : 'created the first time this person signs in',
    chip: <StatusChip status="draft" label="Not created" />,
  };
}

/** Who may switch password sign-in, or why nobody can, under the "Email and password" row. */
function passwordSwitchCaption(status: AdminAuthStatus): string {
  const { password } = status.methods;
  if (password.forced) return 'No single sign-on provider is configured, so password sign-in stays on.';
  if (password.canSwitch) return 'Takes effect at once for the sign-in page and new users. No restart needed.';
  if (!status.initialAdmin.email) return 'Set INITIAL_ADMIN_EMAIL to choose who can change this.';
  return `Only the first administrator (${status.initialAdmin.email}) can change this.`;
}

/** Plain text for a refused switch (`PUT /api/admin/auth/password-sign-in`). */
function switchErrorText(err: unknown): string {
  const code = err instanceof ApiError ? err.code : undefined;
  switch (code) {
    case 'SUPER_ADMIN_REQUIRED':
      return 'Only the first administrator can change password sign-in.';
    case 'NO_OTHER_SIGN_IN_METHOD':
      return "Password sign-in can't be turned off: no single sign-on provider is configured, so nobody could sign in.";
    case 'WOULD_LOCK_OUT_SUPER_ADMIN':
      return "Password sign-in can't be turned off: you sign in only with a password and would be locked out. Sign in once with single sign-on first.";
    case 'WEB_SESSION_REQUIRED':
      return 'Change this from a browser session; an access token cannot.';
    default:
      return err instanceof Error && err.message ? err.message : "Couldn't change password sign-in.";
  }
}

function turnOffBody(passwordOnly: number): string {
  const lines = ['Nobody can sign in with a password from the moment it is off. People already signed in stay signed in until their session expires.'];
  if (passwordOnly > 0) {
    lines.push(
      passwordOnly === 1
        ? '1 user signs in only with a password and will not be able to sign in.'
        : `${passwordOnly} users sign in only with a password and will not be able to sign in.`,
    );
  }
  return lines.join('\n\n');
}

export default function AuthenticationPage() {
  const { hasPermission } = usePermissions();
  const canWrite = hasPermission('system_settings:write');
  const { succeed, fail, feedback } = useSaveFeedback();
  const { settings, isLoading: settingsLoading, error: settingsError, isSaving, updateSettings, refresh: refreshSettings } = useSystemSettings();
  const { methods: publicMethods, reload: reloadMethods } = useSignInMethods();
  const { refreshProviders } = useAuth();
  const confirm = useConfirm();
  const [status, setStatus] = useState<AdminAuthStatus | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  // The value being saved, shown on the switch until the status is read again.
  const [pending, setPending] = useState<boolean | null>(null);
  const [switchError, setSwitchError] = useState<string | null>(null);

  const loadStatus = useCallback(async () => {
    setStatusError(null);
    try {
      setStatus(await getAuthStatus());
    } catch {
      setStatusError("Couldn't load the sign-in methods of this deployment.");
    }
  }, []);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  // The deployment's own answer when it has one, else the public providers list.
  const passwordOn = status ? status.methods.password.enabled : publicMethods.password;

  const switchPassword = async (next: boolean) => {
    if (!status) return;
    if (!next) {
      const ok = await confirm({
        title: 'Turn off email and password sign-in?',
        body: turnOffBody(status.users.passwordOnly),
        confirmLabel: 'Turn off',
        destructive: true,
      });
      if (!ok) return;
    }
    setSwitchError(null);
    setPending(next);
    try {
      await setPasswordSignIn(next);
      succeed(next ? 'Email and password sign-in is on' : 'Email and password sign-in is off');
      // The status, the app-wide providers (sign-in page, Users → Add user) and
      // the stored settings all changed.
      await Promise.all([loadStatus(), refreshProviders(), reloadMethods(), refreshSettings()]);
    } catch (err) {
      setSwitchError(switchErrorText(err));
    } finally {
      setPending(null);
    }
  };

  const saveRules = async (password: PasswordPolicySettings) => {
    try {
      // `password` is the rules only: `auth.password.enabled` changes through its own route.
      await updateSettings({ auth: { ...settings?.auth, password } });
      succeed('Password rules saved');
    } catch (err) {
      fail(err, 'Failed to save');
    }
  };

  const meta = !canWrite ? (
    <Typography variant="body2" color="text.secondary">
      Read-only: you can view these settings but not change them.
    </Typography>
  ) : undefined;

  const methodRows: Array<{ key: 'password' | 'google' | 'microsoft'; count?: number }> = status
    ? [{ key: 'password', count: status.users.withPassword }, { key: 'google' }, { key: 'microsoft' }]
    : [];

  return (
    <SettingsPage card={settingsCard(ADMIN_SECTIONS, PATH)} back={ADMIN_BACK} width="default" meta={meta}>
      <Stack spacing={{ xs: 2, sm: 3 }}>
        <Section
          title="Sign-in methods"
          intro="Which methods this deployment offers. Single sign-on providers are switched on by the deployment's environment. Email and password is switched here by the first administrator, and stays on while no single sign-on provider is configured, so nobody is ever locked out."
        >
          <ErrorBanner error={statusError} onRetry={loadStatus} />
          <ErrorBanner error={switchError} onClose={() => setSwitchError(null)} />
          {!status && !statusError && <CardSkeleton rows={3} />}
          {status && (
            <>
              <Stack divider={<Divider flexItem />} sx={{ borderTop: 1, borderColor: 'divider' }}>
                {methodRows.map(({ key, count }) => {
                  const userCount = count !== undefined && (
                    <Typography variant="body2" color="text.secondary" sx={{ whiteSpace: 'nowrap' }}>
                      {plural(count, 'user')}
                    </Typography>
                  );
                  if (key === 'password') {
                    const pw = status.methods.password;
                    const checked = pending ?? pw.enabled;
                    return (
                      <Line
                        key={key}
                        icon={<MethodIcon method={key} sx={{ color: checked ? 'primary.main' : 'text.disabled' }} />}
                        title={methodLabel(key)}
                        detail={<span data-testid="password-switch-caption">{passwordSwitchCaption(status)}</span>}
                        end={
                          <>
                            {userCount}
                            <Switch
                              checked={checked}
                              disabled={!pw.canSwitch || pw.forced || pending !== null}
                              onChange={(e) => void switchPassword(e.target.checked)}
                              inputProps={{ role: 'switch', 'aria-label': 'Allow email and password sign-in' }}
                              sx={{ m: -0.5 }}
                            />
                          </>
                        }
                      />
                    );
                  }
                  const method = status.methods[key];
                  return (
                    <Line
                      key={key}
                      icon={<MethodIcon method={key} sx={{ color: method.enabled ? 'primary.main' : 'text.disabled' }} />}
                      title={methodLabel(key)}
                      detail={<Variable>{method.variable}</Variable>}
                      end={
                        <>
                          {method.enabled ? <StatusChip status="active" label="On" /> : <StatusChip status="draft" label="Not configured" />}
                          {userCount}
                        </>
                      }
                    />
                  );
                })}
                {(() => {
                  const admin = status.initialAdmin;
                  const { detail, chip } = initialAdminText(admin);
                  return (
                    <Line
                      icon={<CheckCircleIcon sx={{ color: admin.state === 'set_up' ? 'success.main' : 'text.disabled' }} aria-hidden />}
                      title={`First administrator: ${admin.email ?? 'not set (INITIAL_ADMIN_EMAIL)'}`}
                      detail={
                        <>
                          <Variable>{`INITIAL_ADMIN_AUTH=${admin.method}`}</Variable> · {detail}
                        </>
                      }
                      end={chip}
                    />
                  );
                })()}
              </Stack>
              <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }} data-testid="auth-user-counts">
                {plural(status.users.total, 'user')}: {status.users.withPassword} with a password, {status.users.withSso} with single sign-on
                {passwordOn ? `, ${status.users.locked} locked, ${status.users.mustChange} must choose a new password` : ''}.
              </Typography>
            </>
          )}
        </Section>

        {passwordOn ? (
          <>
            <Section title="Password rules" intro="Apply to every new password. Existing passwords keep working.">
              <ErrorBanner error={settingsError} />
              {settingsLoading && <CardSkeleton rows={2} />}
              {settings && <PasswordRulesForm settings={settings.auth?.password} onSave={saveRules} disabled={!canWrite || isSaving} />}
            </Section>

            <Section title="How passwords are protected" intro="Fixed by design. Nothing here can be switched off.">
              <Stack divider={<Divider flexItem />} sx={{ borderTop: 1, borderColor: 'divider' }}>
                {PROTECTIONS.map((p) => (
                  <Line key={p.title} icon={<CheckCircleIcon sx={{ color: 'success.main' }} aria-hidden />} title={p.title} detail={p.body} />
                ))}
              </Stack>
            </Section>
          </>
        ) : (
          status && (
            <Typography variant="body2" color="text.secondary">
              Password sign-in is off.{' '}
              {status.methods.password.canSwitch
                ? 'Switch it on under Sign-in methods to offer it; the password rules appear here then.'
                : 'The first administrator can switch it on under Sign-in methods; the password rules appear here then.'}
            </Typography>
          )
        )}
      </Stack>
      {feedback}
    </SettingsPage>
  );
}
