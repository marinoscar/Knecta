/**
 * Add or edit one field in the shared editor frame (#623).
 *
 * - `draft`: a field of a dataset that is open in the dataset editor. It is
 *   handed back with "Apply"; nothing is stored. The API checks a field only
 *   inside a stored dataset, so the check sends the dataset with this field
 *   in it and keeps what concerns the field.
 * - `stored`: a field the model has, saved by itself (`PUT` on the field).
 *   Only here can it get another name: a dataset is never saved with a stored
 *   field renamed. The dependents of a rename are shown first.
 * - Neither: a new field of a stored dataset, saved by itself (`POST
 *   elements`, `kind: field`).
 */
import { useState } from 'react';
import { Alert } from '@mui/material';
import { checkElement, type CheckElementResult, type ElementCheck, type Fragment } from '../../../../services/semanticModelAuthoring';
import { useConfirm } from '../../../../ui';
import { fieldSourceColumn, fieldValues } from '../../review/datasetDocument';
import { reasonSentence } from '../../review/reasonSentences';
import { ElementEditorDialog } from '../ElementEditorDialog';
import { CheckResultCard } from '../EditorParts';
import { numberFormatMissing } from '../numberFormatValue';
import type { SaveOutcome } from '../saveSequence';
import type { StoredElement } from '../storedElement';
import { useElementEditor } from '../useElementEditor';
import { addFields, emptyField, fieldsOf, nameOf, replaceFieldAt } from './datasetDraft';
import { FieldForm } from './FieldForm';
import { confirmRename } from './RenameDependents';

export interface FieldDraft {
  dataset: Fragment;
  /** Position among the dataset's fields; null for a new one. */
  index: number | null;
  /** The stored dataset the draft replaces, when it has one. */
  datasetElementId?: string;
  onApply: (field: Fragment) => void;
}

export interface FieldEditorProps {
  modelId: string;
  modelVersion: number;
  /** The name of the dataset, and the fields it has. */
  dataset: string;
  takenNames: string[];
  draft?: FieldDraft;
  /** The row and the fragment of the field the model has. Read when the editor opens. */
  stored?: StoredElement;
  /** Why the name cannot change now. */
  nameLocked?: string | null;
  canWrite: boolean;
  /** Why only the name and the texts can change (no access to the connection of the dataset). */
  textsOnly?: string | null;
  onSaved?: (outcome: SaveOutcome) => void;
  onClose: () => void;
  onReload: () => void;
}

/** The part of a dataset's check that is about the field at `index`. */
export function fieldResult(result: CheckElementResult, index: number, field: Fragment): CheckElementResult {
  const at = `/fields/${index}`;
  const problems = result.problems.filter((p) => p.pointer === at || p.pointer.startsWith(`${at}/`)).map((p) => ({ ...p, pointer: p.pointer.slice(at.length) }));
  const own: CheckElementResult = { valid: problems.length === 0, problems, documentProblems: [], warnings: [], check: null };
  if (!result.check || !own.valid) return own;
  if (result.check.status === 'failed' && result.check.reasonCode === 'COLUMN_NOT_FOUND') {
    const missing = Array.isArray(result.check.evidence.missingColumns) ? result.check.evidence.missingColumns.map((c) => String(c).toLowerCase()) : [];
    const column = fieldSourceColumn(field);
    if (column === null || !missing.includes(column.toLowerCase())) return { ...own, check: { status: 'passed', reasonCode: null, evidence: {} } };
  }
  return { ...own, check: result.check };
}

export function FieldEditor({ modelId, modelVersion, dataset, takenNames, draft, stored: opened, nameLocked = null, canWrite, textsOnly = null, onSaved, onClose, onReload }: FieldEditorProps) {
  const confirm = useConfirm();
  const [start] = useState<Fragment>(() => (draft && draft.index !== null ? fieldsOf(draft.dataset)[draft.index] : emptyField()));
  /** The name the field has before this edit, as last read; null for a new one. */
  const ownName = (stored: StoredElement | null) => stored?.element.name ?? (draft && draft.index !== null ? nameOf(start) : null);

  const editor = useElementEditor({
    modelId,
    modelVersion,
    kind: 'field',
    element: opened?.element ?? null,
    initialFragment: opened?.fragment ?? start,
    canWrite,
    textsOnly,
    fallbackName: 'the new field',
    missing: (f, stored) => {
      const name = nameOf(f).trim();
      if (!name) return 'Give the field a name.';
      const own = ownName(stored);
      if (takenNames.some((n) => n !== own && n.toLowerCase() === name.toLowerCase())) return `The dataset already has a field named ${name}.`;
      return numberFormatMissing(fieldValues(f).numberFormat);
    },
    ...(draft
      ? {
          runCheck: async (field: Fragment, options: { run: boolean; modelVersion: number }) => {
            const whole = draft.index === null ? addFields(draft.dataset, [field]) : replaceFieldAt(draft.dataset, draft.index, field);
            // Position in the array as it is sent, which may hold entries that are no field
            const index = (whole.fields as unknown[]).indexOf(field);
            const result = await checkElement(
              modelId,
              { kind: 'dataset', fragment: whole, run: options.run, ...(draft.datasetElementId ? { elementId: draft.datasetElementId } : {}) },
              options.modelVersion,
            );
            return fieldResult(result, index, field);
          },
          apply: { label: draft.index === null ? 'Add to the dataset' : 'Apply', onApply: draft.onApply },
        }
      : opened
        ? {
            beforeSave: (field: Fragment, version: number, stored: StoredElement | null) =>
              confirmRename(confirm, modelId, stored?.element ?? opened.element, field, version),
          }
        : { dataset }),
    onSaved: (outcome) => onSaved?.(outcome),
    onClose,
    onReload,
  });
  // A reload can bring another row: a new name
  const own = ownName(editor.stored);

  return (
    <ElementEditorDialog
      editor={editor}
      title={own === null ? 'New field' : `Edit ${own}`}
      subtitle={`Dataset ${dataset || 'without a name yet'}`}
      form={<FieldForm fragment={editor.fragment} onChange={editor.update} nameLocked={nameLocked} isNew={own === null} readOnly={editor.readOnly} textsOnly={textsOnly !== null} fieldProps={editor.fieldProps} problems={editor.problems} />}
      checkView={editor.result?.check ? <FieldCheckView check={editor.result.check} column={fieldSourceColumn(editor.fragment)} /> : null}
      ai={null}
      notCheckedHint="Check looks for the column on the connection."
    />
  );
}

function FieldCheckView({ check, column }: { check: ElementCheck; column: string | null }) {
  // The API runs nothing for a computed field and answers `not_checked`
  if (column === null) return <Alert severity="info">This field computes a value, so there is no column to look for. Nothing ran on the data source.</Alert>;
  const title =
    check.status === 'passed'
      ? `Column ${column} found`
      : check.reasonCode === 'COLUMN_NOT_FOUND'
        ? `The table has no column ${column}`
        : check.reasonCode === 'SOURCE_NOT_FOUND'
          ? 'The table of the dataset was not found on the connection'
          : (reasonSentence(check.reasonCode) ?? 'The column could not be checked');
  return <CheckResultCard status={check.status} title={title} />;
}
