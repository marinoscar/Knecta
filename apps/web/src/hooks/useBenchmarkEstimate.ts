// The new benchmark form's side panel (BM.15, #252): `POST /api/benchmarks/estimate`
// for the form as it stands, refreshed `ESTIMATE_DEBOUNCE_MS` after the last
// change. A late answer to an older body never replaces a newer one.
import { useEffect, useRef, useState } from 'react';

import { estimateBenchmark } from '../services/benchmarks';
import type { BenchmarkEstimate, EstimateBenchmarkBody } from '../types/benchmarks';

export const ESTIMATE_DEBOUNCE_MS = 500;

export interface BenchmarkEstimateState {
  estimate: BenchmarkEstimate | null;
  /** A request is waiting or under way for the current body. */
  loading: boolean;
  error: string | null;
  /** What `error` was made from, for a caller that has a plainer sentence for its code. */
  cause?: unknown;
}

/** `body` null: the form is not complete enough to estimate; the last estimate is cleared. */
export function useBenchmarkEstimate(body: EstimateBenchmarkBody | null): BenchmarkEstimateState {
  const key = body ? JSON.stringify(body) : null;
  const [state, setState] = useState<BenchmarkEstimateState>({ estimate: null, loading: false, error: null });
  const seq = useRef(0);

  useEffect(() => {
    const mine = ++seq.current;
    if (key === null) {
      setState({ estimate: null, loading: false, error: null });
      return;
    }
    setState((s) => ({ ...s, loading: true, error: null }));
    const timer = setTimeout(() => {
      estimateBenchmark(JSON.parse(key) as EstimateBenchmarkBody)
        .then((estimate) => {
          if (seq.current === mine) setState({ estimate, loading: false, error: null });
        })
        .catch((err: unknown) => {
          if (seq.current === mine) {
            setState({ estimate: null, loading: false, error: err instanceof Error && err.message ? err.message : 'Could not estimate this benchmark', cause: err });
          }
        });
    }, ESTIMATE_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [key]);

  return state;
}
