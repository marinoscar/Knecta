// Remembered Insights panel state (DA4.23, #357): whether the panel is open
// and which of its sections are, per user, in local storage. A missing or
// unreadable value, or no local storage at all, falls back to the defaults.
import { useCallback, useContext, useState } from 'react';
import { AuthContext } from '../../contexts/AuthContext';

export type InsightsSectionKey = 'dataUsed' | 'checks' | 'investigation' | 'grounding' | 'plan' | 'traces';

/** Open by default, except the model traces (for administrators and debugging). */
export const DEFAULT_INSIGHTS_SECTIONS: Readonly<Record<InsightsSectionKey, boolean>> = {
  dataUsed: true,
  checks: true,
  investigation: true,
  grounding: true,
  plan: true,
  traces: false,
};

export interface InsightsPrefs {
  panelOpen?: boolean;
  sections: Partial<Record<InsightsSectionKey, boolean>>;
}

const KEY_PREFIX = 'knecta.dataAgent.insights';

export function insightsPrefsKey(userId: string | null | undefined): string {
  return `${KEY_PREFIX}.${userId || 'anonymous'}`;
}

const SECTION_KEYS = Object.keys(DEFAULT_INSIGHTS_SECTIONS) as InsightsSectionKey[];

/** Reads the stored state; never throws. */
export function readInsightsPrefs(userId: string | null | undefined): InsightsPrefs {
  const prefs: InsightsPrefs = { sections: {} };
  try {
    const raw = window.localStorage.getItem(insightsPrefsKey(userId));
    if (!raw) return prefs;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return prefs;
    const obj = parsed as Record<string, unknown>;
    if (typeof obj.panelOpen === 'boolean') prefs.panelOpen = obj.panelOpen;
    const sections = obj.sections;
    if (sections && typeof sections === 'object') {
      for (const key of SECTION_KEYS) {
        const v = (sections as Record<string, unknown>)[key];
        if (typeof v === 'boolean') prefs.sections[key] = v;
      }
    }
  } catch {
    // Unavailable or unreadable storage: the defaults
  }
  return prefs;
}

/** Merges a change into the stored state; storage errors are ignored. */
export function writeInsightsPrefs(
  userId: string | null | undefined,
  change: { panelOpen?: boolean; sections?: Partial<Record<InsightsSectionKey, boolean>> },
): void {
  try {
    const current = readInsightsPrefs(userId);
    const next: InsightsPrefs = {
      ...current,
      ...(change.panelOpen !== undefined ? { panelOpen: change.panelOpen } : {}),
      sections: { ...current.sections, ...change.sections },
    };
    window.localStorage.setItem(insightsPrefsKey(userId), JSON.stringify(next));
  } catch {
    // Private mode or a full quota: the state lasts for this page only
  }
}

/** Open state of the panel's sections, remembered per user. */
export function useInsightsSections(): {
  isOpen: (key: InsightsSectionKey) => boolean;
  setOpen: (key: InsightsSectionKey, open: boolean) => void;
} {
  const userId = useInsightsUserId();
  const [state, setState] = useState(() => ({ userId, sections: readInsightsPrefs(userId).sections }));
  // Another user signed in: read theirs
  const sections = state.userId === userId ? state.sections : readInsightsPrefs(userId).sections;
  if (state.userId !== userId) setState({ userId, sections });

  const isOpen = useCallback(
    (key: InsightsSectionKey) => sections[key] ?? DEFAULT_INSIGHTS_SECTIONS[key],
    [sections],
  );
  const setOpen = useCallback(
    (key: InsightsSectionKey, open: boolean) => {
      setState((prev) => ({ userId, sections: { ...prev.sections, [key]: open } }));
      writeInsightsPrefs(userId, { sections: { [key]: open } });
    },
    [userId],
  );
  return { isOpen, setOpen };
}

/** The signed-in user's id; none outside an auth provider (stored as "anonymous"). */
export function useInsightsUserId(): string | undefined {
  return useContext(AuthContext)?.user?.id;
}
