// One page (50) of an ontology's Doctor check-ups, newest first. `version`
// changes when a check-up starts or ends, so the page is read again; the shown
// rows stay until the answer is in.
import { useCallback, useEffect, useRef, useState } from 'react';
import { listDoctorRuns, type DoctorRunPage } from '../services/ontologyDoctor';

export interface DoctorRunsState {
  data: DoctorRunPage | null;
  loading: boolean;
  error: string | null;
  retry: () => void;
}

export function useDoctorRuns(ontologyId: string, page: number, version: string): DoctorRunsState {
  const [data, setData] = useState<DoctorRunPage | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const request = useRef(0);

  const load = useCallback(async () => {
    const id = ++request.current;
    setLoading(true);
    setError(null);
    try {
      const result = await listDoctorRuns(ontologyId, page);
      if (id === request.current) setData(result);
    } catch (err) {
      if (id === request.current) setError(err instanceof Error ? err.message : 'Failed to load the check-ups');
    } finally {
      if (id === request.current) setLoading(false);
    }
  }, [ontologyId, page]);

  useEffect(() => {
    void load();
    return () => {
      request.current += 1;
    };
  }, [load, version]);

  return { data, loading, error, retry: () => void load() };
}
