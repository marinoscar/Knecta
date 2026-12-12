import { usePermissions } from '../../hooks/usePermissions';
import { NAVIGATION, isDestinationVisible, type ShellDestination, type ShellNavigation } from './navigation';

/** The destinations this viewer may see, in table order. */
export function useVisibleDestinations(navigation: ShellNavigation = NAVIGATION): ShellDestination[] {
  const { hasPermission, isAdmin } = usePermissions();
  return navigation.destinations.filter((destination) => isDestinationVisible(destination, hasPermission, isAdmin));
}
