/**
 * Every word about why an element should be reviewed, and in what order
 * (#1350): the reason codes of `ElementReview` in few words, and the one line
 * of "Review first". Pure.
 *
 * Add a code here, never a phrase in a screen. An unknown code is never
 * hidden: it reads as its own words.
 */
import type { ModelElement } from '../../../services/semanticModelElements';
import { provenanceInShort, type PartNames } from './provenanceText';

const REASONS = new Map<string, string>([
  ['check_failed', 'its check failed'],
  ['check_inconclusive', 'its check could not decide'],
  ['not_checked', 'not checked on the data'],
  ['fan_out', 'its join repeats rows'],
  ['filter_value_unknown', 'filters on a value the data does not have'],
  ['model_suggested', 'suggested by the AI model'],
  ['inferred', 'not declared in the database'],
  ['names_only', 'from names only'],
  ['used_often', 'used often'],
  ['unused', 'not used in the SQL that was read'],
]);

/** One reason code in few words. */
export const reviewReason = (code: string): string => REASONS.get(code) ?? code.replace(/_/g, ' ');

/** Reasons in one line. */
const REASONS_IN_SHORT = 2;

const capital = (s: string) => s.replace(/^./, (c) => c.toUpperCase());

/** What is known without any source: a person, a declared key, or only the names. */
const WITHOUT_SOURCE: Record<string, string> = {
  user: 'Added by a person',
  imported: 'Imported from a file',
  declared: 'Declared in the database',
};

type Row = Pick<ModelElement, 'kind' | 'origin' | 'checkStatus' | 'provenance' | 'review'>;

/** Where an element comes from, for a row of a list; null when the API does not say. */
export function sourceInShort(el: Pick<Row, 'origin' | 'provenance'>, names: PartNames): string | null {
  // Undefined is an older API: silence, not "nothing is known"
  if (el.provenance === undefined) return null;
  const short = provenanceInShort(el.provenance, names);
  if (short) return short;
  // Sources that are gone since are still sources
  if (el.provenance?.some((e) => e.kind !== 'catalog' && e.kind !== 'profile')) return 'From context that was removed since';
  return WITHOUT_SOURCE[el.origin] ?? 'From names only';
}

/** What its check showed, when it passed. */
function passed(el: Row): string | null {
  if (el.checkStatus !== 'passed') return null;
  if (el.kind === 'relationship') return 'proven on the data';
  return el.kind === 'metric' ? 'runs on the data' : null;
}

/** "Seen in 3,120 queries · proven on the data": where an element comes from and why it is reviewed first; null when neither is known. */
export function reviewLine(el: Row, names: PartNames): string | null {
  const source = sourceInShort(el, names);
  const counted = el.provenance?.some((e) => e.statements) ?? false;
  const reasons = (el.review?.reasons ?? [])
    // The source already gives the number, or says the same
    .filter((code) => !(code === 'used_often' && counted) && !(code === 'names_only' && source !== null))
    .map(reviewReason);
  const parts = [source, passed(el), ...reasons.slice(0, REASONS_IN_SHORT)].filter((p): p is string => p !== null);
  return parts.length === 0 ? null : capital(parts.join(' · '));
}
