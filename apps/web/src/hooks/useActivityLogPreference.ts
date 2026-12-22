import { useCallback, useState } from 'react';
import type { UserSettings } from '../types';

/** Browser copy of the choice, used while user settings load or when the API does not keep it. */
export const ACTIVITY_LOG_STORAGE_KEY = 'knecta.dataAgent.activityLogOpen';

export function readStoredActivityLogOpen(): boolean | null {
  try {
    const raw = window.localStorage.getItem(ACTIVITY_LOG_STORAGE_KEY);
    return raw === 'true' ? true : raw === 'false' ? false : null;
  } catch {
    return null;
  }
}

function storeActivityLogOpen(open: boolean): void {
  try {
    window.localStorage.setItem(ACTIVITY_LOG_STORAGE_KEY, String(open));
  } catch {
    // Storage can be off (private mode): the choice lasts for this page only
  }
}

/**
 * Whether the activity log under the Data Agent's line is open (DA5.2, #472).
 * The choice is the user's: kept in user settings (`dataAgent.activityLogOpen`)
 * and in the browser, which stands in while settings load. First-time default:
 * closed. A choice made on this page wins over both until the page reloads.
 */
export function useActivityLogPreference(
  settings: UserSettings | null | undefined,
  updateSettings?: (updates: Partial<UserSettings>) => Promise<void>,
): [boolean, (open: boolean) => void] {
  const [chosen, setChosen] = useState<boolean | null>(null);
  const [stored] = useState<boolean | null>(() => readStoredActivityLogOpen());
  const saved = settings?.dataAgent?.activityLogOpen;
  const open = chosen ?? (typeof saved === 'boolean' ? saved : null) ?? stored ?? false;

  const setOpen = useCallback(
    (next: boolean) => {
      setChosen(next);
      storeActivityLogOpen(next);
      // A failed save keeps the browser copy; the line itself never fails on it
      updateSettings?.({ dataAgent: { activityLogOpen: next } }).catch(() => undefined);
    },
    [updateSettings],
  );

  return [open, setOpen];
}
