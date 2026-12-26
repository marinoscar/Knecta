import { TimeElement } from './TimeElement';
import { NO_DATE, formatDate, formatDateTime, formatDayTime, formatTime } from './time';
import { toValidDate, useDisplayTimeZone, type DateInput } from './timeZone';
import { useMinuteTick } from './useMinuteTick';

export interface DateTimeProps {
  value: DateInput;
  format?: 'dateTime' | 'date' | 'time' | 'dayTime';
  /** `false` inside a link or a button: no focus stop, the exact time is the `title`. */
  interactive?: boolean;
}

/** A fixed or planned moment in the display zone. */
export function DateTime({ value, format = 'dateTime', interactive = true }: DateTimeProps) {
  const timeZone = useDisplayTimeZone();
  // "today" and "tomorrow" turn over at midnight.
  useMinuteTick(format === 'dayTime');

  const date = toValidDate(value);
  if (!date) return <>{NO_DATE}</>;

  const options = { timeZone };
  const text =
    format === 'date'
      ? formatDate(date, options)
      : format === 'time'
        ? formatTime(date, options)
        : format === 'dayTime'
          ? formatDayTime(date, undefined, options)
          : formatDateTime(date, options);
  return <TimeElement date={date} timeZone={timeZone} text={text} interactive={interactive} />;
}
