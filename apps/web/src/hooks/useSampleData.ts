import { useCallback, useEffect, useState } from 'react';

import { getSampleData } from '../services/sampleData';
import type { SampleDataView } from '../types/sampleData';
import { usePolling } from './usePolling';

/** The sample data (#1007), read again every few seconds while it is being installed or removed. */
export function useSampleData() {
  const [view, setView] = useState<SampleDataView | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      setView(await getSampleData());
      setError(null);
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : 'Could not load the sample data');
    }
  }, []);

  useEffect(() => void reload(), [reload]);

  const busy = view?.state === 'installing' || view?.state === 'removing';
  const { failing, lastSuccessAt } = usePolling(async () => setView(await getSampleData()), { active: busy });

  return { view, setView, error, reload, busy, failing, lastSuccessAt };
}
