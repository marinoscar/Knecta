// `/settings/security` (mock 05, issue #391): how the signed-in person signs
// in and where they are signed in. Password (set or not, last changed, Change
// or Set; hidden while password sign-in is off), the single sign-on accounts
// that open the same account, and the sessions with "Sign out everywhere else".
import { Box, Button, Divider, Paper, Stack, Typography } from '@mui/material';
import { Fragment, useCallback, useEffect, useState, type ReactNode } from 'react';

import { ChangePasswordDialog } from '../../components/account-security/ChangePasswordDialog';
import { MethodIcon, methodLabel } from '../../components/account-security/signInLabels';
import { SettingsPage } from '../../components/settings/SettingsPage';
import { settingsCard } from '../../components/settings/registry';
import { useSaveFeedback } from '../../components/settings/useSaveFeedback';
import { USER_SETTINGS_HUB_PATH, USER_SETTINGS_HUB_TITLE, USER_SETTINGS_SECTIONS } from '../../config/userSettingsSections';
import { useSignInMethods } from '../../hooks/useSignInMethods';
import { getAccountSecurity, signOutOtherSessions } from '../../services/accountSecurity';
import type { AccountSecurity } from '../../types/account-security';
import { CardSkeleton, DateTime, ErrorBanner, RelativeTime, StatusChip, useConfirm } from '../../ui';

const PATH = '/settings/security';

/** The parts that are there, with " · " between them. */
function dotted(parts: ReactNode[]): ReactNode {
  return parts.filter(Boolean).map((part, i) => (
    <Fragment key={i}>
      {i > 0 && ' · '}
      {part}
    </Fragment>
  ));
}

function Section({ title, intro, children }: { title: string; intro: string; children: ReactNode }) {
  return (
    <Paper variant="outlined" component="section" aria-label={title} sx={{ p: { xs: 2, sm: 3 }, minWidth: 0 }}>
      <Typography variant="h6" component="h2">
        {title}
      </Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
        {intro}
      </Typography>
      <Divider sx={{ my: 2 }} />
      <Stack divider={<Divider flexItem />} spacing={2}>
        {children}
      </Stack>
    </Paper>
  );
}

/** One line of a section: an optional icon, the words, and the action on the right (below on a phone). */
function Row({ icon, title, detail, action }: { icon?: ReactNode; title: string; detail: ReactNode; action?: ReactNode }) {
  return (
    <Box sx={{ display: 'flex', flexDirection: { xs: 'column', sm: 'row' }, alignItems: { xs: 'stretch', sm: 'center' }, gap: { xs: 1.5, sm: 2 } }}>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, flexGrow: 1, minWidth: 0 }}>
        {icon}
        <Box sx={{ minWidth: 0 }}>
          <Typography sx={{ fontWeight: 600 }}>{title}</Typography>
          <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
            {detail}
          </Typography>
        </Box>
      </Box>
      {action && <Box sx={{ flexShrink: 0 }}>{action}</Box>}
    </Box>
  );
}

export default function SignInSecurityPage() {
  const confirm = useConfirm();
  const { succeed, fail, feedback } = useSaveFeedback();
  const { methods, isLoading: methodsLoading, error: methodsError, reload: reloadMethods } = useSignInMethods();
  const [account, setAccount] = useState<AccountSecurity | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      setAccount(await getAccountSecurity());
    } catch {
      setError("Couldn't load your sign-in details.");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const signOutOthers = async () => {
    const ok = await confirm({
      title: 'Sign out everywhere else?',
      body: 'Every other browser and device signed in to your account is signed out. You stay signed in here.',
      confirmLabel: 'Sign out everywhere else',
      destructive: true,
    });
    if (!ok) return;
    setSigningOut(true);
    try {
      await signOutOtherSessions();
      succeed('Signed out everywhere else');
      await load();
    } catch (err) {
      fail(err, "Couldn't sign out the other devices");
    } finally {
      setSigningOut(false);
    }
  };

  const onPasswordChanged = async () => {
    const wasSet = account?.password.set ?? false;
    setDialogOpen(false);
    succeed(wasSet ? 'Password changed' : 'Password set');
    await load();
  };

  // The providers that are on, then any linked one that is no longer on.
  const ssoRows = account
    ? [...methods.sso, ...account.signInMethods.map((m) => m.provider).filter((p) => p !== 'local' && !methods.sso.includes(p as never))]
    : [];
  const loading = account === null && !error;

  return (
    <SettingsPage card={settingsCard(USER_SETTINGS_SECTIONS, PATH)} back={{ to: USER_SETTINGS_HUB_PATH, label: USER_SETTINGS_HUB_TITLE }} width="default">
      <ErrorBanner error={error} onRetry={load} />
      <ErrorBanner error={methodsError} onRetry={reloadMethods} />
      {(loading || methodsLoading) && !error && <CardSkeleton rows={3} />}
      {account && !methodsLoading && (
        <Stack spacing={{ xs: 2, sm: 3 }}>
          {methods.password && (
            <Section title="Password" intro="Sign in with your email and a password. Your email is your user name.">
              <Row
                title={account.password.set ? 'Password is set' : 'No password yet'}
                detail={
                  account.password.set
                    ? dotted([
                        account.password.changedAt && <RelativeTime value={account.password.changedAt} prefix="Last changed" />,
                        account.email,
                      ])
                    : `Set one to sign in with ${account.email} and a password.`
                }
                action={
                  <Button variant="outlined" onClick={() => setDialogOpen(true)} fullWidth sx={{ minHeight: 44 }}>
                    {account.password.set ? 'Change password' : 'Set a password'}
                  </Button>
                }
              />
            </Section>
          )}

          {ssoRows.length > 0 && (
            <Section title="Single sign-on" intro="Accounts you can also sign in with. All of them open the same Knecta account, matched by your email.">
              {ssoRows.map((provider) => {
                const linked = account.signInMethods.find((m) => m.provider === provider);
                const name = methodLabel(provider);
                const on = methods.sso.includes(provider as never);
                return (
                  <Row
                    key={provider}
                    icon={<MethodIcon method={provider} sx={{ color: 'text.secondary' }} />}
                    title={name}
                    detail={
                      linked
                        ? dotted([
                            linked.email ?? account.email,
                            linked.linkedAt && (
                              <>
                                linked <DateTime value={linked.linkedAt} format="date" />
                              </>
                            ),
                            !on && 'switched off for this deployment',
                          ])
                        : `Not linked. It links the first time you sign in with a ${name} account that has this email.`
                    }
                    action={linked ? <StatusChip status="active" label="Linked" /> : <StatusChip status="draft" label="Not linked" />}
                  />
                );
              })}
            </Section>
          )}

          <Section
            title="Sessions"
            intro={
              methods.password
                ? 'Changing your password signs out every other device. You can also do it now.'
                : 'Where you are signed in to Knecta. You can sign out every other device now.'
            }
          >
            <Row
              title={account.activeSessions > 1 ? `Signed in on ${account.activeSessions} devices` : 'Signed in on this device only'}
              detail={
                account.activeSessions > 1
                  ? `This browser, and ${account.activeSessions - 1} other${account.activeSessions - 1 === 1 ? '' : 's'}`
                  : 'This browser'
              }
              action={
                <Button
                  variant="outlined"
                  color="error"
                  onClick={() => void signOutOthers()}
                  disabled={signingOut || account.activeSessions <= 1}
                  fullWidth
                  sx={{ minHeight: 44 }}
                >
                  Sign out everywhere else
                </Button>
              }
            />
          </Section>
        </Stack>
      )}
      {account && (
        <ChangePasswordDialog
          open={dialogOpen}
          hasPassword={account.password.set}
          email={account.email}
          onClose={() => setDialogOpen(false)}
          onChanged={() => void onPasswordChanged()}
        />
      )}
      {feedback}
    </SettingsPage>
  );
}
