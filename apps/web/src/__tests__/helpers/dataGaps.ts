// The data gaps of an invented ontology (#1235), as `GET /ontologies/:id/data-gaps` returns them.
import type { DataGapRow, DataGapsPage } from '../../types/dataGaps';

export const gapRow = (over: Partial<DataGapRow> = {}): DataGapRow => ({
  kind: 'concept', name: 'Supplier', concept: 'Supplier', displayName: 'Supplier', conceptDisplayName: 'Supplier', domain: 'Procurement',
  questions: 14, people: 6, lastAskedAt: '2026-12-26T10:00:00Z', ...over,
});

export const GAP_ROWS: DataGapRow[] = [
  gapRow(),
  gapRow({ kind: 'attribute', name: 'Supplier.risk_level', displayName: 'Supplier · Risk level', questions: 8, people: 1 }),
  gapRow({ kind: 'relationship', name: 'Contract.covers', concept: 'Contract', displayName: 'Contract covers Site', conceptDisplayName: 'Contract', domain: null, questions: 0, people: 0, lastAskedAt: null }),
];

export const gapsPage = (over: Partial<DataGapsPage> = {}): DataGapsPage => ({
  items: GAP_ROWS, total: 32, page: 1, pageSize: 25, totalPages: 2, summary: { withoutData: 32, allItems: 34, questions: 18, people: 7, olderAnswersNotCounted: false },
  domains: ['Finance', 'Procurement'], countsRecorded: true, countsReason: null, from: '2026-11-28T06:00:00.000Z', to: '2026-12-27T15:00:00.000Z', ...over,
});
