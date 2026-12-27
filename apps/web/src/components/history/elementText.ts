/** What happened to one element, in words (#1174), from its codes and names. */
import type { ChangedField, HistoryElement, HistoryElementState, HistoryKind, HistoryLayer, HistoryTimelineEntry } from '../../services/changeHistory';
import { CHECK_STATUS_LABEL, type CheckOutcomeStatus } from '../semantic-models/review/reasonSentences';
import { knectaValue } from '../semantic-models/review/datasetDocument';
import { fragmentOf } from './elementFields';
import { FIELD_WORD, joined, kindNoun, num } from './versionSentence';

export const capitalised = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** "formula and description"; "several properties" for more than three. */
function fieldWords(fields: readonly ChangedField[]): string {
  const words = [...new Set(fields.map((f) => FIELD_WORD[f] ?? 'other properties'))];
  return words.length > 3 ? 'several properties' : joined(words).join('');
}

function checkWords(state: HistoryElementState | null): string {
  const status = state?.row?.checkStatus as CheckOutcomeStatus | undefined;
  const label = status && CHECK_STATUS_LABEL[status];
  if (!label) return 'check status';
  return status === 'not_checked' ? `check went back to ${label}` : `check is now ${label}`;
}

/** "Metric · formula and description", under the name of an element. */
export function elementSummary({ kind, change, fields, previousKey, affectedOnly, after }: HistoryElement): string {
  const what =
    change !== 'changed'
      ? change
      : affectedOnly
        ? checkWords(after)
        : [previousKey ? `renamed from ${previousKey}` : '', fieldWords(previousKey ? fields.filter((f) => f !== 'name') : fields)].filter(Boolean).join(', ');
  return `${capitalised(kindNoun(kind))}${what ? ` · ${what}` : ''}`;
}

/** Writes that say how a change came about, besides an edit. */
const BY: Partial<Record<HistoryTimelineEntry['action'], string>> = {
  imported: 'by an import',
  regenerated: 'by a regeneration',
  proposal_applied: 'by applying the regenerated version',
  model_edited: 'by an edit of the whole document',
  restored: 'by a restore',
  maintenance: 'by maintenance',
  suite_reinstalled: 'by installing the suite again',
  seeded: 'from the semantic model',
};

/** "Changed the formula and description, by an import." */
export function entrySentence({ change, fields, previousKey, action }: HistoryTimelineEntry): string {
  if (change === 'unchanged') return 'How it was when history starts';
  const own = previousKey ? fields.filter((f) => f !== 'name') : fields;
  const words = fieldWords(own);
  const by = BY[action];
  const what =
    change === 'added'
      ? 'Added'
      : change === 'removed'
        ? 'Removed'
        : previousKey
          ? `Renamed from ${previousKey}${words ? `. Also changed: ${words}` : ''}`
          : words
            ? `Changed: ${words}`
            : 'Changed';
  return by ? `${what} (${by})` : what;
}

/** The display name of an element, when it has one besides its key. */
export function displayNameOf(kind: HistoryKind, state: HistoryElementState | null): string {
  const fragment = fragmentOf(state);
  if (!fragment || kind === 'context' || kind === 'domains') return '';
  const annotations = fragment.annotations as Record<string, unknown> | undefined;
  const name = knectaValue(fragment, 'label') ?? annotations?.['knecta:display_name'];
  return typeof name === 'string' ? name : '';
}

const COUNTED: Partial<Record<HistoryKind, readonly (keyof HistoryElement['usedBy'])[]>> = {
  dataset: ['verifiedQueries', 'concepts', 'metrics'],
  field: ['verifiedQueries', 'concepts', 'metrics'],
  relationship: ['verifiedQueries', 'concepts', 'metrics'],
  metric: ['verifiedQueries', 'concepts', 'metrics'],
  concept: ['concepts'],
};

export interface UsedByText {
  /** "2 verified queries". */
  uses: string[];
  /** What nobody could count. Never the same as none. */
  unknown: string[];
}

/** Null for a kind whose uses are not counted. */
export function usedByText({ kind, usedBy }: Pick<HistoryElement, 'kind' | 'usedBy'>, layer: HistoryLayer): UsedByText | null {
  const counted = COUNTED[kind];
  if (!counted) return null;
  const other = (of: HistoryKind) => (kind === of ? 'other ' : '');
  const nouns: Record<keyof HistoryElement['usedBy'], [one: string, many: string]> = {
    verifiedQueries: ['verified query', 'verified queries'],
    concepts: layer === 'model' ? ['business concept', 'business concepts'] : [`${other('concept')}concept`, `${other('concept')}concepts`],
    metrics: [`${other('metric')}metric`, `${other('metric')}metrics`],
  };
  const uses: string[] = [];
  const unknown: string[] = [];
  for (const key of counted) {
    const n = usedBy[key];
    if (n === null) unknown.push(nouns[key][1]);
    else if (n > 0) uses.push(`${num(n)} ${nouns[key][n === 1 ? 0 : 1]}`);
  }
  return { uses, unknown };
}
