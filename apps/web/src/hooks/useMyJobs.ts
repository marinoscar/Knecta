// The person's own background work, for the header (#830).
import { useCallback, useEffect, useRef, useState } from 'react';

import { getMyJobs, type MyJobs } from '../services/jobs';
import { onWorkStarted } from '../services/workStarted';
import { isJobLive } from '../types/jobProgress';
import { usePolling } from './usePolling';

/** While something runs or the menu is open. */
export const MY_JOBS_POLL_MS = 5_000;
export const MY_JOBS_IDLE_POLL_MS = 60_000;

const NONE: MyJobs = { items: [], unavailable: [] };

/** `watching`: the menu is open. A failed read keeps what was there and only sets `failing`. */
export function useMyJobs(watching: boolean): MyJobs & { failing: boolean } {
  const [jobs, setJobs] = useState<MyJobs>(NONE);
  const lastAsked = useRef(0);
  const lastShown = useRef(0);

  const load = useCallback(async () => {
    const mine = ++lastAsked.current;
    const answer = await getMyJobs();
    // Two reads can overlap: an older answer never replaces a newer one
    if (mine < lastShown.current) return;
    lastShown.current = mine;
    setJobs({ items: answer?.items ?? [], unavailable: answer?.unavailable ?? [] });
  }, []);

  const loadQuietly = useCallback(() => void load().catch(() => undefined), [load]);

  // `usePolling` waits before its first call
  useEffect(() => {
    if (!document.hidden) loadQuietly();
    return onWorkStarted(loadQuietly);
  }, [loadQuietly]);

  useEffect(() => {
    if (watching) loadQuietly();
  }, [watching, loadQuietly]);

  const busy = watching || jobs.items.some((job) => isJobLive(job.progress));
  const { failing } = usePolling(load, { active: true, intervalMs: busy ? MY_JOBS_POLL_MS : MY_JOBS_IDLE_POLL_MS });
  return { ...jobs, failing };
}
