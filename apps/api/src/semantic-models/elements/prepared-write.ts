/**
 * CH.6 (#1167): a restore writes through the create and the replace of
 * `ElementAuthoringService`, with their rules. Before the write it is shown
 * what would be stored; it answers how to record it, or null to write nothing
 * (a dry run). The answer is applied in the transaction of the write, so that
 * the element, its review state and its check are one version.
 */
import type { Prisma } from '@prisma/client';
import type { ModelChangeMeta } from '../../change-history/model-history';
import type { CheckedOssieDocument } from '../agent/osi/ossie-document';
import type { ElementKind } from './element-document';
import type { ReplaceDependent } from './element-replace';

export interface PlannedWrite {
  /** The document as it would be stored, valid. */
  checked: CheckedOssieDocument;
  kind: ElementKind;
  /** The key the element would have. */
  key: string;
  dependents: ReplaceDependent[];
}

export interface PreparedWrite {
  /** Of the version that records the write. */
  history: ModelChangeMeta;
  /** The audit row in place of the usual one: ids, codes and counts only. `elementId` is the row of the element, null without one. */
  audit: { action: string; meta: (elementId: string | null) => Record<string, unknown> };
  /** Document to store in place of the planned one: the same elements, with the outcome of a check. */
  checked?: CheckedOssieDocument;
  /** Rows out of the model that take the key of the element they are about, before the rows follow the document. */
  renameRows: { id: string; key: string }[];
  /** What the rows of restored elements hold after the write. */
  rows: { kind: ElementKind; key: string; data: Prisma.SemanticModelElementUncheckedUpdateManyInput }[];
}

export type PrepareWrite = (planned: PlannedWrite) => Promise<PreparedWrite | null>;
