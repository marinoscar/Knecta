// The titles of every suite the viewer can see (issue #303): built-in suites,
// public packs and ontology suites, whose title is the ontology's name. Pages
// that only know a benchmark's suite key (detail, compare) name the suite
// with it. Loaded once; a failed list only falls back to the key.
import { useEffect, useState } from 'react';

import type { SuiteTitle } from '../components/benchmarks/format';
import { getBenchmarkSuites, getOntologyBenchmarkSuites } from '../services/benchmarks';

/** A call that throws before returning a promise counts as a failed list. */
function attempt<T>(load: () => Promise<T>): Promise<T> {
  try {
    return Promise.resolve(load());
  } catch (err) {
    return Promise.reject(err);
  }
}

/** `undefined` while loading; the suites that loaded otherwise. */
export function useBenchmarkSuiteTitles(): SuiteTitle[] | undefined {
  const [titles, setTitles] = useState<SuiteTitle[] | undefined>(undefined);
  useEffect(() => {
    let live = true;
    void Promise.allSettled([attempt(() => getBenchmarkSuites()), attempt(() => getOntologyBenchmarkSuites())]).then((results) => {
      if (!live) return;
      setTitles(results.flatMap((r) => (r.status === 'fulfilled' && Array.isArray(r.value) ? r.value.map((s) => ({ key: s.key, title: s.title })) : [])));
    });
    return () => {
      live = false;
    };
  }, []);
  return titles;
}
