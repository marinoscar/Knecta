import { useCallback, useState } from 'react';

/** Where the desktop rail's collapse choice is kept, per browser. */
export const RAIL_COLLAPSED_KEY = 'knecta.railCollapsed';

function readStored(): boolean {
  try {
    return window.localStorage.getItem(RAIL_COLLAPSED_KEY) === 'true';
  } catch {
    return false;
  }
}

/**
 * The desktop rail's collapse preference. Absent means expanded, and a default
 * is never written back, so a later change to the default reaches everyone who
 * never touched the toggle.
 */
export function useRailPreference(): { railCollapsed: boolean; toggleRailCollapsed: () => void } {
  const [railCollapsed, setRailCollapsed] = useState(readStored);
  const toggleRailCollapsed = useCallback(() => {
    setRailCollapsed((previous) => {
      const next = !previous;
      try {
        window.localStorage.setItem(RAIL_COLLAPSED_KEY, String(next));
      } catch {
        // Storage refused (private mode, quota): the choice still holds for this session.
      }
      return next;
    });
  }, []);
  return { railCollapsed, toggleRailCollapsed };
}
