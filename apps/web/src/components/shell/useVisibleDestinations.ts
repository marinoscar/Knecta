import { useEffect, useSyncExternalStore } from 'react';

import { usePermissions } from '../../hooks/usePermissions';
import { ensureNavigationReach, navigationReach, onNavigationReach } from '../../services/homeSummary';
import { useMyId } from '../access/useItemAccess';
import { NAVIGATION, dependsOnReach, isDestinationVisible, type ShellDestination, type ShellNavigation } from './navigation';

/**
 * The destinations this viewer may see, in table order. One that depends on
 * what they reach appears with the answer: at most once, and not at all on the
 * next page load, as the last answer is remembered.
 */
export function useVisibleDestinations(navigation: ShellNavigation = NAVIGATION): ShellDestination[] {
  const { hasPermission, isAdmin } = usePermissions();
  const userId = useMyId();
  const reach = useSyncExternalStore(onNavigationReach, () => navigationReach(userId));
  const asks = navigation.destinations.some((destination) => dependsOnReach(destination, hasPermission, isAdmin));
  useEffect(() => {
    if (userId && asks) ensureNavigationReach(userId);
  }, [userId, asks]);
  return navigation.destinations.filter((destination) => isDestinationVisible(destination, hasPermission, isAdmin, reach));
}
