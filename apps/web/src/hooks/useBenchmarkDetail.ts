// The data of the benchmark detail page (`/admin/settings/benchmarks/:id`,
// issue #253, docs/specs/BENCHMARKS.md §9, §11.3): the benchmark, its scorecard
// (live while it runs), the suite's question texts and the ended benchmarks on
// the same suite version (for "Compare with…"). The benchmark and the scorecard
// load on their own; the extras never block the page. While the benchmark is
// queued or running, it reloads every 5 s.
import { useCallback, useEffect, useRef, useState } from 'react';

import { getBenchmark, getBenchmarkScorecard, getBenchmarkSuiteQuestions, getBenchmarks } from '../services/benchmarks';
import type { BenchmarkScorecard } from '../types/benchmark-scorecard';
import { isBenchmarkLive, type BenchmarkDetail, type BenchmarkListItem } from '../types/benchmarks';
import { hasErrorStatus } from '../services/errorCodes';
import { usePolling } from './usePolling';
import { BENCHMARKS_POLL_MS, type Part } from './useBenchmarksOverview';

/** How many recent benchmarks of the suite "Compare with…" looks through. */
export const COMPARE_CANDIDATES_PAGE_SIZE = 50;

export interface BenchmarkDetailData {
  benchmark: Part<BenchmarkDetail>;
  scorecard: Part<BenchmarkScorecard>;
  /** Question id → question text; empty until (or unless) the suite's questions load. */
  questionText: Record<string, string>;
  /** Ended benchmarks on the same suite and version, newest first, without this one. */
  compareCandidates: BenchmarkListItem[];
  live: boolean;
  /** The polls fail: the connection is lost. */
  failing: boolean;
  reload: () => Promise<void>;
}

function message(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

export function useBenchmarkDetail(id: string): BenchmarkDetailData {
  const [benchmark, setBenchmark] = useState<Part<BenchmarkDetail>>({ data: undefined, error: null });
  const [scorecard, setScorecard] = useState<Part<BenchmarkScorecard>>({ data: undefined, error: null });
  const [questionText, setQuestionText] = useState<Record<string, string>>({});
  const [compareCandidates, setCompareCandidates] = useState<BenchmarkListItem[]>([]);
  /** A poll read only one of the two: go on until one reads both, also when the benchmark ended. */
  const [incomplete, setIncomplete] = useState(false);
  const mounted = useRef(true);
  const extrasFor = useRef<string | null>(null);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const loadExtras = useCallback(
    async (b: BenchmarkDetail) => {
      const [questions, list] = await Promise.allSettled([
        getBenchmarkSuiteQuestions(b.suiteKey),
        getBenchmarks({ page: 1, pageSize: COMPARE_CANDIDATES_PAGE_SIZE, suiteKey: b.suiteKey }),
      ]);
      if (!mounted.current) return;
      if (questions.status === 'fulfilled') {
        setQuestionText(Object.fromEntries(questions.value.questions.map((q) => [q.id, q.question])));
      }
      if (list.status === 'fulfilled') {
        setCompareCandidates(
          list.value.items.filter(
            (o) => o.id !== id && o.suiteKey === b.suiteKey && String(o.suiteVersion) === String(b.suiteVersion) && !isBenchmarkLive(o.status),
          ),
        );
      }
    },
    [id],
  );

  /** With `silent` (a poll), a part that fails keeps what it shows, and the read rejects. */
  const read = useCallback(async (silent: boolean) => {
    const [b, s] = await Promise.allSettled([getBenchmark(id), getBenchmarkScorecard(id)]);
    if (!mounted.current) return;
    if (b.status === 'fulfilled') setBenchmark({ data: b.value, error: null });
    // Deleted meanwhile: there is nothing left to follow.
    const gone = b.status === 'rejected' && hasErrorStatus(b.reason, 404);
    if (b.status === 'rejected' && (gone || !silent)) setBenchmark((p) => ({ data: gone ? undefined : p.data, error: message(b.reason, 'Could not load the benchmark') }));
    if (s.status === 'fulfilled') setScorecard({ data: s.value, error: null });
    else if (!silent) setScorecard((p) => ({ data: p.data, error: message(s.reason, 'Could not load the scorecard') }));
    // The question texts and comparable benchmarks are loaded once per benchmark, and again when it ends.
    if (b.status === 'fulfilled') {
      const stamp = `${b.value.id}:${b.value.status}`;
      if (extrasFor.current !== stamp) {
        extrasFor.current = stamp;
        void loadExtras(b.value);
      }
    }
    const failed = [b, s].find((r): r is PromiseRejectedResult => r.status === 'rejected');
    const again = silent && !gone && failed !== undefined;
    setIncomplete(again);
    if (again) throw failed.reason;
  }, [id, loadExtras]);
  const reload = useCallback(() => read(false), [read]);

  useEffect(() => {
    setBenchmark({ data: undefined, error: null });
    setScorecard({ data: undefined, error: null });
    setQuestionText({});
    setCompareCandidates([]);
    extrasFor.current = null;
    void reload();
  }, [reload]);

  const live = benchmark.data ? isBenchmarkLive(benchmark.data.status) : false;

  const { failing } = usePolling(() => read(true), { active: live || incomplete, intervalMs: BENCHMARKS_POLL_MS });

  return { benchmark, scorecard, questionText, compareCandidates, live, failing, reload };
}
