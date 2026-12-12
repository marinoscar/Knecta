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
import DashboardOutlinedIcon from '@mui/icons-material/DashboardOutlined';
import FileUploadOutlinedIcon from '@mui/icons-material/FileUploadOutlined';
import HubOutlinedIcon from '@mui/icons-material/HubOutlined';
import PeopleOutlineIcon from '@mui/icons-material/PeopleOutline';
import SettingsOutlinedIcon from '@mui/icons-material/SettingsOutlined';
import StorageOutlinedIcon from '@mui/icons-material/StorageOutlined';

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
  /** Drawn at the foot of the rail (and last on the phone), apart from the everyday destinations. */
  pinned?: boolean;
}

export interface ShellNavigation {
  destinations: ShellDestination[];
  /** The route prefixes each destination owns. A destination missing here owns its own `path`. */
  destinationRoutes: Record<string, string[]>;
  /** Where the brand goes. */
  homePath: string;
  /** The phone bar's priority: these keys come first, the rest follow in table order. */
  bottomBarOrder: string[];
}

export const NAVIGATION: ShellNavigation = {
  destinations: [
    { key: 'home', label: 'Home', compactLabel: 'Home', Icon: DashboardOutlinedIcon, path: '/' },
    { key: 'agent', label: 'Data Agent', compactLabel: 'Agent', Icon: ChatBubbleOutlineIcon, path: '/agent', permission: 'data_agent:read' },
    { key: 'connections', label: 'Connections', compactLabel: 'Connections', Icon: StorageOutlinedIcon, path: '/connections' },
    {
      key: 'semantic-models',
      label: 'Semantic Models',
      compactLabel: 'Models',
      Icon: AccountTreeOutlinedIcon,
      path: '/semantic-models',
      permission: 'semantic_models:read',
    },
    { key: 'ontologies', label: 'Ontologies', compactLabel: 'Ontologies', Icon: HubOutlinedIcon, path: '/ontologies', permission: 'ontologies:read' },
    { key: 'data-imports', label: 'Data Import', compactLabel: 'Import', Icon: FileUploadOutlinedIcon, path: '/data-imports', permission: 'data_imports:read' },
    { key: 'settings', label: 'Settings', compactLabel: 'Settings', Icon: SettingsOutlinedIcon, path: '/settings' },
    { key: 'users', label: 'Users', compactLabel: 'Users', Icon: PeopleOutlineIcon, path: '/admin/users', adminOnly: true, pinned: true },
    { key: 'system', label: 'System Settings', compactLabel: 'System', Icon: AdminPanelSettingsOutlinedIcon, path: '/admin/settings', adminOnly: true, pinned: true },
  ],
  destinationRoutes: {
    home: ['/'],
    agent: ['/agent'],
    connections: ['/connections'],
    'semantic-models': ['/semantic-models'],
    ontologies: ['/ontologies'],
    'data-imports': ['/data-imports'],
    settings: ['/settings'],
    users: ['/admin/users'],
    system: ['/admin/settings'],
  },
  homePath: '/',
  bottomBarOrder: ['home', 'agent', 'semantic-models', 'ontologies'],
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

/** Whether the viewer may see `destination`. Every surface asks this one function. */
export function isDestinationVisible(destination: ShellDestination, hasPermission: (permission: string) => boolean, isAdmin: boolean): boolean {
  if (destination.adminOnly && !isAdmin) return false;
  if (destination.permission && !hasPermission(destination.permission)) return false;
  return true;
}
