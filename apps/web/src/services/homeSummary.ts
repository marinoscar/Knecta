import type { HomeSummary } from '../types';
import { getHomeSummary } from './api';

/** What decides whether a person sees Connections, Semantic models and Data import in the navigation. */
export interface NavigationReach {
  /** The person reaches at least one. */
  connections: boolean;
  semanticModels: boolean;
  dataImports: boolean;
  canCreateConnections: boolean;
}

const KEYS = ['connections', 'semanticModels', 'dataImports', 'canCreateConnections'] as const;

/** Shown when nothing is known: a list that opens empty is better than a place nobody finds. */
export const EVERYTHING_REACHED: NavigationReach = { connections: true, semanticModels: true, dataImports: true, canCreateConnections: true };

const storageKey = (userId: string) => `knecta.navigation.${userId}`;

/** Null when the summary could not count. A count the person may not read is 0; one the API does not send is unknown, so it is shown. */
function reachOf(summary: HomeSummary): NavigationReach | null {
  const { counts } = summary;
  if (!counts) return null;
  const some = (count: number | null | undefined) => count === undefined || (count ?? 0) > 0;
  return {
    connections: some(counts.connections),
    semanticModels: some(counts.semanticModels),
    dataImports: some(counts.dataImports),
    canCreateConnections: summary.canCreateConnections === true,
  };
}

function remembered(userId: string): NavigationReach | undefined {
  try {
    const stored: unknown = JSON.parse(window.localStorage.getItem(storageKey(userId)) ?? 'null');
    if (typeof stored !== 'object' || stored === null) return undefined;
    const reach = stored as NavigationReach;
    return KEYS.every((key) => typeof reach[key] === 'boolean') ? reach : undefined;
  } catch {
    return undefined;
  }
}

function remember(userId: string, reach: NavigationReach): void {
  try {
    window.localStorage.setItem(storageKey(userId), JSON.stringify(reach));
  } catch {
    // Storage unavailable (private mode): asked again with the next page load
  }
}

const reachByUser = new Map<string, NavigationReach>();
const answered = new Set<string>();
const running = new Map<string, Promise<HomeSummary>>();
const listeners = new Set<() => void>();

function publish(userId: string, reach: NavigationReach): void {
  const before = reachByUser.get(userId);
  if (before && KEYS.every((key) => before[key] === reach[key])) return;
  reachByUser.set(userId, reach);
  listeners.forEach((listener) => listener());
}

/**
 * `GET /api/home/summary`, whoever asks: its answer also says what the
 * navigation shows, so no screen works that out. With `join`, a request that is
 * already running is waited for instead of sending a second one.
 */
export function loadHomeSummary(userId: string | undefined, { join = false } = {}): Promise<HomeSummary> {
  if (!userId) return getHomeSummary();
  const current = running.get(userId);
  if (join && current) return current;
  const request = getHomeSummary().then(
    (summary) => {
      const reach = reachOf(summary);
      if (reach) {
        answered.add(userId);
        remember(userId, reach);
        publish(userId, reach);
      } else if (!reachByUser.has(userId)) publish(userId, EVERYTHING_REACHED);
      return summary;
    },
    (error: unknown) => {
      if (!reachByUser.has(userId)) publish(userId, EVERYTHING_REACHED);
      throw error;
    },
  );
  running.set(userId, request);
  const done = () => {
    if (running.get(userId) === request) running.delete(userId);
  };
  request.then(done, done);
  return request;
}

/** Undefined until this person's first answer; the last one is remembered in the browser. */
export function navigationReach(userId: string | undefined): NavigationReach | undefined {
  if (!userId) return undefined;
  if (!reachByUser.has(userId)) {
    const stored = remembered(userId);
    if (stored) reachByUser.set(userId, stored);
  }
  return reachByUser.get(userId);
}

/** Asks once per page load; later visits of home keep it up to date. */
export function ensureNavigationReach(userId: string): void {
  if (!answered.has(userId)) loadHomeSummary(userId, { join: true }).catch(() => undefined);
}

export function onNavigationReach(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** For tests. */
export function forgetNavigationReach(): void {
  reachByUser.clear();
  answered.clear();
  running.clear();
}
