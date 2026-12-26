import type { HistoryElement, HistoryElementState, HistoryTimeline, HistoryTimelineEntry, HistoryVersionDetail } from '../../services/changeHistory';
import { historyVersion } from './history';

export const row = (over: Record<string, unknown> = {}) => ({ origin: 'ai', reviewStatus: 'accepted', checkStatus: 'passed', reasonCode: null, inModel: true, editedByUser: false, proposal: null, evidence: {}, decidedByUserId: null, decidedAt: null, ...over });

const ansi = (expression: string) => ({ dialects: [{ dialect: 'ANSI_SQL', expression }] });

/** The metric net_revenue with a formula and a description. */
export const metricState = (formula: string, over: Record<string, unknown> = {}, ofRow: Record<string, unknown> = {}): HistoryElementState => ({
  fragment: { name: 'net_revenue', expression: ansi(formula), description: 'Revenue after discounts.', ai_context: { synonyms: ['net sales'] }, ...over },
  row: row(ofRow),
});

export const historyElement = (over: Partial<HistoryElement> = {}): HistoryElement => ({
  lineageId: 'l-net',
  parentLineageId: null,
  elementId: 'e-net',
  kind: 'metric',
  key: 'net_revenue',
  previousKey: null,
  change: 'changed',
  fields: ['expression'],
  affectedOnly: false,
  before: metricState('SUM(orders.total_amount)'),
  after: metricState('SUM(orders.total_amount - orders.discount)'),
  usedBy: { verifiedQueries: 2, concepts: 1, metrics: 0 },
  ...over,
});

const paged = <T,>(items: T[]) => ({ items, total: items.length, page: 1, pageSize: 50, totalPages: items.length > 0 ? 1 : 0 });

export const versionDetail = (items: HistoryElement[], over: Partial<HistoryVersionDetail> = {}): HistoryVersionDetail => ({
  ...historyVersion(),
  previousVersion: 47,
  restorableWhole: true,
  ...paged(items),
  ...over,
});

export const timelineEntry = (over: Partial<HistoryTimelineEntry> = {}): HistoryTimelineEntry => ({
  version: 48,
  action: 'element_edited',
  createdAt: '2026-12-26T15:14:00.000Z',
  actor: { id: 'u-javier', displayName: 'Javier Castillo' },
  key: 'net_revenue',
  previousKey: null,
  change: 'changed',
  fields: ['expression'],
  after: metricState('SUM(orders.total_amount - orders.discount)'),
  ...over,
});

export const historyTimeline = (items: HistoryTimelineEntry[], over: Partial<HistoryTimeline> = {}): HistoryTimeline => ({
  lineageId: 'l-net',
  kind: 'metric',
  key: 'net_revenue',
  currentVersion: 48,
  exists: true,
  omittedVersions: [],
  ...paged(items),
  ...over,
});
