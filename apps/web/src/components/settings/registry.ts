// =============================================================================
// The settings registries' card and section types and their helpers
// (ported from the Hexactra Console's `platform-web/settings/ui/registry`)
// =============================================================================
//
// ONE declaration, four consumers: the hub (`SettingsHub`), the console rail,
// the app bar's drill-down title and the settings route guard all run THESE
// helpers over the app's own registry arrays (`ADMIN_SECTIONS`,
// `USER_SETTINGS_SECTIONS`), so they cannot disagree about what exists and who
// may see it. This file imports nothing from the app (types only), so the
// section configs and the shell navigation can import it without a cycle.
// =============================================================================
import type { ElementType } from 'react';

/** One card of a settings hub: one settings page. */
export interface SettingsCardDef {
  title: string;
  description: string;
  /** An icon component, for example one of `@mui/icons-material`. */
  Icon: ElementType;
  /** The page's route. A card without one is "declared but not yet routed" and drawn inert. */
  path?: string;
  /** Visible only with this permission; an array needs ANY ONE of them. An empty array admits nobody. */
  permission?: string | string[];
  /** Visible only to an admin. */
  adminOnly?: boolean;
  /** Drawn as "Coming soon", never clickable. */
  disabled?: boolean;
  /** Visible whatever the viewer's permissions (still subject to search). */
  alwaysShow?: boolean;
}

/** A labelled group of cards. */
export interface SettingsSectionDef {
  label: string;
  cards: SettingsCardDef[];
}

/** Whether the viewer may see `card`. Build it once per viewer with `cardVisibility`. */
export type CanSeeCard = (card: SettingsCardDef) => boolean;

/**
 * Whether a card's `permission` gate admits the viewer: no gate admits
 * everyone, a string needs that permission, an array needs ANY ONE of its
 * permissions. An empty array admits nobody (fail closed).
 */
export function cardPermissionGranted(permission: SettingsCardDef['permission'], hasPermission: (permission: string) => boolean): boolean {
  if (permission === undefined) return true;
  if (typeof permission === 'string') return permission === '' ? true : hasPermission(permission);
  return permission.some((candidate) => hasPermission(candidate));
}

/** The viewer's card check, from `usePermissions()`'s `hasPermission` and `isAdmin`. */
export function cardVisibility(hasPermission: (permission: string) => boolean, isAdmin: boolean): CanSeeCard {
  return (card) => {
    if (card.alwaysShow) return true;
    if (card.adminOnly && !isAdmin) return false;
    return cardPermissionGranted(card.permission, hasPermission);
  };
}

/**
 * Filters `sections` to what `can` allows, optionally also applying the hub's
 * title search, and drops any section left empty (a bare header above
 * nothing reads as a loading failure). `query` matches the card TITLE only,
 * case-insensitively.
 */
export function visibleSettingsSections(sections: readonly SettingsSectionDef[], can: CanSeeCard, query = ''): SettingsSectionDef[] {
  const needle = query.trim().toLowerCase();
  return sections
    .map((section) => ({
      label: section.label,
      cards: section.cards.filter((card) => {
        if (needle && !card.title.toLowerCase().includes(needle)) return false;
        return can(card);
      }),
    }))
    .filter((section) => section.cards.length > 0);
}

/** Whether `path` is `prefix` or under it, on a segment boundary. */
function under(prefix: string, path: string): boolean {
  return path === prefix || path.startsWith(`${prefix}/`);
}

/**
 * The card whose page renders `pathname`: the longest card path owning it,
 * on segment boundaries. `null` when no card owns it (the hub itself, or a
 * path outside the registry). Permission is not applied.
 */
export function settingsCardForPath(sections: readonly SettingsSectionDef[], pathname: string): SettingsCardDef | null {
  let best: SettingsCardDef | null = null;
  for (const section of sections) {
    for (const card of section.cards) {
      if (!card.path || !under(card.path, pathname)) continue;
      if (!best || card.path.length > (best.path ?? '').length) best = card;
    }
  }
  return best;
}

/**
 * Resolves a pathname to the title of the settings page it renders (the
 * compact app bar's drill-down title). LONGEST PREFIX WINS. Returns `null`
 * when the path is not under `hubPath` at all (not a settings surface), and
 * `hubTitle` for the hub itself or an unregistered child. Permission is
 * deliberately not applied: a route the user reached is titled whatever its
 * guard said.
 */
export function settingsPageTitle(sections: readonly SettingsSectionDef[], hubPath: string, hubTitle: string, pathname: string): string | null {
  if (!under(hubPath, pathname)) return null;
  return settingsCardForPath(sections, pathname)?.title ?? hubTitle;
}

/** The card routed at exactly `path`. Throws when the registry has none: a page names its own card. */
export function settingsCard(sections: readonly SettingsSectionDef[], path: string): SettingsCardDef {
  for (const section of sections) {
    const card = section.cards.find((c) => c.path === path);
    if (card) return card;
  }
  throw new Error(`No settings card is routed at ${path}`);
}
