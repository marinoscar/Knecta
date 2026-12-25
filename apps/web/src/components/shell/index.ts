export { ShellLayout, type ShellLayoutProps } from './ShellLayout';
export { ShellAppBar } from './ShellAppBar';
export { ShellNavigationRail, RAIL_WIDTH_COLLAPSED, RAIL_WIDTH_EXPANDED } from './ShellNavigationRail';
export { ShellBottomNav, orderForBottomBar } from './ShellBottomNav';
export { ShellUserMenu } from './ShellUserMenu';
export { ShellWorkInProgress } from './ShellWorkInProgress';
export { useShellMainVariant, type ShellMainVariant } from './mainVariant';
export { useShellImmersive } from './immersive';
export {
  NAVIGATION,
  DESTINATION_GROUP_LABELS,
  groupDestinations,
  isDestinationVisible,   owns,
  resolveActiveDestination,
  type DestinationGroup,
  type ShellDestination,
  type ShellNavigation,
} from './navigation';
export { RAIL_COLLAPSED_KEY, useRailPreference } from './railPreference';
