// The frame of every settings card page: the page container, a header with
// the card's title and description, and a back link to the card's hub.
//
// Below `sm` the back link is omitted: the app bar already shows a back arrow
// to the hub and the page's title (the drill-down), and two ways back on one
// small screen read as two different destinations.
import type { ReactNode } from 'react';

import { PageContainer, PageHeader, useBreakpoint, type PageAction, type PageWidth } from '../../ui';
import type { SettingsCardDef } from './registry';

export interface SettingsPageProps {
  /** The card this page renders: its title and description head the page. */
  card: SettingsCardDef;
  /** The hub the card belongs to. */
  back: { to: string; label: string };
  /** `narrow` for user forms (the default), `default` or `wide` for admin tables. */
  width?: PageWidth;
  /** Under the title: a status line ("Last updated by …"). */
  meta?: ReactNode;
  primary?: PageAction;
  /** Secondary header actions (Refresh). */
  actions?: PageAction[];
  children: ReactNode;
}

/** A settings card page. */
export function SettingsPage({ card, back, width = 'narrow', meta, primary, actions, children }: SettingsPageProps) {
  const { isPhone } = useBreakpoint();
  return (
    <PageContainer width={width}>
      <PageHeader title={card.title} subtitle={card.description} back={isPhone ? undefined : back} primary={primary} actions={actions}>
        {meta}
      </PageHeader>
      {children}
    </PageContainer>
  );
}
