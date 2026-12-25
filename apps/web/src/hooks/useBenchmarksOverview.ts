// The data of the Benchmarks landing page (`/admin/settings/benchmarks`, issue #250):
// the suites, the answer benchmarks and the last component-check run of the
// first installed suite. Each part loads on its own, so one failing endpoint
// leaves the others on screen. While anything is live (a benchmark queued or
// running, a check run under way, a suite installing) it reloads every 5 s.
import { useCallback, useEffect, useRef, useState } from 'react';

import { usePolling } from './usePolling';
import { getBenchmarkSuites, getBenchmarks, getLatestBenchmarkChecks, getOntologyBenchmarkSuites } from '../services/benchmarks';
import {
  SUITE_BUSY_STATES,
  isBenchmarkLive,
  isCheckRunLive,
  type BenchmarkCheckRun,
  type BenchmarkListItem,
  type BenchmarkOntologySuite,
  type BenchmarkSuite,
} from '../types/benchmarks';

export const BENCHMARKS_POLL_MS = 5000;
/** The landing page shows the newest benchmarks only. */
export const BENCHMARKS_PAGE_SIZE = 20;

/** One part of the page: its data, or why it failed. `undefined` data means not loaded yet. */
export interface Part<T> {
  data: T | undefined;
  error: string | null;
}

export interface BenchmarksOverview {
  suites: Part<BenchmarkSuite[]>;
  /** Ontologies as suites (BM.20); empty without `ontologies:read`. */
  ontologySuites: Part<BenchmarkOntologySuite[]>;
  benchmarks: Part<BenchmarkListItem[]> & { total: number };
  /** `data: null`: the suite never ran its checks. */
  checks: Part<BenchmarkCheckRun | null>;
  /** The suite the component checks are about: the first installed one. */
  checksSuite: BenchmarkSuite | null;
  /** Something is under way: the page polls. */
  live: boolean;
  /** The polls fail: the connection is lost. */
  failing: boolean;
  reload: () => Promise<void>;
  /** Replace the check run after "Run checks" (polling takes over from there). */
  setChecks: (run: BenchmarkCheckRun) => void;
}

function message(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

/** An installed suite: ready, with factory or modified semantics. */
export function isSuiteInstalled(suite: BenchmarkSuite): boolean {
  return suite.state === 'factory' || suite.state === 'modified' || suite.state === 'ready';
}

export function useBenchmarksOverview(): BenchmarksOverview {
  const [suites, setSuites] = useState<Part<BenchmarkSuite[]>>({ data: undefined, error: null });
  const [ontologySuites, setOntologySuites] = useState<Part<BenchmarkOntologySuite[]>>({ data: undefined, error: null });
  const [benchmarks, setBenchmarks] = useState<Part<BenchmarkListItem[]> & { total: number }>({ data: undefined, error: null, total: 0 });
  const [checks, setChecksPart] = useState<Part<BenchmarkCheckRun | null>>({ data: undefined, error: null });
  /** A poll read only some parts: go on until one reads them all, also when nothing runs any more. */
  const [incomplete, setIncomplete] = useState(false);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  /** With `silent` (a poll), a part that fails keeps what it shows, and the read rejects. */
  const read = useCallback(async (silent: boolean) => {
    /** Why a part that says what runs failed. */
    let failure: { reason: unknown } | null = null;
    const [suitesResult, benchmarksResult, ontologyResult] = await Promise.allSettled([
      getBenchmarkSuites(),
      getBenchmarks({ page: 1, pageSize: BENCHMARKS_PAGE_SIZE }),
      getOntologyBenchmarkSuites(),
    ]);
    if (!mounted.current) return;

    if (ontologyResult.status === 'fulfilled') {
      setOntologySuites({ data: ontologyResult.value, error: null });
    } else if (!silent) {
      setOntologySuites((s) => ({ data: s.data, error: message(ontologyResult.reason, 'Could not load the ontology suites') }));
    }

    let checksKey: string | null = null;
    if (suitesResult.status === 'fulfilled') {
      setSuites({ data: suitesResult.value, error: null });
      checksKey = suitesResult.value.find(isSuiteInstalled)?.key ?? null;
    } else {
      failure = { reason: suitesResult.reason };
      if (!silent) setSuites((s) => ({ data: s.data, error: message(suitesResult.reason, 'Could not load the suites') }));
    }

    if (benchmarksResult.status === 'fulfilled') {
      setBenchmarks({ data: benchmarksResult.value.items, error: null, total: benchmarksResult.value.total });
    } else {
      failure ??= { reason: benchmarksResult.reason };
      if (!silent) setBenchmarks((b) => ({ ...b, error: message(benchmarksResult.reason, 'Could not load the benchmarks') }));
    }

    if (suitesResult.status === 'fulfilled' && !checksKey) setChecksPart({ data: null, error: null });
    if (checksKey) {
      try {
        const run = await getLatestBenchmarkChecks(checksKey);
        if (mounted.current) setChecksPart({ data: run, error: null });
      } catch (err) {
        failure ??= { reason: err };
        if (mounted.current && !silent) setChecksPart((c) => ({ data: c.data, error: message(err, 'Could not load the component checks') }));
      }
    }
    if (!silent) {
      // What failed says so on screen, with a Retry.
      setIncomplete(false);
      return;
    }
    setIncomplete(failure !== null);
    if (failure) throw failure.reason;
  }, []);
  const reload = useCallback(() => read(false), [read]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const live =
    (benchmarks.data ?? []).some((b) => isBenchmarkLive(b.status)) ||
    (checks.data ? isCheckRunLive(checks.data.status) : false) ||
    (suites.data ?? []).some((s) => SUITE_BUSY_STATES.includes(s.state));

  const { failing } = usePolling(() => read(true), { active: live || incomplete, intervalMs: BENCHMARKS_POLL_MS });

  const setChecks = useCallback((run: BenchmarkCheckRun) => setChecksPart({ data: run, error: null }), []);
  const checksSuite = (suites.data ?? []).find(isSuiteInstalled) ?? null;

  return { suites, ontologySuites, benchmarks, checks, checksSuite, live, failing, reload, setChecks };
}
