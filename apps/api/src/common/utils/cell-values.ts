/**
 * The values of an imported file as values of a column type (#1134). Each `as…`
 * function returns the value as it is written, or `undefined` when the type
 * cannot hold it without changing it: never a rounded or a guessed one. The
 * type guessing of the parser and the Parquet writer share these rules.
 */

const INT64_MIN = -(2n ** 63n);
const INT64_MAX = 2n ** 63n - 1n;

const NUMBER_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
const WHOLE_RE = /^([+-]?\d+)(?:\.0*)?$/;

/** A cell with nothing in it; every type but text reads it as empty. */
export const isBlank = (value: unknown): boolean =>
  value === null || value === undefined || (typeof value === 'string' && value.trim() === '');

export function asBoolean(value: unknown): boolean | undefined {
  switch (String(value).trim().toLowerCase()) {
    case 'true':
    case '1':
    case 'yes':
      return true;
    case 'false':
    case '0':
    case 'no':
      return false;
    default:
      return undefined;
  }
}

/** The digits and exponent of a decimal, whatever way it is written. */
function decimalOf(text: string): string {
  const [, sign, whole, fraction = '', exponent = '0'] = /^([+-]?)(\d*)(?:\.(\d*))?(?:e([+-]?\d+))?$/i.exec(text)!;
  const digits = (whole + fraction).replace(/^0+/, '');
  const significant = digits.replace(/0+$/, '');
  if (!significant) return '0';
  return `${sign === '-' ? '-' : ''}${significant}e${Number(exponent) - fraction.length + digits.length - significant.length}`;
}

/** Whether a double holds the number written here, so that it reads back the same. */
export function keptAsDouble(text: string): boolean {
  const number = Number(text);
  if (!Number.isFinite(number)) return false;
  // Up to 15 digits always come back as they were written
  if (text.length <= 15 && !/e/i.test(text)) return true;
  return decimalOf(text) === decimalOf(String(number));
}

export function asBigint(value: unknown): string | undefined {
  if (typeof value === 'boolean') return value ? '1' : '0';
  let text = String(value).trim();
  if (typeof value !== 'number' && /e/i.test(text)) {
    if (!NUMBER_RE.test(text) || !Number.isSafeInteger(Number(text)) || !keptAsDouble(text)) return undefined;
    text = String(Number(text));
  }
  if (typeof value === 'number') {
    if (!Number.isInteger(value)) return undefined;
    text = BigInt(value).toString();
  }
  const whole = WHOLE_RE.exec(text);
  if (!whole) return undefined;
  const integer = BigInt(whole[1]);
  return integer < INT64_MIN || integer > INT64_MAX ? undefined : integer.toString();
}

export function asDouble(value: unknown): string | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : undefined;
  if (typeof value === 'boolean') return value ? '1' : '0';
  const text = String(value).trim();
  return NUMBER_RE.test(text) && keptAsDouble(text) ? String(Number(text)) : undefined;
}

const DAY = '(\\d{4})-(\\d{2})-(\\d{2})';
const ISO_RE = new RegExp(`^${DAY}(?:[T ](\\d{2}):(\\d{2})(?::(\\d{2})(?:\\.(\\d+))?)?(?:\\s?(Z|[+-]\\d{2}(?::?\\d{2})?))?)?$`, 'i');
/** Month first, with a year of four digits. */
const SLASH_RE = /^(\d{1,2})([/-])(\d{1,2})\2(\d{4})(?: (\d{1,2}):(\d{2})(?::(\d{2}))?)?$/;

interface Moment {
  /** UTC milliseconds of the date and time, without the fraction of the second. */
  time: number;
  /** Digits after the second, at most six. */
  fraction: string;
}

function momentOf(year: number, month: number, day: number, hour: number, minute: number, second: number): number | undefined {
  if (year < 1 || hour > 23 || minute > 59 || second > 59) return undefined;
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  // 30 February rolls over into March
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return undefined;
  return date.setUTCHours(hour, minute, second);
}

function readMoment(value: unknown): Moment | undefined {
  const text = String(value).trim();
  const iso = ISO_RE.exec(text);
  if (iso) {
    const [, year, month, day, hour = '0', minute = '0', second = '0', digits = '', zone] = iso;
    const fraction = digits.replace(/0+$/, '');
    // A timestamp holds microseconds
    if (fraction.length > 6) return undefined;
    let time = momentOf(+year, +month, +day, +hour, +minute, +second);
    if (time === undefined) return undefined;
    if (zone && zone.toUpperCase() !== 'Z') {
      const [hours, minutes = '0'] = [zone.slice(1, 3), zone.slice(3).replace(':', '') || undefined];
      time -= (zone[0] === '-' ? -1 : 1) * (+hours * 60 + +minutes) * 60_000;
    }
    return { time, fraction };
  }
  const slash = SLASH_RE.exec(text);
  if (!slash) return undefined;
  const [, month, , day, year, hour = '0', minute = '0', second = '0'] = slash;
  const time = momentOf(+year, +month, +day, +hour, +minute, +second);
  return time === undefined ? undefined : { time, fraction: '' };
}

const written = (time: number) => new Date(time).toISOString().replace('T', ' ').slice(0, -5);

/** `YYYY-MM-DD`; a time of day other than midnight would be lost, so it does not fit. */
export function asDate(value: unknown): string | undefined {
  const moment = readMoment(value);
  if (!moment || moment.fraction || moment.time % 86_400_000 !== 0) return undefined;
  return written(moment.time).slice(0, 10);
}

/** `YYYY-MM-DD HH:MM:SS[.ffffff]`; a time with a zone is turned into UTC. */
export function asTimestamp(value: unknown): string | undefined {
  const moment = readMoment(value);
  if (!moment) return undefined;
  return moment.fraction ? `${written(moment.time)}.${moment.fraction}` : written(moment.time);
}

// ─── Guessing ───────────────────────────────────────────────────────────────

/** A number as a file writes it that loses nothing as one: `007` is text. */
const PLAIN_RE = /^-?(?:0|[1-9]\d*)(\.\d+)?$/;
const ISO_TIME_RE = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/;
const ISO_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** The type that holds every value of a column, given one value at a time. */
export class ColumnTypeGuess {
  private seen = false;
  private boolean = true;
  private bigint = true;
  private double = true;
  private timestamp = true;
  private date = true;
  private slashDates = false;
  /** A day above 12 shows that the month comes first. */
  private monthFirst = false;

  add(value: unknown): void {
    if (isBlank(value)) return;
    this.seen = true;
    const text = String(value).trim();
    if (this.boolean) this.boolean = asBoolean(value) !== undefined;
    if (typeof value === 'number') {
      this.bigint &&= Number.isSafeInteger(value);
      this.double &&= Number.isFinite(value);
      this.timestamp = this.date = false;
      return;
    }
    if (this.bigint || this.double) {
      const plain = PLAIN_RE.exec(text);
      // A whole number too large to keep exactly is text, also beside decimals
      const exact = plain !== null && (plain[1] ? keptAsDouble(text) : Number.isSafeInteger(Number(text)));
      this.bigint &&= exact && !plain![1];
      this.double &&= exact;
    }
    if (this.timestamp) this.timestamp = ISO_TIME_RE.test(text) && asTimestamp(text) !== undefined;
    if (this.date) {
      const slash = SLASH_RE.exec(text);
      this.date = (ISO_DAY_RE.test(text) || (slash !== null && slash[5] === undefined)) && asDate(text) !== undefined;
      if (this.date && slash) {
        this.slashDates = true;
        this.monthFirst ||= Number(slash[3]) > 12;
      }
    }
  }

  get type(): 'VARCHAR' | 'BOOLEAN' | 'BIGINT' | 'DOUBLE' | 'TIMESTAMP' | 'DATE' {
    if (!this.seen) return 'VARCHAR';
    if (this.boolean) return 'BOOLEAN';
    if (this.bigint) return 'BIGINT';
    if (this.double) return 'DOUBLE';
    if (this.timestamp) return 'TIMESTAMP';
    // Without a day above 12, day-first and month-first dates look the same
    if (this.date && (!this.slashDates || this.monthFirst)) return 'DATE';
    return 'VARCHAR';
  }
}
