// Data gaps (#1235, docs/specs/BUSINESS-FIRST-ONTOLOGY.md): what the business
// model describes and no data is mapped to. Counts only, never a question or a person.

export type DataGapKind = 'concept' | 'attribute' | 'relationship';

/** An item with no data that a question needed (`metadata.dataGaps`, `metadata.partialGaps`). */
export interface DataGapItem {
  kind: DataGapKind;
  /** The key in the business model: `Supplier`, or `Supplier.risk_level` for an attribute or relationship. */
  name: string;
  /** "Supplier", "Supplier · Risk level"; a relationship is a sentence, "Supplier holds Contract". */
  displayName: string;
  definition: string | null;
}

/** One a partial answer left out: a column it does not show, or a filter it did not apply. */
export interface PartialGap extends DataGapItem {
  leftOut: 'column' | 'filter';
  /** With `filter`: the question also asked to see it, or may have. */
  notShown?: true;
}

export const DATA_GAP_SORTS = ['questions', 'people', 'lastAsked', 'name'] as const;
export type DataGapSort = (typeof DATA_GAP_SORTS)[number];

export interface DataGapsFilters {
  /** Instants (ISO 8601); the API takes the last 30 days without them. */
  from?: string;
  to?: string;
  domain?: string;
  kind?: DataGapKind;
  sort?: DataGapSort;
}

export interface DataGapsQuery extends DataGapsFilters {
  page?: number;
  pageSize?: number;
}

export interface DataGapRow {
  kind: DataGapKind;
  name: string;
  /** The concept it is, or belongs to. */
  concept: string;
  displayName: string;
  conceptDisplayName: string;
  domain: string | null;
  /** Null while counts are not recorded; 0 when nobody asked in the period. */
  questions: number | null;
  people: number | null;
  lastAskedAt: string | null;
}

/** `GET /api/ontologies/:id/data-gaps`. */
export interface DataGapsPage {
  items: DataGapRow[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  /** Of the whole ontology and period, whatever the domain and kind asked for. */
  summary: {
    withoutData: number;
    allItems: number;
    questions: number | null;
    people: number | null;
    /** The period has answers recorded before gaps were: what they missed is in no count. */
    olderAnswersNotCounted: boolean;
  };
  domains: string[];
  countsRecorded: boolean;
  countsReason: null | 'usage_off' | 'nothing_recorded';
  from: string;
  to: string;
}

export type DataGapsExportFormat = 'csv' | 'xlsx';
