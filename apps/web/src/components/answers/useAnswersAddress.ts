// The state of the Answers page that lives in its address (epic #971): the
// tab, the ontology, the period, the filters and the page, so that a view can
// be reloaded and shared. The page's header and every tab read it here.
import { useCallback, useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';

import type { AnswersFilters } from '../../types/answers';
import type { DiagnosticsMode, DiagnosticsOutcome } from '../../types/diagnostics';
import { addDays, getDisplayTimeZone, useDisplayTimeZone, zonedDateKey } from '../../ui/timeZone';
import { MODE_LABELS, OUTCOME_LABELS } from '../diagnostics/signals';

export const PERIOD_LABELS = { '7': 'Last 7 days', '30': 'Last 30 days', '90': 'Last 90 days', all: 'All time', custom: 'Choose days' } as const;
export type PeriodKey = keyof typeof PERIOD_LABELS;
const DEFAULT_PERIOD: PeriodKey = '30';

export interface AnswersPeriod {
  key: PeriodKey;
  /** Days of `timeZone`, `YYYY-MM-DD`, both included. */
  from?: string;
  to?: string;
  /** The display zone the days are of: it goes with them to the API. */
  timeZone: string;
  /** Why the chosen days cannot be asked for; null when they can. */
  error: string | null;
  /** "in the last 30 days", for a caption. */
  phrase: string;
}

/**
 * The list's own filters; the ontology and the period belong to the page.
 * `savable` has no control of its own: only "To verify" and the Insights link set it (#1061).
 */
export const LIST_FILTER_KEYS = ['outcome', 'rating', 'verified', 'savable', 'mode', 'userId', 'signal', 'model'] as const;
export type ListFilterKey = (typeof LIST_FILTER_KEYS)[number];
export type ListFilters = Pick<AnswersFilters, ListFilterKey>;

/** The pages of the lists of a tab: the other two are lists of Questions. */
const PAGE_KEYS = ['page', 'elementsPage', 'suggestionsPage'] as const;

/** The filters that list exactly the answers "To verify" counts. */
export const TO_VERIFY = { outcome: 'answer', rating: 'up', verified: 'no', savable: 'yes' } as const satisfies ListFilters;

const isOneOf = <T extends string>(value: string | null, allowed: readonly T[]): value is T =>
  value !== null && (allowed as readonly string[]).includes(value);

/** The period the address holds; `from` or `to` alone (an older link) are chosen days. Unknown values count as absent. */
export function periodFromParams(params: URLSearchParams, timeZone: string = getDisplayTimeZone(), today: Date = new Date()): AnswersPeriod {
  const day = (key: string) => {
    const value = params.get(key);
    return value && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : undefined;
  };
  const from = day('from');
  const to = day('to');
  const asked = params.get('period');
  const key = isOneOf(asked, Object.keys(PERIOD_LABELS) as PeriodKey[]) ? asked : from || to ? 'custom' : DEFAULT_PERIOD;
  if (key === 'custom') {
    return { key, from, to, timeZone, error: from && to && to < from ? 'On or after the first day' : null, phrase: 'in the days chosen' };
  }
  if (key === 'all') return { key, timeZone, error: null, phrase: 'since the first answer' };
  const first = addDays(zonedDateKey(today, timeZone)!, 1 - Number(key));
  return { key, from: first, timeZone, error: null, phrase: `in the last ${key} days` };
}

/** The list filters the address holds; an unknown value counts as absent. */
export function filtersFromParams(params: URLSearchParams): ListFilters {
  const outcome = params.get('outcome');
  const mode = params.get('mode');
  const rating = params.get('rating');
  const verified = params.get('verified');
  const savable = params.get('savable');
  return {
    outcome: isOneOf(outcome, Object.keys(OUTCOME_LABELS) as DiagnosticsOutcome[]) ? outcome : undefined,
    rating: isOneOf(rating, ['up', 'down'] as const) ? rating : undefined,
    verified: isOneOf(verified, ['yes', 'no'] as const) ? verified : undefined,
    savable: isOneOf(savable, ['yes', 'no'] as const) ? savable : undefined,
    mode: isOneOf(mode, Object.keys(MODE_LABELS) as DiagnosticsMode[]) ? mode : undefined,
    userId: params.get('userId') || undefined,
    signal: params.get('signal') || undefined,
    model: params.get('model') || undefined,
  };
}

export interface AnswersAddress {
  params: URLSearchParams;
  ontologyId: string;
  period: AnswersPeriod;
  /** Change address values (null removes one); anything but a page change goes back to the first page. */
  setValues: (values: Record<string, string | null>, keepPage?: boolean) => void;
}

export function useAnswersAddress(): AnswersAddress {
  const [params, setParams] = useSearchParams();
  const timeZone = useDisplayTimeZone();
  const period = useMemo(() => periodFromParams(params, timeZone), [params, timeZone]);
  const setValues = useCallback(
    (values: Record<string, string | null>, keepPage = false) => {
      setParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          if (!keepPage) PAGE_KEYS.forEach((key) => next.delete(key));
          for (const [key, value] of Object.entries(values)) {
            if (value) next.set(key, value);
            else next.delete(key);
          }
          return next;
        },
        { replace: true },
      );
    },
    [setParams],
  );
  return { params, ontologyId: params.get('ontology') ?? '', period, setValues };
}
