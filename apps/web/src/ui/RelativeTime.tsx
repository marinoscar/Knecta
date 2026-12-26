import { TimeElement } from './TimeElement';
import { NO_DATE, formatRelative } from './time';
import { toValidDate, useDisplayTimeZone, type DateInput } from './timeZone';
import { useMinuteTick } from './useMinuteTick';

export interface RelativeTimeProps {
  value: DateInput;
  /** Words before the time, such as "Updated". */
  prefix?: string;
  /** `false` inside a link or a button: no focus stop, the exact time is the `title`. */
  interactive?: boolean;
}

/** "5 min ago", "yesterday 17:40": refreshed every minute, in the display zone. */
export function RelativeTime({ value, prefix, interactive = true }: RelativeTimeProps) {
  const timeZone = useDisplayTimeZone();
  useMinuteTick();

  const date = toValidDate(value);
  const text = date ? formatRelative(date, undefined, { timeZone }) : NO_DATE;
  const full = prefix ? `${prefix} ${text}` : text;
  if (!date) return <>{full}</>;
  return <TimeElement date={date} timeZone={timeZone} text={full} interactive={interactive} />;
}
