/**
 * This person's latest Excel job of one kind on a subject: read when the page
 * opens, followed every 3 seconds while it runs, stopped on request. A 404 ends
 * it quietly: it is no longer kept.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { usePolling } from '../../hooks/usePolling';
import { cancelExcelJob, getExcelJob, getLatestExcelJob, type ExcelJob, type ExcelJobKind, type ExcelJobStarted, type ExcelRoutes } from '../../services/excelWorkbooks';
import { hasErrorCode } from '../../services/errorCodes';
import { isExcelLive } from './excelText';

export interface ExcelJobHandle {
  job: ExcelJob | null;
  live: boolean;
  /** Show `ConnectionNotice`. */
  failing: boolean;
  lastSuccessAt: number | null;
  /** Follows a job known by id (a `?excel=` link). Resolves to it, or null when it is gone. */
  show: (jobId: string) => Promise<ExcelJob | null>;
  /** Starts a job; when one runs already, that one is followed instead. */
  start: (request: () => Promise<ExcelJobStarted>) => Promise<string>;
  stop: () => Promise<void>;
  clear: () => void;
}

const placeholder = (kind: ExcelJobKind, { jobId, progress }: ExcelJobStarted): ExcelJob => ({ jobId, kind, progress, report: null, file: null });

/** `enabled` false (no permission): nothing is read. */
export function useExcelJob(routes: ExcelRoutes, kind: ExcelJobKind, enabled = true): ExcelJobHandle {
  const [job, setJob] = useState<ExcelJob | null>(null);
  const base = routes.base;
  const latestRoutes = useRef(routes);
  latestRoutes.current = routes;
  /** Raised when another job may take the place of this one: an answer about the old one is then too late. */
  const round = useRef(0);

  useEffect(() => {
    setJob(null);
    const mine = ++round.current;
    if (enabled) {
      getLatestExcelJob(latestRoutes.current, kind)
        .then((latest) => {
          if (mine === round.current) setJob(latest);
        })
        // Not knowing says nothing: the work goes on, and starting one again joins it
        .catch(() => undefined);
    }
    return () => {
      round.current += 1;
    };
  }, [base, kind, enabled]);

  const check = useCallback(async (jobId: string) => {
    const mine = round.current;
    const next = await getExcelJob(latestRoutes.current, jobId);
    if (mine === round.current) setJob(next);
  }, []);

  const jobId = job?.jobId ?? null;
  const live = isExcelLive(job);
  const { failing, lastSuccessAt } = usePolling(() => (jobId ? check(jobId) : undefined), { active: live });

  const show = useCallback(async (id: string) => {
    const mine = ++round.current;
    const next = await getExcelJob(latestRoutes.current, id);
    if (mine === round.current && next && next.kind === kind) setJob(next);
    return next;
  }, [kind]);

  const start = useCallback(
    async (request: () => Promise<ExcelJobStarted>) => {
      const mine = ++round.current;
      let next: ExcelJob | null;
      try {
        next = placeholder(kind, await request());
      } catch (err) {
        if (!hasErrorCode(err, 'EXCEL_JOB_RUNNING')) throw err;
        const running = (err as { details?: { jobId?: string | null } }).details?.jobId;
        next = running ? await getExcelJob(latestRoutes.current, running) : await getLatestExcelJob(latestRoutes.current, kind);
        // A job of another kind is not this one: say that work is going on. So is a
        // job that is not named and whose latest one here has ended: that one is older
        if (!next || next.kind !== kind || (!running && !isExcelLive(next))) throw err;
      }
      if (mine === round.current) {
        setJob(next);
        // A job with little to do has ended before the first poll
        check(next.jobId).catch(() => undefined);
      }
      return next.jobId;
    },
    [kind, check],
  );

  const stop = useCallback(async () => {
    if (!jobId) return;
    try {
      const { progress } = await cancelExcelJob(latestRoutes.current, jobId);
      setJob((cur) => (cur?.jobId === jobId && isExcelLive({ ...cur, progress }) ? { ...cur, progress } : cur));
    } catch (err) {
      if (!hasErrorCode(err, 'EXCEL_JOB_NOT_RUNNING')) throw err;
    }
    await check(jobId).catch(() => undefined);
  }, [jobId, check]);

  const clear = useCallback(() => {
    round.current += 1;
    setJob(null);
  }, []);

  return { job, live, failing, lastSuccessAt, show, start, stop, clear };
}

/** The jobs a person closed on this browser, so they do not come back. */
const storeKey = (base: string) => `knecta.excel.closed.${base}`;

export function readClosed(base: string): string[] {
  try {
    const list = JSON.parse(window.localStorage.getItem(storeKey(base)) ?? '[]') as unknown;
    return Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export function writeClosed(base: string, jobId: string): void {
  try {
    window.localStorage.setItem(storeKey(base), JSON.stringify([...readClosed(base).filter((x) => x !== jobId), jobId].slice(-20)));
  } catch {
    // A full or blocked storage only means the card shows again
  }
}

export function forgetClosed(base: string, jobId: string): void {
  try {
    window.localStorage.setItem(storeKey(base), JSON.stringify(readClosed(base).filter((x) => x !== jobId)));
  } catch {
    // As above
  }
}
