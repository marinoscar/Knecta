// The findings of one Doctor run, one page (50) at a time, worst first. A new
// run or filter starts at page 1; the shown list stays until the answer is in.
import { useCallback, useEffect, useRef, useState } from 'react';
import { listDoctorFindings, type DoctorFinding, type DoctorFindingGroup, type DoctorSeverity } from '../services/ontologyDoctor';

export interface DoctorFindingsState {
  items: DoctorFinding[];
  total: number;
  groups: DoctorFindingGroup[];
  /** The run and filter the items belong to; null before the first answer. */
  shown: { runId: string; severity: DoctorSeverity | null } | null;
  loading: boolean;
  error: string | null;
  loadMore: () => void;
  retry: () => void;
}

const EMPTY = { items: [] as DoctorFinding[], total: 0, page: 0, groups: [] as DoctorFindingGroup[], shown: null as DoctorFindingsState['shown'] };

export function useDoctorFindings(ontologyId: string, runId: string | null, severity: DoctorSeverity | null): DoctorFindingsState {
  const [data, setData] = useState(EMPTY);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const request = useRef(0);

  const load = useCallback(
    async (page: number) => {
      const id = ++request.current;
      if (!runId) return;
      setLoading(true);
      setError(null);
      try {
        const result = await listDoctorFindings(ontologyId, runId, { ...(severity ? { severity: [severity] } : {}), page });
        if (id !== request.current) return;
        setData((prev) => {
          const seen = new Set(page === 1 ? [] : prev.items.map((f) => f.id));
          return {
            items: page === 1 ? result.items : [...prev.items, ...result.items.filter((f) => !seen.has(f.id))],
            total: result.total,
            page,
            groups: result.groups,
            shown: { runId, severity },
          };
        });
      } catch (err) {
        if (id === request.current) setError(err instanceof Error ? err.message : 'Failed to load the findings');
      } finally {
        if (id === request.current) setLoading(false);
      }
    },
    [ontologyId, runId, severity],
  );

  useEffect(() => {
    void load(1);
    return () => {
      request.current += 1;
    };
  }, [load]);

  const sameList = !!data.shown && data.shown.runId === runId && data.shown.severity === severity;
  const nextPage = sameList ? data.page + 1 : 1;
  return {
    items: data.items,
    total: data.total,
    groups: data.groups,
    shown: data.shown,
    loading,
    error,
    loadMore: () => void load(nextPage),
    retry: () => void load(nextPage),
  };
}
