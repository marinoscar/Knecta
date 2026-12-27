import type { ChangeCounts, HistoryPage, HistoryVersion } from '../../services/changeHistory';

export const counts = (c: Partial<ChangeCounts>): ChangeCounts => ({ added: 0, changed: 0, removed: 0, affected: 0, ...c });

/** A version that edited the formula of one metric, unless told otherwise. */
export const historyVersion = (over: Partial<HistoryVersion> = {}): HistoryVersion => ({
  version: 48,
  action: 'element_edited',
  createdAt: '2026-12-26T15:14:00.000Z',
  actor: { id: 'u-javier', displayName: 'Javier Castillo' },
  counts: { metric: counts({ changed: 1 }) },
  labels: [{ kind: 'metric', key: 'net_revenue', fields: ['expression'] }],
  elementCount: 1,
  reason: null,
  fileName: null,
  restoredFromVersion: null,
  semanticModel: null,
  current: false,
  pin: null,
  marks: [],
  untrackedBefore: false,
  detailOmitted: false,
  ...over,
});

export const historyPage = (items: HistoryVersion[], over: Partial<HistoryPage> = {}): HistoryPage => ({
  items,
  total: items.length,
  page: 1,
  pageSize: 25,
  totalPages: items.length > 0 ? 1 : 0,
  currentVersion: 48,
  historyStartsAt: '2026-11-02T15:00:00.000Z',
  retentionDays: 365,
  ...over,
});
