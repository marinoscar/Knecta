import type { ElementRestorePreview, HistoryElement, HistoryElementState } from '../../services/changeHistory';
import { counts, historyVersion } from './history';
import { historyElement, versionDetail } from './historyElements';
import { elementPreview, impact, restoreChange } from './historyRestore';

const ANDRES = { id: 'u-andres', displayName: 'Andrés Morales' };
const NONE = { verifiedQueries: null, concepts: 0, metrics: null };

export const conceptState = (description: string, over: Record<string, unknown> = {}): HistoryElementState => ({
  fragment: { name: 'LoyaltyTier', type: 'EntityType', identify_by: ['tier_code'], description, annotations: { 'knecta:display_name': 'Loyalty tier', 'knecta:domain': 'Customers' }, origin: 'user', reviewStatus: 'reviewed', ...over },
  row: null,
});

export const conceptElement = (over: Partial<HistoryElement> = {}) =>
  historyElement({ lineageId: 'l-tier', elementId: 'c-tier', kind: 'concept', key: 'LoyaltyTier', change: 'removed', fields: [], before: conceptState('The level a customer reached in the loyalty programme.'), after: null, usedBy: NONE, ...over });

const part = (id: string, over: Partial<HistoryElement>) => historyElement({ lineageId: id, parentLineageId: 'l-tier', elementId: id, change: 'removed', fields: [], after: null, usedBy: NONE, ...over });
export const mappingElement = (over: Partial<HistoryElement> = {}) =>
  part('l-map', { kind: 'mapping', key: 'LoyaltyTier', before: { fragment: { concept: 'LoyaltyTier', object_mappings: [{ referent_mappings: [{ relationship: 'tier_code', expression: 'customers.loyalty_tier' }] }] }, row: null }, ...over });
export const relationshipElement = (over: Partial<HistoryElement> = {}) =>
  part('l-rel', { kind: 'concept_relationship', key: 'LoyaltyTier.belongs_to', before: { fragment: { name: 'belongs_to', roles: [{ concept: 'Customer' }], verbalizes: ['{LoyaltyTier} is held by {Customer}'] }, row: null }, ...over });

export const V112 = historyVersion({
  version: 112, action: 'concept_deleted', actor: ANDRES, current: true, elementCount: 3, labels: [{ kind: 'concept', key: 'LoyaltyTier', fields: [] }],
  counts: { concept: counts({ removed: 1 }), mapping: counts({ removed: 1 }), concept_relationship: counts({ removed: 1 }) },
});
export const deletion = (over: Parameters<typeof versionDetail>[1] = {}, items = [conceptElement(), mappingElement(), relationshipElement()]) => versionDetail(items, { ...V112, previousVersion: 111, restorableWhole: false, ...over });

/** Bringing LoyaltyTier back, with or without what another concept said of it. */
export const conceptPreview = (references: boolean, over: Partial<ElementRestorePreview> = {}): ElementRestorePreview =>
  elementPreview({
    fromVersion: 111, nextVersion: 113,
    changes: [restoreChange({ kind: 'concept', lineageId: 'l-tier', key: 'LoyaltyTier', change: 'added', fields: [], before: null, after: conceptState('The level a customer reached in the loyalty programme.') })],
    impact: impact({ check: null, dependents: references ? [{ kind: 'concept_relationship', key: 'Customer.has_tier', effect: 'restored' }] : [] }),
    ...over,
  });
