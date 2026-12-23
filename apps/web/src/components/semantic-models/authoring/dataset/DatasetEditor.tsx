/**
 * The dataset editor (#623, mocks 03, 04 and 09): a new dataset with its
 * fields and relationships, or a stored one.
 *
 * A new dataset is saved with its ticked relationships in one request, and
 * its check covers them too. The relationships are kept next to the fragment,
 * not in it: the YAML tab shows the dataset alone. A stored dataset is
 * replaced (`PUT`); when its name changes, a dry run first says what changes
 * with it.
 */
import { useCallback, useMemo, useRef, useState } from 'react';
import { Alert, Box, Typography } from '@mui/material';
import type { ModelElement } from '../../../../services/semanticModelElements';
import {
  MAX_DATASET_RELATIONSHIPS,
  createElement,
  replaceElement,
  type DatasetFromTable,
  type ElementDependent,
  type Fragment,
} from '../../../../services/semanticModelAuthoring';
import { useConfirm } from '../../../../ui';
import { ElementEditorDialog } from '../ElementEditorDialog';
import type { SaveOutcome } from '../saveSequence';
import { useAiAvailable, useAiDraft } from '../useAiDraft';
import { useElementEditor } from '../useElementEditor';
import { AddColumnsDialog } from './AddColumnsDialog';
import { DatasetCheckView } from './DatasetCheckView';
import { DatasetForm } from './DatasetForm';
import { addFields, datasetMissing, fieldNames, fieldsOf, nameOf, removeFieldAt, replaceFieldAt } from './datasetDraft';
import {
  checkDataset,
  draftRelationship,
  foreignKeyRows,
  renameRowField,
  rowFragment,
  tickedFragments,
  type DatasetCheckResult,
  type DraftRelationship,
} from './datasetRelationships';
import { DraftRelationships, StoredRelationships } from './DatasetRelationshipsSection';
import { FieldEditor } from './FieldEditor';
import type { ModelSource } from './modelSource';
import { RELATIONSHIP_EDITOR } from './relationshipEditorSlot';

/** A table of the catalog and the draft made from it. */
export interface TableDraft extends DatasetFromTable {
  /** "public.returns". */
  table: string;
}

export interface DatasetEditorProps {
  modelId: string;
  modelVersion: number;
  /** The stored Ossie document. */
  document: Record<string, unknown> | null;
  /** Null when the connection is gone: the columns of a table cannot be read then. */
  source: ModelSource | null;
  /** The stored dataset; null for a new one. */
  element: ModelElement | null;
  /** The stored fragment, the draft of a table, or `emptyDataset()`. Read once. */
  initialFragment: Fragment;
  fromTable?: TableDraft;
  canWrite: boolean;
  onSaved: (outcome: SaveOutcome) => void;
  onClose: () => void;
  onReload: () => void;
}

const count = (n: number, one: string, many: string) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

const CHANGE_TEXT: Record<ElementDependent['change'], string> = {
  rewritten: 'is rewritten for the new name',
  check_reset: 'has to be checked again',
  none: 'does not change',
};

/** What a rename changes elsewhere in the model. */
function Dependents({ items }: { items: ElementDependent[] }) {
  return (
    <>
      <Typography variant="body2" sx={{ mb: 1 }}>
        The model uses this dataset in {count(items.length, 'other place', 'other places')}:
      </Typography>
      <Box component="ul" sx={{ m: 0, pl: 2.5, maxHeight: 280, overflowY: 'auto' }}>
        {items.map((d) => (
          <Typography component="li" variant="body2" key={`${d.kind}:${d.key}`} sx={{ overflowWrap: 'anywhere' }}>
            {d.kind}{' '}
            <Box component="span" sx={{ fontFamily: 'monospace' }}>
              {d.key}
            </Box>{' '}
            {d.needsEdit ? 'has to be edited by hand afterwards' : CHANGE_TEXT[d.change]}
          </Typography>
        ))}
      </Box>
    </>
  );
}

type Open = { kind: 'field'; index: number | null } | { kind: 'columns' } | { kind: 'relationship'; row: DraftRelationship | null } | null;

export function DatasetEditor({ modelId, modelVersion, document, source, element, initialFragment, fromTable, canWrite, onSaved, onClose, onReload }: DatasetEditorProps) {
  const confirm = useConfirm();
  const [rows, setRows] = useState<DraftRelationship[]>(() =>
    fromTable ? foreignKeyRows(fromTable.relationships.map((r) => r.fragment), nameOf(initialFragment)) : [],
  );
  const [open, setOpen] = useState<Open>(null);
  const [compact, setCompact] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const ticked = rows.filter((r) => r.ticked);

  const editor = useElementEditor<DatasetCheckResult>({
    modelId,
    modelVersion,
    kind: 'dataset',
    element,
    initialFragment,
    canWrite,
    fallbackName: 'the new dataset',
    missing: (f) => datasetMissing(f) ?? (ticked.length > MAX_DATASET_RELATIONSHIPS ? `One save takes at most ${MAX_DATASET_RELATIONSHIPS} relationships. Untick some to save.` : null),
    ...(element
      ? {
          beforeSave: async (f: Fragment, version: number) => {
            const name = nameOf(f);
            if (name === element.key) return true;
            const { dependents } = await replaceElement(modelId, element.id, { fragment: f, dryRun: true }, version);
            if (dependents.length === 0) return true;
            return confirm({ title: `Rename ${element.key} to ${name}?`, body: <Dependents items={dependents} />, confirmLabel: 'Rename' });
          },
        }
      : {
          runCheck: (f: Fragment, o: { run: boolean; modelVersion: number }) => checkDataset(modelId, f, rows, o),
          write: (f: Fragment, version: number) => {
            const relationships = tickedFragments(rows, nameOf(f));
            return createElement(modelId, { kind: 'dataset', fragment: f, ...(relationships.length > 0 ? { relationships } : {}) }, version);
          },
        }),
    onSaved,
    onClose,
    onReload,
  });
  const { fragment } = editor;
  const name = nameOf(fragment);
  const result = editor.result as DatasetCheckResult | null;

  /** Every change of the relationships makes the last check an old one. */
  const changeRows = (next: (rows: DraftRelationship[]) => DraftRelationship[]) => {
    editor.touch();
    setRows(next);
  };

  // ---------------------------------------------------------------- AI
  const aiAvailable = useAiAvailable(canWrite);
  const describe = useAiDraft(modelId);
  const discover = useAiDraft(modelId);
  const latest = useRef(fragment);
  latest.current = fragment;
  const unnamed = datasetMissing(fragment);

  const askDescriptions = async () => {
    setNotice(null);
    const asked = fragment;
    const answer = await describe.ask({ kind: 'dataset', fragment: asked, ...(element ? { elementId: element.id } : {}) });
    if (!answer) return;
    // Typed over in the YAML while the AI was answering: what a person wrote stays
    if (latest.current !== asked) setNotice('The draft changed while the AI was answering, so its answer was left out. Ask again to use it.');
    else if (answer.drafts.length === 0) setNotice('The AI proposed nothing for this dataset.');
    else editor.applyAiDraft(answer.drafts[0].fragment);
  };

  const askRelationships = async () => {
    setCompact(true);
    const own = name;
    const answer = await discover.ask({ kind: 'relationship', dataset: own, datasetFragment: fragment, exclude: rows.map((r) => rowFragment(r, own)) });
    // Unticked candidates are not part of the save, so the draft and its check stay as they are
    if (answer) setRows((cur) => [...cur, ...answer.drafts.map((d) => draftRelationship(d.fragment, 'ai', own, { ticked: false, reason: d.reason }))]);
  };

  // ---------------------------------------------------------------- fields
  const locked = editor.readOnly || describe.loading;
  const storedFields = useMemo(() => (element ? fieldNames(initialFragment) : []), [element, initialFragment]);
  const [tableFields] = useState(() => (fromTable ? fieldNames(initialFragment) : null));
  const onePerColumn = tableFields !== null && JSON.stringify(tableFields) === JSON.stringify(fieldNames(fragment));

  const applyField = (index: number | null, field: Fragment) => {
    setOpen(null);
    if (index === null) return editor.update((f) => addFields(f, [field]));
    const before = nameOf(fieldsOf(fragment)[index]);
    editor.update((f) => replaceFieldAt(f, index, field));
    if (before && before !== nameOf(field)) setRows((cur) => cur.map((r) => renameRowField(r, before, nameOf(field))));
  };

  // ---------------------------------------------------------------- relationships
  const RelationshipEditor = RELATIONSHIP_EDITOR;
  const addRelationship = () => {
    if (!element) setCompact(true);
    setOpen({ kind: 'relationship', row: null });
  };
  const close = useCallback(() => setOpen(null), []);

  const status = result?.check?.status;
  const failed = ticked.filter((r) => result?.rows?.[r.id]?.check?.status === 'failed').length;
  const settled = !element && ticked.length > 0 && result?.valid === true && editor.busy === null && editor.step === null && editor.missing === null && !editor.yamlInvalid;
  const saves = `Saves the dataset and ${count(ticked.length, 'relationship', 'relationships')}.`;
  const footerHint =
    settled && status === 'failed'
      ? `${saves} ${failed === 0 ? 'The dataset can be saved, not accepted.' : failed === 1 ? 'The failed one can be saved, not accepted.' : 'The failed ones can be saved, not accepted.'}`
      : settled && status === 'inconclusive'
        ? `${saves} What could not be checked can be saved, and accepted later from the review list.`
        : undefined;

  const from = fromTable ? (
    <>
      From the table{' '}
      <Box component="span" sx={{ fontFamily: 'monospace', color: 'text.primary', overflowWrap: 'anywhere' }}>
        {typeof initialFragment.source === 'string' ? initialFragment.source : fromTable.table}
      </Box>{' '}
      · {editor.tab === 'yaml' ? 'the YAML is the same draft as the form' : 'filled from the database catalog, no AI call'}
    </>
  ) : element ? (
    'The dataset, its fields and its relationships'
  ) : (
    'By hand, in a form or in YAML'
  );

  const form = (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2.5, minWidth: 0 }}>
      {fromTable && fromTable.warnings.length > 0 && (
        <Alert severity="warning">
          {fromTable.warnings.map((w, i) => (
            <Box key={i}>{w.message}</Box>
          ))}
        </Alert>
      )}
      {describe.error && <Alert severity="error">{describe.error}</Alert>}
      {notice && (
        <Alert severity="info" onClose={() => setNotice(null)}>
          {notice}
        </Alert>
      )}
      {describe.loading && (
        <Alert severity="info" role="status">
          The AI is drafting descriptions, synonyms and instructions. The form is locked until it answers.
        </Alert>
      )}
      <DatasetForm
        modelId={modelId}
        fragment={fragment}
        onChange={editor.update}
        fieldProps={editor.fieldProps}
        readOnly={locked}
        elementId={element && aiAvailable ? element.id : null}
        descriptionHelp={fromTable && typeof initialFragment.description === 'string' && fragment.description === initialFragment.description ? 'From the table comment' : undefined}
        onePerColumn={onePerColumn}
        compact={compact}
        onExpand={() => setCompact(false)}
        onAddField={() => setOpen({ kind: 'field', index: null })}
        onAddColumns={source ? () => setOpen({ kind: 'columns' }) : null}
        onEditField={(index) => setOpen({ kind: 'field', index })}
        onRemoveField={(index) => editor.update((f) => removeFieldAt(f, index))}
        storedFields={storedFields}
      />
      {element ? (
        <StoredRelationships
          modelId={modelId}
          dataset={element.key}
          modelVersion={modelVersion}
          onAdd={RelationshipEditor && !locked ? addRelationship : undefined}
          addBlocked={editor.dirty ? 'Save the dataset first' : null}
        />
      ) : (
        <DraftRelationships
          rows={rows}
          dataset={name}
          result={result}
          readOnly={locked}
          onTick={(id, on) => changeRows((cur) => cur.map((r) => (r.id === id ? { ...r, ticked: on } : r)))}
          onAdd={RelationshipEditor ? addRelationship : undefined}
          onEdit={RelationshipEditor ? (row) => setOpen({ kind: 'relationship', row }) : undefined}
          onRemove={(row) => changeRows((cur) => cur.filter((r) => r.id !== row.id))}
          onDiscover={aiAvailable ? () => void askRelationships() : null}
          blocked={unnamed}
          ai={discover}
        />
      )}
    </Box>
  );

  return (
    <>
      <ElementEditorDialog
        editor={editor}
        title={element ? (canWrite ? `Edit ${element.name}` : element.name) : 'New dataset'}
        subtitle={from}
        form={form}
        checkView={result ? <DatasetCheckView result={result.dataset ?? result} checkedAt={editor.checkedAt} /> : null}
        ai={
          aiAvailable
            ? { label: 'Draft descriptions with AI', onClick: () => void askDescriptions(), active: false, loading: describe.loading, disabled: unnamed !== null || editor.yamlInvalid }
            : null
        }
        notCheckedHint="Check looks at the Ossie schema, the model's rules, and the source and columns on the connection."
        footerHint={footerHint && <Typography variant="body2" color="text.secondary">{footerHint}</Typography>}
        saveLabel={!element && ticked.length > 0 ? `Save dataset and ${count(ticked.length, 'relationship', 'relationships')}` : 'Save'}
        yamlNote="One dataset in Ossie 0.1.1. A change here is also in the form."
      />
      {open?.kind === 'field' && (
        <FieldEditor
          modelId={modelId}
          modelVersion={modelVersion}
          dataset={name}
          takenNames={fieldNames(fragment)}
          draft={{ dataset: fragment, index: open.index, ...(element ? { datasetElementId: element.id } : {}), onApply: (f) => applyField(open.index, f) }}
          nameLocked={open.index !== null && storedFields.includes(nameOf(fieldsOf(fragment)[open.index] ?? {}))}
          canWrite={canWrite}
          onClose={close}
          onReload={onReload}
        />
      )}
      {open?.kind === 'columns' && source && (
        <AddColumnsDialog
          source={source}
          dataset={fragment}
          onAdd={(fields) => {
            setOpen(null);
            editor.update((f) => addFields(f, fields));
          }}
          onClose={close}
        />
      )}
      {open?.kind === 'relationship' && RelationshipEditor && (
        <RelationshipEditor
          key={open.row?.id ?? 'new'}
          modelId={modelId}
          modelVersion={modelVersion}
          document={document}
          canWrite={canWrite}
          onClose={close}
          onReload={onReload}
          {...(element
            ? {
                initialFragment: { name: '', from: element.key, to: '', from_columns: [''], to_columns: [''] },
                onSaved: (outcome: SaveOutcome) => {
                  setOpen(null);
                  if (!outcome.complete) setNotice(outcome.message);
                  // The model has a new version: the next save of the dataset needs it
                  editor.reload(false);
                },
              }
            : {
                ...(open.row ? { initialFragment: rowFragment(open.row, name) } : {}),
                datasetFragment: fragment,
                otherDrafts: rows.filter((r) => r.id !== open.row?.id).map((r) => rowFragment(r, name)),
                apply: {
                  label: open.row ? 'Apply' : 'Add to the dataset',
                  onApply: (f: Fragment) => {
                    const made = draftRelationship(f, 'user', name, { ticked: true });
                    const edited = open.row;
                    changeRows((cur) => (edited ? cur.map((r) => (r.id === edited.id ? made : r)) : [...cur, made]));
                    setOpen(null);
                  },
                },
              })}
        />
      )}
    </>
  );
}
