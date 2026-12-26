// The two routes of the check-up schedule of all ontologies, for tests. The
// preview is a table of answers: the server computes runs, never the web app.
import { http, HttpResponse } from 'msw';
import type { DoctorGlobalSchedule, DoctorSchedulePreview } from '../../services/ontologyDoctor';
import { server } from './server';

/** Saturday, 2026-12-26, 18:00 UTC: 12:00 in Mexico City, 19:00 in Madrid. */
export const SCHEDULE_NOW = new Date('2026-12-26T18:00:00Z');

const answer = (nextRunAt: string, adjusted: DoctorSchedulePreview['adjusted'] = 'none'): DoctorSchedulePreview => ({
  nextRunAt,
  utcTime: nextRunAt.slice(11, 16),
  utcWeekday: new Date(nextRunAt).getUTCDay(),
  adjusted,
});

/** By `time zone weekday`. */
export const PREVIEWS: Record<string, DoctorSchedulePreview> = {
  '06:00 America/Mexico_City ': answer('2026-12-27T12:00:00.000Z'),
  '06:00 UTC ': answer('2026-12-27T06:00:00.000Z'),
  '07:30 America/Mexico_City ': answer('2026-12-27T13:30:00.000Z'),
  '07:30 Europe/Madrid ': answer('2026-12-27T06:30:00.000Z'),
  '07:30 UTC ': answer('2026-12-27T07:30:00.000Z'),
  '06:00 Europe/Madrid ': answer('2026-12-27T05:00:00.000Z'),
  '02:00 Europe/Madrid 0': answer('2026-12-27T01:00:00.000Z'),
  '02:00 Europe/Madrid 3': answer('2026-12-30T01:00:00.000Z'),
  '02:00 America/Mexico_City 0': answer('2026-12-27T08:00:00.000Z'),
  '02:00 UTC 0': answer('2026-12-27T02:00:00.000Z'),
  '02:30 Europe/Madrid 0': answer('2027-03-28T01:30:00.000Z', 'skipped'),
  '02:15 Europe/Madrid 0': answer('2026-10-25T00:15:00.000Z', 'repeated'),
};

export function globalSchedule(over: { quick?: Partial<DoctorGlobalSchedule['quick']>; full?: Partial<DoctorGlobalSchedule['full']> } = {}): DoctorGlobalSchedule {
  const base = { source: 'default' as const, changedBy: null, changedAt: null, nextRunAt: '2026-12-27T06:00:00.000Z', utcTime: '06:00' };
  return {
    enabled: true,
    quick: { ...base, time: '06:00', timeZone: 'UTC', ...over.quick },
    full: { ...base, time: '02:00', timeZone: 'UTC', weekday: 0, utcWeekday: 0, ...over.full },
  };
}

/** Serve `schedule()` and the previews; returns the preview queries asked for. */
export function serveDoctorSchedule(schedule: () => DoctorGlobalSchedule = () => globalSchedule()) {
  const asked: string[] = [];
  server.use(
    http.get('*/api/ontology-doctor/schedule', () => HttpResponse.json({ data: schedule() })),
    http.get('*/api/ontology-doctor/schedule/preview', ({ request }) => {
      const query = new URL(request.url).searchParams;
      const key = `${query.get('time')} ${query.get('timeZone')} ${query.get('weekday') ?? ''}`;
      asked.push(key);
      const preview = PREVIEWS[key];
      return preview ? HttpResponse.json({ data: preview }) : HttpResponse.json({ message: `No preview for ${key}` }, { status: 400 });
    }),
  );
  return asked;
}
