import { useMemo } from 'react';
import { usePermissions } from '../../hooks/usePermissions';
import { cardVisibility, type CanSeeCard } from './registry';

/** The signed-in viewer's card check: every settings surface asks this one function. */
export function useCanSeeCard(): CanSeeCard {
  const { hasPermission, isAdmin, permissions } = usePermissions();
  // `hasPermission` is a new function every render; the permission set is the real input.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => cardVisibility(hasPermission, isAdmin), [permissions, isAdmin]);
}
