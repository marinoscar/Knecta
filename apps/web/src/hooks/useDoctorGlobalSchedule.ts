// The check-up schedule of all ontologies (TZ.9, #1159): who set it, and the
// next run of a time and zone that may not be saved yet. The server works out
// every run; nothing is computed here.
import { useCallback, useEffect, useState } from 'react';
import {
  getGlobalDoctorSchedule,
  previewDoctorSchedule,
  type DoctorGlobalSchedule,
  type DoctorSchedulePreview,
} from '../services/ontologyDoctor';

const PREVIEW_DELAY_MS = 300;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

const messageOf = (err: unknown, fallback: string) => (err instanceof Error ? err.message : fallback);

export function useDoctorGlobalSchedule() {
  const [schedule, setSchedule] = useState<DoctorGlobalSchedule | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      setSchedule(await getGlobalDoctorSchedule());
      setError(null);
    } catch (err) {
      setError(messageOf(err, 'The schedule could not be read'));
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  return { schedule, error, reload };
}

/** The next run of `time` in `timeZone`; null until the server has answered for these values. */
export function useDoctorSchedulePreview(time: string, timeZone: string, weekday?: number) {
  const key = `${time} ${timeZone} ${weekday ?? ''}`;
  const [answer, setAnswer] = useState<{ key: string; preview: DoctorSchedulePreview | null; error: string | null } | null>(null);

  useEffect(() => {
    if (!TIME.test(time)) return;
    let stale = false;
    const timer = setTimeout(() => {
      previewDoctorSchedule(time, timeZone, weekday).then(
        (preview) => {
          if (!stale) setAnswer({ key, preview, error: null });
        },
        (err: unknown) => {
          if (!stale) setAnswer({ key, preview: null, error: messageOf(err, 'The next run could not be worked out') });
        },
      );
    }, PREVIEW_DELAY_MS);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [key, time, timeZone, weekday]);

  const current = answer?.key === key ? answer : null;
  return { preview: current?.preview ?? null, error: current?.error ?? null };
}
