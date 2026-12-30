// The frame of an administration card page that is not about system settings
// (Users, Allowlist, LLM providers): the card's header and an outlined panel.
import { Paper } from '@mui/material';
import type { ReactNode } from 'react';

import { SettingsPage } from '../../components/settings/SettingsPage';
import { settingsCard } from '../../components/settings/registry';
import { ADMIN_HUB_PATH, ADMIN_HUB_TITLE, ADMIN_SECTIONS } from '../../config/adminSections';
import type { PageAction, PageWidth } from '../../ui';

export const ADMIN_BACK = { to: ADMIN_HUB_PATH, label: ADMIN_HUB_TITLE } as const;

export interface AdminSettingsPageProps {
  /** The card's route in `ADMIN_SECTIONS`. */
  path: string;
  width?: PageWidth;
  meta?: ReactNode;
  primary?: PageAction;
  /** The outlined panel around the content; off for a page with cards of its own (LLM providers). */
  panel?: boolean;
  children: ReactNode;
}

export function AdminSettingsPage({ path, width = 'wide', meta, primary, panel = true, children }: AdminSettingsPageProps) {
  return (
    <SettingsPage card={settingsCard(ADMIN_SECTIONS, path)} back={ADMIN_BACK} width={width} meta={meta} primary={primary}>
      {panel ? (
        <Paper variant="outlined" sx={{ p: { xs: 2, sm: 3 }, minWidth: 0 }}>
          {children}
        </Paper>
      ) : (
        children
      )}
    </SettingsPage>
  );
}
