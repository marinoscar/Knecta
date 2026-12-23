/** Dates and durations as the Doctor tab writes them, in the reader's time zone. */

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
const DAY_MS = 86_400_000;

/** "on 20 Dec" (with the year when it is another one). */
export function formatDay(iso: string, now: Date = new Date()): string {
  const d = new Date(iso);
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}) });
}

/** "today at 06:12", "yesterday at 06:10", "tomorrow at 06:00", "on 20 Dec at 06:12". */
export function formatWhen(iso: string, now: Date = new Date()): string {
  const d = new Date(iso);
  const time = d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  // Rounded: a day with a clock change is not 24 hours long.
  const days = Math.round((startOfDay(d) - startOfDay(now)) / DAY_MS);
  const day = days === 0 ? 'today' : days === -1 ? 'yesterday' : days === 1 ? 'tomorrow' : `on ${formatDay(iso, now)}`;
  return `${day} at ${time}`;
}

/** The same moment as a table entry: "Today, 06:12", "20 Dec, 02:00". */
export function formatRowTime(iso: string, now: Date = new Date()): string {
  const text = formatWhen(iso, now).replace(/^on /, '').replace(' at ', ', ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** "41 seconds", "2 min 5 s". */
export function formatDuration(ms: number): string {
  const s = Math.max(1, Math.round(ms / 1000));
  if (s < 60) return `${s} ${s === 1 ? 'second' : 'seconds'}`;
  return s % 60 === 0 ? `${Math.floor(s / 60)} min` : `${Math.floor(s / 60)} min ${s % 60} s`;
}
