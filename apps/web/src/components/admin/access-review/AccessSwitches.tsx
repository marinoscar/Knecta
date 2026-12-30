// The two switches of who can reach what (docs/specs/ACCESS-CONTROL.md,
// "Switches"). Each change asks first where it opens or closes something for others.
import { Box, Divider, Paper, Switch, Typography } from '@mui/material';
import { Fragment, useId, useState } from 'react';

import { usePermissions } from '../../../hooks/usePermissions';
import { useSystemSettings } from '../../../hooks/useSystemSettings';
import type { AccessSystemSettings } from '../../../types';
import { CardSkeleton, ErrorBanner, useConfirm, type ConfirmOptions } from '../../../ui';
import { useSaveFeedback } from '../../settings/useSaveFeedback';

interface AccessSwitch {
  key: string;
  title: string;
  text: string;
  read: (access: AccessSystemSettings) => boolean;
  /** Only the changed key: the API keeps the rest. */
  write: (on: boolean) => Partial<AccessSystemSettings>;
  ask: { on?: ConfirmOptions; off?: ConfirmOptions };
}

const SWITCHES: AccessSwitch[] = [
  {
    key: 'public',
    title: 'Public chat links',
    text: 'Anyone with a public link can read that chat without signing in.',
    read: (access) => access.publicChatLinks.enabled,
    write: (enabled) => ({ publicChatLinks: { enabled } }),
    ask: {
      on: {
        title: 'Turn on public chat links?',
        body: 'Administrators and Contributors can then make links that anyone can open without signing in. Links made before open again, unless they were removed or have expired.',
        confirmLabel: 'Turn on',
      },
      off: {
        title: 'Turn off public chat links?',
        body: 'Every public link stops working at once, and nobody can make a new one. Nothing is deleted: the links open again when you turn this on.',
        confirmLabel: 'Turn off',
        destructive: true,
      },
    },
  },
  {
    key: 'connections',
    title: 'Contributors can create connections',
    text: 'Administrators always can. With this on, Knecta’s server connects to the addresses that Contributors choose.',
    read: (access) => access.contributorsCreateConnections,
    write: (contributorsCreateConnections) => ({ contributorsCreateConnections }),
    ask: {
      on: {
        title: 'Let Contributors create connections?',
        body: 'Knecta’s server then connects to the addresses they choose, also to systems that only your network reaches. Turn this on only if you trust every Contributor with that.',
        confirmLabel: 'Turn on',
      },
    },
  },
];

export function AccessSwitches() {
  const { hasPermission } = usePermissions();
  const canWrite = hasPermission('system_settings:write');
  const { settings, isLoading, error, updateSettings, refresh } = useSystemSettings();
  const { succeed, fail, feedback } = useSaveFeedback();
  const confirm = useConfirm();
  const [saving, setSaving] = useState<{ key: string; on: boolean } | null>(null);
  const labelId = useId();

  const change = async ({ key, title, write, ask }: AccessSwitch, on: boolean) => {
    const question = on ? ask.on : ask.off;
    if (question && !(await confirm(question))) return;
    setSaving({ key, on });
    try {
      // The API merges the block it is sent
      await updateSettings({ access: write(on) as AccessSystemSettings });
      succeed(`${title}: ${on ? 'On' : 'Off'}`);
    } catch (err) {
      fail(err, 'The change was not saved. Try again.');
    }
    setSaving(null);
  };

  const access = settings?.access;
  if (!access) {
    if (isLoading) return <CardSkeleton rows={1} />;
    return <ErrorBanner error={error ?? 'The switches could not be loaded.'} onRetry={() => void refresh()} />;
  }

  return (
    <Paper variant="outlined" component="section" aria-label="Access switches" sx={{ px: { xs: 2, sm: 3 }, py: 1, minWidth: 0 }}>
      {SWITCHES.map((item, index) => {
        const on = saving?.key === item.key ? saving.on : item.read(access);
        return (
          <Fragment key={item.key}>
            {index > 0 && <Divider />}
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, py: 1.5 }}>
              <Box sx={{ flexGrow: 1, minWidth: 0 }}>
                <Typography id={`${labelId}-${item.key}`} sx={{ fontWeight: 600 }}>
                  {item.title}
                </Typography>
                <Typography id={`${labelId}-${item.key}-text`} variant="body2" color="text.secondary">
                  {item.text}
                </Typography>
              </Box>
              <Box sx={{ display: 'flex', alignItems: 'center', flexShrink: 0, minHeight: 44 }}>
                <Switch
                  checked={on}
                  onChange={(_, next) => void change(item, next)}
                  disabled={!canWrite || saving !== null}
                  inputProps={{ 'aria-labelledby': `${labelId}-${item.key}`, 'aria-describedby': `${labelId}-${item.key}-text` }}
                />
                <Typography variant="body2" aria-hidden sx={{ minWidth: 24 }}>
                  {on ? 'On' : 'Off'}
                </Typography>
              </Box>
            </Box>
          </Fragment>
        );
      })}
      {feedback}
    </Paper>
  );
}
