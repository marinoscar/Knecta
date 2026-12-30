/**
 * Add or edit one relationship (#624, mocks 05 and 06): the form, its YAML,
 * the AI candidates and the proof of the join before it is saved.
 *
 * Mount it while it is open and give it a `key` per element. The dataset
 * editor (#623) opens it on a draft of its own with `datasetFragment` (the
 * unsaved dataset, one end of the join) and `apply` (hand the draft back
 * instead of saving it).
 */
import { useCallback, useMemo, useRef, useState } from 'react';
import { Box } from '@mui/material';
import type { ModelElement } from '../../../services/semanticModelElements';
import type { CheckElementResult, ElementCheck, Fragment } from '../../../services/semanticModelAuthoring';
import type { SourceChoice } from '../../../types';
import { blocksDatasets, useWarehouseAccess } from '../../access/WarehouseAccess';
import { ElementEditorDialog } from './ElementEditorDialog';
import { RelationshipCandidates } from './RelationshipCandidates';
import { RelationshipCheckView } from './RelationshipCheckView';
import { RelationshipForm } from './RelationshipForm';
import {
  missingInRelationship,
  newRelationshipFragment,
  relationshipDatasets,
  relationshipNames,
  relationshipValues,
  withRelationshipValues,
} from './relationshipFragment';
import type { SaveOutcome } from './saveSequence';
import { useAiAvailable, useAiDraft } from './useAiDraft';
import { useElementEditor } from './useElementEditor';

export interface RelationshipEditorProps {
  modelId: string;
  modelVersion: number;
  /** The stored Ossie document: its datasets are the ones to choose from. */
  document: Record<string, unknown> | null;
  /** The stored relationship to edit; leave out for a new one. Read when the editor opens. */
  element?: ModelElement | null;
  /**
   * What the draft starts from. Editing: the stored fragment. New: a draft
   * to go on with, or `newRelationshipFragment({ from })`; default blank.
   */
  initialFragment?: Fragment;
  /** A dataset that is not stored yet; it stays one of the two ends. */
  datasetFragment?: Fragment;
  /** Where the table of that dataset is, when the person chose a connection. */
  datasetSource?: SourceChoice;
  /** The other unsaved relationships of the same editor: their names are taken, and the AI does not repeat them. */
  otherDrafts?: Fragment[];
  canWrite: boolean;
  /** Hand the draft back instead of saving it. `onSaved` is not called then. */
  apply?: { label: string; onApply: (fragment: Fragment, result: CheckElementResult | null) => void };
  /** Stored. `outcome.complete` false: show `outcome.message` as a warning. Close the editor. */
  onSaved?: (outcome: SaveOutcome) => void;
  onClose: () => void;
  onReload: () => void;
}

const NO_DRAFTS: Fragment[] = [];

export function RelationshipEditor({
  modelId,
  modelVersion,
  document,
  element: opened = null,
  initialFragment,
  datasetFragment,
  datasetSource,
  otherDrafts = NO_DRAFTS,
  canWrite,
  apply,
  onSaved,
  onClose,
  onReload,
}: RelationshipEditorProps) {
  const fixed = typeof datasetFragment?.name === 'string' ? datasetFragment.name : undefined;
  const [blank] = useState(() => newRelationshipFragment(fixed ? { from: fixed } : {}));
  const datasets = useMemo(() => relationshipDatasets(document, datasetFragment), [document, datasetFragment]);
  /** The names of the others; `own` is the current one of the relationship in the editor. */
  const namesTaken = useCallback(
    (own: string | undefined) => [...relationshipNames(document).filter((n) => n !== own), ...otherDrafts.map((d) => relationshipValues(d).name)],
    [document, otherDrafts],
  );

  const warehouse = useWarehouseAccess();
  const [openedOn] = useState(() => relationshipValues(initialFragment ?? blank));
  const textsOnly = blocksDatasets(warehouse, document, [openedOn.from, openedOn.to].filter(Boolean)) ? warehouse.reason : null;

  const editor = useElementEditor({
    modelId,
    modelVersion,
    kind: 'relationship',
    element: opened,
    initialFragment: initialFragment ?? blank,
    canWrite,
    textsOnly,
    fallbackName: 'the new relationship',
    missing: (f, stored) => missingInRelationship(f, namesTaken(stored?.element.key), fixed),
    ...(datasetFragment ? { datasetFragment, datasetSource } : {}),
    ...(apply ? { apply } : {}),
    onSaved: (outcome) => onSaved?.(outcome),
    onClose,
    onReload,
  });
  // A reload can bring another row: a new name, status or check
  const { element } = editor;
  const takenNames = useMemo(() => namesTaken(element?.key), [namesTaken, element?.key]);
  const v = relationshipValues(editor.fragment);

  // ---------------------------------------------------------------- AI
  const aiAvailable = useAiAvailable(canWrite && textsOnly === null);
  const ai = useAiDraft(modelId);
  /** The datasets the open panel is about; null: closed. */
  const [aiScope, setAiScope] = useState<string[] | null>(null);
  const latest = useRef(editor.fragment);
  latest.current = editor.fragment;

  /** The candidate, with a description the person already wrote when it brings none. */
  const use = (candidate: Fragment) => {
    const description = relationshipValues(latest.current).description;
    editor.applyAiDraft(description && !relationshipValues(candidate).description ? withRelationshipValues(candidate, { description }) : candidate);
  };

  const suggest = async () => {
    const scope = [v.from, v.to].filter(Boolean);
    setAiScope(scope);
    if (scope.length === 0) return ai.reset();
    const asked = editor.fragment;
    const answer = await ai.ask({
      kind: 'relationship',
      ...(element ? { elementId: element.id } : {}),
      ...(datasetFragment ? { datasetFragment } : {}),
      ...(otherDrafts.length > 0 ? { exclude: otherDrafts } : {}),
      // Two ends: one draft on top of the form. One: candidates, each with its own name
      ...(scope.length === 2 ? { from: v.from, to: v.to, fragment: asked } : { dataset: scope[0] }),
    });
    // One draft for a form without columns, description or a changed cardinality goes straight in; what a person filled in or chose is not replaced
    const form = relationshipValues(asked);
    const empty = !form.description && form.cardinality !== 'one_to_one' && form.pairs.every((p) => !p.from && !p.to);
    if (answer && scope.length === 2 && answer.drafts.length === 1 && empty && latest.current === asked) use(answer.drafts[0].fragment);
  };

  // ---------------------------------------------------------------- check
  const stored: ElementCheck | null =
    element && !editor.dirty && element.checkStatus !== 'not_checked'
      ? { status: element.checkStatus, reasonCode: element.reasonCode, evidence: (element.evidence ?? {}) as Record<string, unknown> }
      : null;
  const check = editor.result ? editor.result.check : stored;

  const ends = v.from || v.to;
  const mono = (name: string) => (
    <Box component="span" sx={{ fontFamily: 'monospace', color: 'text.primary' }}>
      {name || '...'}
    </Box>
  );
  return (
    <ElementEditorDialog
      editor={editor}
      title={element ? (canWrite ? `Edit ${element.name}` : element.name) : 'New relationship'}
      subtitle={ends ? <>{mono(v.from)} to {mono(v.to)}</> : undefined}
      form={
        <RelationshipForm
          fragment={editor.fragment}
          onChange={editor.update}
          datasets={datasets}
          takenNames={takenNames}
          proposeName={element === null}
          fixedDataset={fixed}
          fieldProps={editor.fieldProps}
          readOnly={editor.readOnly}
          textsOnly={textsOnly !== null}
        />
      }
      checkView={check ? <RelationshipCheckView fragment={editor.fragment} check={check} checkedAt={editor.result ? editor.checkedAt : null} /> : null}
      side={
        aiScope !== null && aiAvailable ? (
          <RelationshipCandidates
            scope={aiScope}
            loading={ai.loading}
            error={ai.error}
            result={ai.result}
            current={editor.fragment}
            onUse={use}
            onRetry={() => void suggest()}
            onClose={() => {
              setAiScope(null);
              ai.reset();
            }}
            disabled={editor.readOnly}
          />
        ) : undefined
      }
      ai={aiAvailable ? { label: 'Suggest with AI', onClick: () => void suggest(), active: aiScope !== null, loading: ai.loading } : null}
      notCheckedHint="Check compares the columns on the data source, read-only."
    />
  );
}
