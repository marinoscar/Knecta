// The route guard of a settings surface: a layout route around the hub and its
// card pages. A card page renders only if the viewer may see its card, so the
// guard and the hub read the same registry and the same check: the hub never
// shows a card whose page would deny the viewer, and a page is never reachable
// by URL when its card is hidden.
//
//   card page, card visible    -> the page
//   card page, card hidden     -> the hub (or home, when the hub shows nothing)
//   the hub, some card visible -> the hub
//   the hub, nothing visible   -> home
import { Navigate, Outlet, useLocation } from 'react-router-dom';

import { settingsCardForPath, visibleSettingsSections, type SettingsSectionDef } from './registry';
import { useCanSeeCard } from './useCanSeeCard';

export interface RequireSettingsCardProps {
  sections: readonly SettingsSectionDef[];
  hubPath: string;
  /** Where a viewer with no visible card goes. */
  fallbackPath?: string;
}

export function RequireSettingsCard({ sections, hubPath, fallbackPath = '/' }: RequireSettingsCardProps) {
  const { pathname } = useLocation();
  const can = useCanSeeCard();
  const hubHasCards = visibleSettingsSections(sections, can).length > 0;
  const card = settingsCardForPath(sections, pathname);

  if (card) {
    if (can(card) && !card.disabled) return <Outlet />;
    return <Navigate to={hubHasCards ? hubPath : fallbackPath} replace />;
  }
  if (!hubHasCards) return <Navigate to={fallbackPath} replace />;
  return <Outlet />;
}
