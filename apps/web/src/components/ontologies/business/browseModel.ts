/**
 * Pure rules of Browse (epic #202, BO.12): the URL state, the list request
 * of each filter, the counts on the filter chips and the range text. Kept
 * apart from the view so the panel can read the URL without loading it.
 */
import type { BusinessSummary, ConceptListPage, ConceptListQuery, MappingStatus } from '../../../services/businessOntology';

/** Rows per page (epic 4.9: the list pages at 50). */
export const BROWSE_PAGE_SIZE = 50;
/** Pause after the last key before the name search runs. */
export const BROWSE_SEARCH_DEBOUNCE_MS = 250;

export type BrowseFlag = 'calculated' | 'unconnected' | 'attention';
export const BROWSE_FLAGS: BrowseFlag[] = ['calculated', 'unconnected', 'attention'];
export const FLAG_LABELS: Record<BrowseFlag, string> = { calculated: 'Calculated', unconnected: 'Not connected', attention: 'Needs attention' };
export const ATTENTION_STATUSES: MappingStatus[] = ['none', 'partial', 'conflicting'];

export interface BrowseState {
  domain: string | null;
  flag: BrowseFlag | null;
  /** Name search. */
  q: string;
  page: number;
  /** "Kind of" filter: the concept chosen in the tree. */
  kind: string | null;
}

export function parseBrowseFlag(value: string | null): BrowseFlag | null {
  return BROWSE_FLAGS.includes(value as BrowseFlag) ? (value as BrowseFlag) : null;
}

/** The list request of a Browse state: entity concepts, in name order, 50 a page. */
export function browseQuery(state: BrowseState): ConceptListQuery {
  const query: ConceptListQuery = {
    page: Math.max(1, state.page),
    pageSize: BROWSE_PAGE_SIZE,
    sort: 'name',
    type: 'entity',
  };
  if (state.q) query.q = state.q;
  if (state.domain) query.domain = state.domain;
  if (state.kind) query.kindOf = state.kind;
  if (state.flag === 'calculated') query.calculated = true;
  if (state.flag === 'unconnected') query.connected = false;
  if (state.flag === 'attention') query.status = ATTENTION_STATUSES;
  return query;
}

/** The count on a flag chip, from the summary. */
export function flagCount(flag: BrowseFlag, summary: BusinessSummary | null): number | null {
  if (!summary) return null;
  if (flag === 'calculated') return summary.calculated;
  if (flag === 'unconnected') return summary.notConnected;
  return ATTENTION_STATUSES.reduce((sum, s) => sum + (summary.status[s] ?? 0), 0);
}

const nf = new Intl.NumberFormat('en');

/** "1 to 50 of 412" */
export function rangeText(page: ConceptListPage): string {
  if (page.total === 0) return 'No concepts';
  const from = (page.page - 1) * page.pageSize + 1;
  const to = Math.min(page.total, from + page.items.length - 1);
  return `${nf.format(from)} to ${nf.format(to)} of ${nf.format(page.total)}`;
}

