/**
 * The only place the CLI formats a date (TZ.11, `docs/specs/TIME-ZONES.md`,
 * "Command line"): `2026-12-26 09:14 America/Mexico_City`, or with `--utc`
 * `2026-12-26 15:14 UTC`. The zone is the profile's, else the machine's.
 * `--json` output and files are the API's own text and never pass through here.
 */
import { apiRequest } from '../lib/api-client.js';

export interface CliTimeOptions {
  /** `--utc`: wins over `zone`. */
  utc?: boolean;
  /** An IANA id; absent or unknown means the machine's zone. */
  zone?: string | null;
}

/** How long reading the profile may delay the output. */
const PROFILE_TIMEOUT_MS = 5_000;

let utcFlag = false;
let profileZone: Promise<string> | null = null;

/** Set from the global `--utc` flag. */
export function setUtc(utc: boolean): void {
  utcFlag = utc;
}

/** Forgets the flag and the profile zone read before (tests). */
export function resetCliTime(): void {
  utcFlag = false;
  profileZone = null;
}

function formatterFor(zone: string): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    calendar: 'gregory',
    numberingSystem: 'latn',
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/** Whether this machine's Node knows the zone. */
function isKnownZone(zone: string): boolean {
  try {
    formatterFor(zone);
    return true;
  } catch {
    return false;
  }
}

function machineZone(): string {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return zone && isKnownZone(zone) ? zone : 'UTC';
}

/** The zone the times are printed in, as they name it. */
export function timeZoneLabel({ utc, zone }: CliTimeOptions): string {
  if (utc) return 'UTC';
  return zone && isKnownZone(zone) ? zone : machineZone();
}

/**
 * `-` when there is no time, the text itself when it is not one. A table names
 * the zone in its column header and passes `label: false` for its cells.
 */
export function formatCliTime(
  iso: string | number | null | undefined,
  options: CliTimeOptions & { label?: boolean } = {}
): string {
  if (iso === null || iso === undefined || iso === '') return '-';
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return String(iso);
  const zone = timeZoneLabel(options);
  const parts: Partial<Record<Intl.DateTimeFormatPartTypes, string>> = {};
  for (const part of formatterFor(zone).formatToParts(at)) parts[part.type] = part.value;
  const text = `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;
  return options.label === false ? text : `${text} ${zone}`;
}

/** Without asking the server: `--utc`, else the machine's zone. */
export function localTimeOptions(): CliTimeOptions {
  return { utc: utcFlag, zone: utcFlag ? 'UTC' : machineZone() };
}

/** `timeZone` of `GET /api/auth/me`; the machine's zone when there is none or the call fails. */
async function readProfileZone(): Promise<string> {
  try {
    const response = await apiRequest('/auth/me', { signal: AbortSignal.timeout(PROFILE_TIMEOUT_MS) });
    if (response.ok) {
      const body = (await response.json()) as { data?: { timeZone?: string | null } };
      const zone = body.data?.timeZone;
      if (zone && isKnownZone(zone)) return zone;
    }
  } catch {
    // Not signed in, or the API did not answer: the time is still shown, and its zone named.
  }
  return machineZone();
}

/** `--utc`, else the profile's zone (read once per process), else the machine's. */
export async function cliTimeOptions(): Promise<CliTimeOptions> {
  if (utcFlag) return { utc: true, zone: 'UTC' };
  profileZone ??= readProfileZone();
  return { utc: false, zone: await profileZone };
}
