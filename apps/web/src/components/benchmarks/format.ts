// Wording and number formats of the Benchmarks pages (docs/specs/BENCHMARKS.md §9, §11).
import type { BenchmarkListItem, BenchmarkSuite, BenchmarkSuiteState } from '../../types/benchmarks';

/** 0.8667 → "86.7%"; null → null. */
export function formatShare(value: number | null | undefined, digits = 1): string | null {
  if (value === null || value === undefined || !Number.isFinite(value)) return null;
  return `${(value * 100).toFixed(digits)}%`;
}

/** [0.817, 0.905] → "81.7 to 90.5" (points, no % sign, as in the mock). */
export function formatInterval(interval: [number, number] | null | undefined): string | null {
  if (!interval) return null;
  const [low, high] = interval;
  if (!Number.isFinite(low) || !Number.isFinite(high)) return null;
  return `${(low * 100).toFixed(1)} to ${(high * 100).toFixed(1)}`;
}

/** 31.25 → "+31.3 pts"; -2 → "−2.0 pts". */
export function formatLift(points: number): string {
  const sign = points > 0 ? '+' : points < 0 ? '−' : '';
  return `${sign}${Math.abs(points).toFixed(1)} pts`;
}

/** 41.2 → "$41.20"; 60 → "$60" (whole budgets read without cents). */
export function formatUsd(value: number, wholeWithoutCents = false): string {
  if (wholeWithoutCents && Number.isInteger(value)) return `$${value}`;
  return `$${value.toFixed(2)}`;
}

/** "$41.20 of $60", "at least $6.10 of $30", or "$19.40" without a budget. */
export function formatSpend(b: Pick<BenchmarkListItem, 'spentUsd' | 'budgetUsd' | 'costKnown'>): string {
  const spent = `${b.costKnown ? '' : 'at least '}${formatUsd(b.spentUsd)}`;
  return b.budgetUsd !== null && b.budgetUsd !== undefined ? `${spent} of ${formatUsd(b.budgetUsd, true)}` : spent;
}

/** "21 Dec, 09:14"; null for a missing or malformed time. */
export function formatStarted(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const time = new Date(iso);
  if (Number.isNaN(time.getTime())) return null;
  return new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(time);
}

/** "21 Dec 2026"; null for a missing or malformed time. */
export function formatDay(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const time = new Date(iso);
  if (Number.isNaN(time.getTime())) return null;
  return new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' }).format(time);
}

/** 48000 → "48 s"; 125000 → "2 min 5 s". */
export function formatDuration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  const rest = s % 60;
  return rest ? `${m} min ${rest} s` : `${m} min`;
}

/**
 * A suite state as a StatusChip: the chip's tone comes from `status` (a known
 * status of the kit), the words from `label`. Never colour alone.
 */
export function suiteStateChip(state: BenchmarkSuiteState): { status: string; label: string } {
  switch (state) {
    case 'not_installed':
      return { status: 'draft', label: 'Not installed' };
    case 'installing':
      return { status: 'running', label: 'Installing' };
    case 'reloading':
      return { status: 'running', label: 'Reloading data' };
    case 'restoring':
      return { status: 'running', label: 'Restoring' };
    case 'failed':
      return { status: 'failed', label: 'Install failed' };
    case 'modified':
      return { status: 'ready', label: 'Installed · modified' };
    case 'factory':
    case 'ready':
    default:
      return { status: 'ready', label: 'Installed · factory settings' };
  }
}

/** "Knecta fixture v3"; the key when the suite is not listed. */
export function suiteName(suites: readonly BenchmarkSuite[] | undefined, key: string, version?: string | number): string {
  const title = suites?.find((s) => s.key === key)?.title ?? key;
  return version !== undefined && version !== null && version !== '' ? `${title} v${version}` : title;
}
