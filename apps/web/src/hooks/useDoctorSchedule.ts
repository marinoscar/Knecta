// The check-ups of one ontology that start by themselves (OD.13): the four
// switches, the times and the next check-ups. A switch is saved when it is
// changed; the API takes all four.
import { useCallback, useEffect, useRef, useState } from 'react';
import { getDoctorSchedule, putDoctorSchedule, type DoctorSchedule, type DoctorScheduleSwitches } from '../services/ontologyDoctor';

export interface DoctorScheduleState {
  schedule: DoctorSchedule | null;
  loading: boolean;
  /** The schedule could not be read. */
  error: string | null;
  /** The switch being saved. */
  saving: keyof DoctorScheduleSwitches | null;
  reload: () => Promise<void>;
  /** Rejects, with the switch back as it was, when the change was not saved. */
  change: (key: keyof DoctorScheduleSwitches, value: boolean) => Promise<void>;
}

export function useDoctorSchedule(ontologyId: string): DoctorScheduleState {
  const [schedule, setSchedule] = useState<DoctorSchedule | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState<keyof DoctorScheduleSwitches | null>(null);
  /** Raised by every request, so a late answer is dropped. */
  const request = useRef(0);

  const reload = useCallback(async () => {
    const id = ++request.current;
    setLoading(true);
    try {
      const result = await getDoctorSchedule(ontologyId);
      if (id !== request.current) return;
      setSchedule(result);
      setError(null);
    } catch (err) {
      if (id === request.current) setError(err instanceof Error ? err.message : 'Failed to load the schedule');
    } finally {
      if (id === request.current) setLoading(false);
    }
  }, [ontologyId]);

  useEffect(() => {
    void reload();
    return () => {
      request.current += 1;
    };
  }, [reload]);

  const change = async (key: keyof DoctorScheduleSwitches, value: boolean) => {
    if (!schedule) return;
    const id = ++request.current;
    const before = schedule;
    const { quickEnabled, fullEnabled, onChangeEnabled, emailEnabled } = before;
    setSaving(key);
    setSchedule({ ...before, [key]: value });
    try {
      const saved = await putDoctorSchedule(ontologyId, { quickEnabled, fullEnabled, onChangeEnabled, emailEnabled, [key]: value });
      if (id === request.current) setSchedule(saved);
    } catch (err) {
      if (id === request.current) setSchedule(before);
      throw err;
    } finally {
      if (id === request.current) setSaving(null);
    }
  };

  return { schedule, loading, error, saving, reload, change };
}
