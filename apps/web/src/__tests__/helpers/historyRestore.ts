import type { ElementRestorePreview, RestoreChange, RestoreImpact, WholeRestorePreview } from '../../services/changeHistory';
import { historyVersion } from './history';
import { metricState } from './historyElements';

export const impact = (over: Partial<RestoreImpact> = {}): RestoreImpact => ({
  check: { type: 'metric_dry_run', status: 'passed', reasonCode: null },
  dependents: [],
  verifiedQueries: [],
  concepts: [],
  ontologiesOutOfDate: [],
  warnings: [],
  ...over,
});

export const SALES = { id: 'o-1', name: 'Sales', builtFromVersion: 43 };
export const QUERIES = [
  { ontologyId: 'o-1', id: 'q-1', question: 'What was net revenue last month?' },
  { ontologyId: 'o-1', id: 'q-2', question: 'Which store sold the most?' },
];

/** net_revenue, back to the formula of an older version. */
export const restoreChange = (over: Partial<RestoreChange> = {}): RestoreChange => ({
  kind: 'metric',
  lineageId: 'l-net',
  parentLineageId: null,
  key: 'net_revenue',
  previousKey: null,
  change: 'changed',
  fields: ['expression'],
  before: metricState('SUM(orders.total_amount - orders.discount)'),
  after: metricState('SUM(orders.net_amount)'),
  ...over,
});

export const elementPreview = (over: Partial<ElementRestorePreview> = {}): ElementRestorePreview => {
  const changes = over.changes ?? [restoreChange()];
  return { canRestore: true, refusals: [], fromVersion: 44, nextVersion: 49, changes, changesTotal: changes.length, impact: impact(), ...over };
};

export const wholePreview = (over: Partial<WholeRestorePreview> = {}): WholeRestorePreview => ({
  canRestore: true,
  refusals: [],
  fromVersion: 46,
  nextVersion: 49,
  undone: [historyVersion(), historyVersion({ version: 47, action: 'imported', fileName: 'sales-model.yaml', actor: { id: 'u-lucia', displayName: 'Lucía Fernández' }, elementCount: 42 })],
  undoneTotal: 2,
  counts: { metric: { removed: 2, changedBack: 1, addedBack: 0 }, dataset: { removed: 0, changedBack: 0, addedBack: 0 }, field: { removed: 9, changedBack: 28, addedBack: 2 } },
  impact: impact({ check: null, warnings: [{ code: 'CHECK_NOT_RUN', message: 'Nothing is checked', details: { fromVersion: 46 } }] }),
  ...over,
});
