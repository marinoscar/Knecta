// Wording and number formats of the Benchmarks pages (docs/specs/BENCHMARKS.md §9, §11).
import type { BenchmarkArmSummary, BenchmarkListItem, BenchmarkSuiteState, BenchmarkTrialSummary } from '../../types/benchmarks';

/** A cost no price is known for: never "$0", never a blank. */
export const UNKNOWN_COST = 'Unknown';
/** Beside a budget, when a model has no price. */
export const NO_PRICE_BUDGET_NOTE = 'The budget cannot stop a model without a price.';

/**
 * An arm as shown: its label, with the display name of its registered model
 * when the label does not say it ("Night run · Claude Sonnet"). An arm by
 * provider and model name shows its label.
 */
export function armText(arm: Pick<BenchmarkArmSummary, 'label' | 'modelName'>): string {
  const { label, modelName } = arm;
  return modelName && !label.toLowerCase().includes(modelName.toLowerCase()) ? `${label} · ${modelName}` : label;
}

/** The label of an arm a response names by `ref` only, through the benchmark's own arms. */
export function armTextOf(arms: readonly BenchmarkArmSummary[] | undefined, ref: string | undefined, label: string): string {
  return armText({ label, modelName: arms?.find((a) => a.ref === ref)?.modelName });
}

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

/** "$41.20 of $60", "at least $6.10 of $30", "$19.40" without a budget, or "Unknown, budget $60" when no price is known. */
export function formatSpend(b: Pick<BenchmarkListItem, 'spentUsd' | 'budgetUsd' | 'costKnown'>): string {
  if (b.spentUsd === null) return b.budgetUsd === null || b.budgetUsd === undefined ? UNKNOWN_COST : `${UNKNOWN_COST}, budget ${formatUsd(b.budgetUsd, true)}`;
  const spent = `${b.costKnown ? '' : 'at least '}${formatUsd(b.spentUsd)}`;
  return b.budgetUsd !== null && b.budgetUsd !== undefined ? `${spent} of ${formatUsd(b.budgetUsd, true)}` : spent;
}

/** 800943648 → "801 MB"; 177458 → "177 kB" (decimal units, as publishers state them). */
export function formatDownloadSize(bytes: number): string {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  if (bytes >= 1e6) return `${Math.round(bytes / 1e6)} MB`;
  if (bytes >= 1e3) return `${Math.round(bytes / 1e3)} kB`;
  return `${bytes} B`;
}

/** 48000 → "48 s"; 125000 → "2 min 5 s". */
export function formatDuration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  const rest = s % 60;
  return rest ? `${m} min ${rest} s` : `${m} min`;
}

const FAILED_LABEL: Record<string, string> = { reload_data: 'Reload failed', restore: 'Restore failed', uninstall: 'Uninstall failed', pack_uninstall: 'Uninstall failed' };

/**
 * A suite state as a StatusChip: the chip's tone comes from `status` (a known
 * status of the kit), the words from `label`. Never colour alone. `failedKind`:
 * the operation that failed, an install unless given.
 */
export function suiteStateChip(state: BenchmarkSuiteState, failedKind?: string): { status: string; label: string } {
  switch (state) {
    case 'not_installed':
      return { status: 'draft', label: 'Not installed' };
    case 'installing':
      return { status: 'running', label: 'Installing' };
    case 'reloading':
      return { status: 'running', label: 'Reloading data' };
    case 'restoring':
      return { status: 'running', label: 'Restoring' };
    case 'uninstalling':
      return { status: 'running', label: 'Uninstalling' };
    case 'failed':
      return { status: 'failed', label: FAILED_LABEL[failedKind ?? ''] ?? 'Install failed' };
    case 'modified':
      return { status: 'ready', label: 'Installed · modified' };
    case 'factory':
    case 'ready':
    default:
      return { status: 'ready', label: 'Installed · factory settings' };
  }
}

/** A suite as `suiteName` needs it: built-in, public pack or ontology suite (whose title is the ontology's name). */
export interface SuiteTitle {
  key: string;
  title: string;
}

/** An ontology suite's key, `ontology:<id>`. */
function isOntologySuiteKeyText(key: string): boolean {
  return key.startsWith('ontology:');
}

/**
 * A suite version as shown: a pack version is a number ("v3"); an ontology
 * suite's version is a hash of its verified queries (`vq:3f9a1c…`), shown
 * shortened and never with a "v" in front ("vq:3f9a1c").
 */
export function suiteVersionText(version: string | number | null | undefined): string | null {
  if (version === undefined || version === null || version === '') return null;
  const text = String(version);
  if (/^\d+$/.test(text)) return `v${text}`;
  const hash = /^([a-z]+:)([0-9a-f]+)$/i.exec(text);
  return hash ? `${hash[1]}${hash[2].slice(0, 6)}` : text;
}

/**
 * "Knecta fixture v3"; an ontology suite by its ontology's name, "Sales ·
 * vq:3f9a1c". A suite not listed shows its key, except an ontology suite,
 * which reads "Ontology suite" (the raw id means nothing to a reader).
 */
export function suiteName(suites: readonly SuiteTitle[] | undefined, key: string, version?: string | number | null): string {
  const listed = suites?.find((s) => s.key === key)?.title;
  const title = listed ?? (isOntologySuiteKeyText(key) ? 'Ontology suite' : key);
  const v = suiteVersionText(version);
  if (!v) return title;
  return /^v\d+$/.test(v) ? `${title} ${v}` : `${title} · ${v}`;
}

/**
 * A trial's failure reason code in words, the same on every page:
 * "wrong_result" → "wrong result"; null for none.
 */
export function reasonText(code: string | null | undefined): string | null {
  if (!code) return null;
  return code.replace(/_/g, ' ');
}

// ─── Benchmark detail (issue #253) ───────────────────────────────────────────

/** 6900 → "6.9 s"; 125000 → "2 min 5 s"; under a second → "640 ms". */
export function formatLatency(ms: number | null | undefined): string | null {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return null;
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(1)} s`;
  return formatDuration(ms);
}

/** A small amount with three decimals: 0.0481 → "$0.048"; "at least $0.048" when a price was unknown. */
export function formatUsdSmall(value: number | null | undefined, atLeast = false): string | null {
  if (value === null || value === undefined || !Number.isFinite(value)) return null;
  const text = value >= 1 ? `$${value.toFixed(2)}` : `$${value.toFixed(3)}`;
  return atLeast ? `at least ${text}` : text;
}

/** The cost of one correct answer; without one, whether that is a missing price or no correct answer. */
export function costPerCorrectText(cost: { perCorrectUsd: number | null; atLeast: boolean }, passes: number): string {
  return formatUsdSmall(cost.perCorrectUsd, cost.atLeast) ?? (passes > 0 ? UNKNOWN_COST : 'No correct answer');
}

/** What a trial or a generation cost; "Unknown" when no call had a price (rows from before #1395 say 0); null when nothing was recorded. */
export function knownCostText(costUsd: number | null | undefined, known: boolean): string | null {
  return !known && !costUsd ? UNKNOWN_COST : formatUsdSmall(costUsd, !known);
}

/** {@link knownCostText} of a trial. */
export const trialCostText = (t: Pick<BenchmarkTrialSummary, 'costUsd' | 'costKnown'>): string | null => knownCostText(t.costUsd, t.costKnown);

/** A reliability score (−1 to +1): 0.71 → "+0.71", −0.2 → "−0.20". */
export function formatSigned(value: number | null | undefined): string | null {
  if (value === null || value === undefined || !Number.isFinite(value)) return null;
  const sign = value > 0 ? '+' : value < 0 ? '−' : '';
  return `${sign}${Math.abs(value).toFixed(2)}`;
}

/** An interval object `{ low, high }` as "81.7 to 90.5". */
export function formatIntervalObject(interval: { low: number; high: number } | null | undefined): string | null {
  return interval ? formatInterval([interval.low, interval.high]) : null;
}

/** 6720000 → "1 h 52 min"; 125000 → "2 min 5 s". */
export function formatElapsed(ms: number): string {
  const minutes = Math.floor(ms / 60000);
  if (minutes < 60) return formatDuration(ms);
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}

/** "A", "B", … "F": an arm's letter in its configured order. */
export function armLetter(index: number): string {
  return String.fromCharCode(65 + (index % 26));
}
