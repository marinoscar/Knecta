// The period of a usage page: UTC days (`YYYY-MM-DD`), both included.
const DAY_MS = 86_400_000;
export const DEFAULT_PERIOD_DAYS = 30;
/** The API answers 400 past this. */
export const MAX_PERIOD_DAYS = 366;

export interface UsagePeriod {
  from: string;
  to: string;
}

const toMs = (day: string): number => Date.parse(`${day}T00:00:00Z`);

export function isDay(value: string | null | undefined): value is string {
  return Boolean(value && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(toMs(value)));
}

export function addDays(day: string, days: number): string {
  return new Date(toMs(day) + days * DAY_MS).toISOString().slice(0, 10);
}

/** Days in the period, the first and the last included. */
export function periodDays({ from, to }: UsagePeriod): number {
  return Math.round((toMs(to) - toMs(from)) / DAY_MS) + 1;
}

/** The last `days` days, today (UTC) included. */
export function lastDays(days: number, now: Date = new Date()): UsagePeriod {
  const to = now.toISOString().slice(0, 10);
  return { from: addDays(to, 1 - days), to };
}

/** The period the address holds; a missing or unreadable day takes the last 30 days'. */
export function periodFromParams(params: URLSearchParams, now?: Date): UsagePeriod {
  const from = params.get('from');
  const to = params.get('to');
  const end = isDay(to) ? to : lastDays(1, now).to;
  return { from: isDay(from) ? from : addDays(end, 1 - DEFAULT_PERIOD_DAYS), to: end };
}

/** What is wrong with the period, in the API's rules; null when it can be asked for. */
export function periodError(period: UsagePeriod): string | null {
  if (period.to < period.from) return 'On or after the first day';
  return periodDays(period) > MAX_PERIOD_DAYS ? `At most ${MAX_PERIOD_DAYS} days` : null;
}

/** `?from=…&to=…` with the days the address names, to carry the period to another page. */
export function periodSearch(params: URLSearchParams): string {
  const kept = new URLSearchParams();
  for (const key of ['from', 'to']) {
    const value = params.get(key);
    if (isDay(value)) kept.set(key, value);
  }
  const text = kept.toString();
  return text ? `?${text}` : '';
}

const SHORT = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const LONG = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

/** "Dec 25". */
export const formatDay = (day: string): string => SHORT.format(toMs(day));
/** "Dec 25, 2026". */
export const formatDayLong = (day: string): string => LONG.format(toMs(day));
/** "Nov 26, 2026 to Dec 25, 2026". */
export const formatPeriod = ({ from, to }: UsagePeriod): string => (from === to ? formatDayLong(from) : `${formatDayLong(from)} to ${formatDayLong(to)}`);
