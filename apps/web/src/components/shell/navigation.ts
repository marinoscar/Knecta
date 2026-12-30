// =============================================================================
// The app's destinations, declared once
// =============================================================================
//
// The rail, the phone bar, its More sheet and the user menu all draw from this
// table, so a destination is added, renamed or gated in one place. Which
// destination is active is decided by `resolveActiveDestination` from the
// route prefixes, never by each surface comparing paths itself.
// =============================================================================
import type { SvgIconComponent } from '@mui/icons-material';
import AccountTreeOutlinedIcon from '@mui/icons-material/AccountTreeOutlined';
import AdminPanelSettingsOutlinedIcon from '@mui/icons-material/AdminPanelSettingsOutlined';
import ChatBubbleOutlineIcon from '@mui/icons-material/ChatBubbleOutline';
import FileUploadOutlinedIcon from '@mui/icons-material/FileUploadOutlined';
import HomeOutlinedIcon from '@mui/icons-material/HomeOutlined';
import HubOutlinedIcon from '@mui/icons-material/HubOutlined';
import SettingsOutlinedIcon from '@mui/icons-material/SettingsOutlined';
import StorageOutlinedIcon from '@mui/icons-material/StorageOutlined';

import { settingsPageTitle, type SettingsSectionDef } from '../settings/registry';
import type { NavigationReach } from '../../services/homeSummary';
import { ADMIN_HUB_PATH, ADMIN_HUB_TITLE, ADMIN_SECTIONS } from '../../config/adminSections';
import { USER_SETTINGS_HUB_PATH, USER_SETTINGS_HUB_TITLE, USER_SETTINGS_SECTIONS } from '../../config/userSettingsSections';

/** A named group of destinations, drawn under its label (`DESTINATION_GROUP_LABELS`). */
export type DestinationGroup = 'build';

/** The label each group is drawn under: a group label, never a link. */
export const DESTINATION_GROUP_LABELS: Record<DestinationGroup, string> = { build: 'Build' };

/** One place the app can go. */
export interface ShellDestination {
  /** Stable id; also the active-state value. */
  key: string;
  /** The full label: the expanded rail, the More sheet, the user menu and the accessible name. */
  label: string;
  /** The short label where room is tight: the collapsed rail and the phone bar. */
  compactLabel: string;
  Icon: SvgIconComponent;
  path: string;
  /** Hidden unless the viewer has this permission. */
  permission?: string;
  /** Hidden unless the viewer is an admin. */
  adminOnly?: boolean;
  /**
   * Hidden from a person who neither reaches one of these items nor may create
   * one (`docs/specs/ACCESS-CONTROL.md` §10). Its address still opens.
   */
  onlyWithItems?: {
    items: 'connections' | 'semanticModels' | 'dataImports';
    /** Any of these permissions lets a person create one; for connections the API says who may. */
    createdWith?: string[];
  };
  /** Drawn at the foot of the rail (and last on the phone), apart from the everyday destinations. */
  pinned?: boolean;
  /** Drawn under this group's label (a divider in the collapsed rail). Ungrouped destinations come first. */
  group?: DestinationGroup;
}

/** A settings hub and its card pages: below `sm` the app bar drills down on its routes. */
export interface ShellSettingsSurface {
  sections: readonly SettingsSectionDef[];
  hubPath: string;
  hubTitle: string;
}

/**
 * Console mode: on a route under `prefix`, the EXPANDED rail swaps its
 * contents for a back row and the visible cards of `sections`.
 */
export interface ShellConsole {
  prefix: string;
  sections: readonly SettingsSectionDef[];
  back: { label: string; path: string };
}

export interface ShellNavigation {
  destinations: ShellDestination[];
  /** The route prefixes each destination owns. A destination missing here owns its own `path`. */
  destinationRoutes: Record<string, string[]>;
  /** Where the brand goes. */
  homePath: string;
  /** The phone bar's priority: these keys come first, the rest follow in table order. */
  bottomBarOrder: string[];
  /** The settings surfaces, most specific first: the compact app bar's drill-down reads them. */
  settingsSurfaces?: ShellSettingsSurface[];
  /** The administration console's rail mode. */
  console?: ShellConsole;
}

export const NAVIGATION: ShellNavigation = {
  destinations: [
    { key: 'home', label: 'Home', compactLabel: 'Home', Icon: HomeOutlinedIcon, path: '/' },
    { key: 'agent', label: 'Chats', compactLabel: 'Chats', Icon: ChatBubbleOutlineIcon, path: '/agent', permission: 'data_agent:read' },
    { key: 'connections', label: 'Connections', compactLabel: 'Connections', Icon: StorageOutlinedIcon, path: '/connections', group: 'build', onlyWithItems: { items: 'connections' } },
    {
      key: 'semantic-models',
      label: 'Semantic models',
      compactLabel: 'Models',
      Icon: AccountTreeOutlinedIcon,
      path: '/semantic-models',
      permission: 'semantic_models:read',
      group: 'build',
      onlyWithItems: { items: 'semanticModels', createdWith: ['semantic_models:generate', 'semantic_models:write'] },
    },
    { key: 'ontologies', label: 'Ontologies', compactLabel: 'Ontologies', Icon: HubOutlinedIcon, path: '/ontologies', permission: 'ontologies:read', group: 'build' },
    {
      key: 'data-imports',
      label: 'Data import',
      compactLabel: 'Import',
      Icon: FileUploadOutlinedIcon,
      path: '/data-imports',
      permission: 'data_imports:read',
      group: 'build',
      onlyWithItems: { items: 'dataImports', createdWith: ['data_imports:write'] },
    },
    { key: 'settings', label: 'Settings', compactLabel: 'Settings', Icon: SettingsOutlinedIcon, path: '/settings', pinned: true },
    { key: 'admin', label: 'Administration', compactLabel: 'Admin', Icon: AdminPanelSettingsOutlinedIcon, path: ADMIN_HUB_PATH, adminOnly: true, pinned: true },
  ],
  destinationRoutes: {
    home: ['/'],
    agent: ['/agent'],
    connections: ['/connections'],
    'semantic-models': ['/semantic-models'],
    ontologies: ['/ontologies'],
    'data-imports': ['/data-imports'],
    settings: ['/settings'],
    admin: ['/admin'],
  },
  homePath: '/',
  bottomBarOrder: ['home', 'agent', 'ontologies'],
  settingsSurfaces: [
    { sections: ADMIN_SECTIONS, hubPath: ADMIN_HUB_PATH, hubTitle: ADMIN_HUB_TITLE },
    { sections: USER_SETTINGS_SECTIONS, hubPath: USER_SETTINGS_HUB_PATH, hubTitle: USER_SETTINGS_HUB_TITLE },
  ],
  console: { prefix: '/admin', sections: ADMIN_SECTIONS, back: { label: 'Back to Knecta', path: '/' } },
};

/** Whether `prefix` owns `path`. `/` owns only itself, or it would own every route. */
export function owns(prefix: string, path: string): boolean {
  if (prefix === '/') return path === '/';
  return path === prefix || path.startsWith(`${prefix}/`);
}

/**
 * Which destination owns `pathname`: the longest owning prefix wins, so a
 * nested route goes to its most specific owner. `null` on a route no
 * destination owns (nothing is drawn as active then).
 */
export function resolveActiveDestination(pathname: string, navigation: ShellNavigation = NAVIGATION): string | null {
  let best: { key: string; length: number } | null = null;
  for (const destination of navigation.destinations) {
    const prefixes = navigation.destinationRoutes[destination.key] ?? [destination.path];
    for (const prefix of prefixes) {
      if (!owns(prefix, pathname)) continue;
      if (!best || prefix.length > best.length) best = { key: destination.key, length: prefix.length };
    }
  }
  return best?.key ?? null;
}

/** Whether the role lets the viewer see `destination`. */
function isAllowed(destination: ShellDestination, hasPermission: (permission: string) => boolean, isAdmin: boolean): boolean {
  if (destination.adminOnly && !isAdmin) return false;
  return !destination.permission || hasPermission(destination.permission);
}

/** Whether the role alone does not decide: it takes what the viewer reaches. */
export function dependsOnReach(destination: ShellDestination, hasPermission: (permission: string) => boolean, isAdmin: boolean): boolean {
  if (!destination.onlyWithItems || isAdmin || !isAllowed(destination, hasPermission, isAdmin)) return false;
  return !destination.onlyWithItems.createdWith?.some(hasPermission);
}

/**
 * Whether the viewer may see `destination`. Every surface asks this one
 * function. `reach` is what the viewer reaches; undefined until it is known.
 */
export function isDestinationVisible(
  destination: ShellDestination,
  hasPermission: (permission: string) => boolean,
  isAdmin: boolean,
  reach?: NavigationReach,
): boolean {
  if (!isAllowed(destination, hasPermission, isAdmin)) return false;
  if (!destination.onlyWithItems || !dependsOnReach(destination, hasPermission, isAdmin)) return true;
  const { items } = destination.onlyWithItems;
  return !!reach && (reach[items] || (items === 'connections' && reach.canCreateConnections));
}

/** A run of consecutive destinations that share a group (`group` undefined: ungrouped). */
export interface DestinationSection {
  group?: DestinationGroup;
  destinations: ShellDestination[];
}

/**
 * Split `destinations` into runs of consecutive destinations with the same
 * group, keeping their order. A group with no visible destination yields no
 * section, so its label is never drawn over nothing.
 */
export function groupDestinations(destinations: readonly ShellDestination[]): DestinationSection[] {
  const sections: DestinationSection[] = [];
  for (const destination of destinations) {
    const last = sections[sections.length - 1];
    if (last && last.group === destination.group) last.destinations.push(destination);
    else sections.push({ group: destination.group, destinations: [destination] });
  }
  return sections;
}

/** The compact app bar's drill-down: the page title and where its back arrow goes. */
export interface ShellDrillDown {
  title: string;
  upPath: string;
}

/**
 * Resolve a pathname to the compact bar's title and its UP destination, or
 * `null` when the path is on no settings surface.
 *
 * UP ONE LEVEL, NEVER `navigate(-1)`: history-relative back diverges the
 * moment the user arrived any other way (a deep link, a redirect, an OAuth
 * callback), and then "back" silently means "leave the app". A card page goes
 * up to its hub; the hub's own parent is the home path. No permission gate:
 * the route guard denies an unpermitted page, and naming the page the user is
 * looking at leaks nothing.
 */
export function resolveDrillDown(surfaces: readonly ShellSettingsSurface[], pathname: string, homePath = '/'): ShellDrillDown | null {
  for (const surface of surfaces) {
    const title = settingsPageTitle(surface.sections, surface.hubPath, surface.hubTitle, pathname);
    // `null` means "not this surface", a different answer from the hub's own title.
    if (title === null) continue;
    return { title, upPath: pathname === surface.hubPath ? homePath : surface.hubPath };
  }
  return null;
}
