/**
 * Where the relationship editor of #624 is plugged into the dataset editor.
 * The props are the ones it takes. To connect it, set
 * `RELATIONSHIP_EDITOR = RelationshipEditor`; while it is null, "Add
 * relationship" and the edit action of a row are not shown.
 */
import type { ComponentType } from 'react';
import type { CheckElementResult, Fragment } from '../../../../services/semanticModelAuthoring';
import type { SaveOutcome } from '../saveSequence';

export interface RelationshipEditorSlotProps {
  modelId: string;
  modelVersion: number;
  document: Record<string, unknown> | null;
  /** The draft to go on with. */
  initialFragment?: Fragment;
  /** A dataset that is not stored yet; it stays one of the two ends. */
  datasetFragment?: Fragment;
  /** The other unsaved relationships of the dataset editor. */
  otherDrafts?: Fragment[];
  canWrite: boolean;
  /** Hands the draft back instead of saving it. */
  apply?: { label: string; onApply: (fragment: Fragment, result: CheckElementResult | null) => void };
  onSaved?: (outcome: SaveOutcome) => void;
  onClose: () => void;
  onReload: () => void;
}

export const RELATIONSHIP_EDITOR: ComponentType<RelationshipEditorSlotProps> | null = null as ComponentType<RelationshipEditorSlotProps> | null;
