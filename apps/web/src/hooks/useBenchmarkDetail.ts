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

  const reload = useCallback(async () => {
    const [b, s] = await Promise.allSettled([getBenchmark(id), getBenchmarkScorecard(id)]);
    if (!mounted.current) return;
    if (b.status === 'fulfilled') setBenchmark({ data: b.value, error: null });
    else setBenchmark((p) => ({ data: p.data, error: message(b.reason, 'Could not load the benchmark') }));
    if (s.status === 'fulfilled') setScorecard({ data: s.value, error: null });
    else setScorecard((p) => ({ data: p.data, error: message(s.reason, 'Could not load the scorecard') }));
    // The question texts and comparable benchmarks are loaded once per benchmark, and again when it ends.
    if (b.status === 'fulfilled') {
      const stamp = `${b.value.id}:${b.value.status}`;
      if (extrasFor.current !== stamp) {
        extrasFor.current = stamp;
        void loadExtras(b.value);
      }
    }
  }, [id, loadExtras]);

  useEffect(() => {
    setBenchmark({ data: undefined, error: null });
    setScorecard({ data: undefined, error: null });
    setQuestionText({});
    setCompareCandidates([]);
    extrasFor.current = null;
    void reload();
  }, [reload]);

  const live = benchmark.data ? isBenchmarkLive(benchmark.data.status) : false;

  useEffect(() => {
    if (!live) return;
    const timer = window.setInterval(() => void reload(), BENCHMARKS_POLL_MS);
    return () => window.clearInterval(timer);
  }, [live, reload]);

  return { benchmark, scorecard, questionText, compareCandidates, live, reload };
}
