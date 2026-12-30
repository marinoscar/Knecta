/**
 * The dataset editor (#623, mocks 03, 04 and 09): a new dataset with its
 * fields and relationships, or a stored one.
 *
 * A new dataset is saved with its ticked relationships in one request, and
 * its check covers them too. The relationships are kept next to the fragment,
 * not in it: the YAML tab shows the dataset alone. A stored dataset is
 * replaced (`PUT`); when its name changes, a dry run first says what changes
 * with it.
 *
 * What a stored dataset already has is written on its own: one of its fields
 * (`PUT` on the field, the only place it is renamed), the removal of one (the
 * review action "reject") and its relationships. Each write makes a new model
 * version, so the dataset must have no unsaved edits, and is loaded again.
 *
 * Everything shown of a stored dataset comes from `editor.element` and
 * `editor.stored`: a reload can bring another name and other fields.
 */
import { useCallback, useMemo, useRef, useState } from 'react';
import { Alert, Box, Button, Chip, Typography } from '@mui/material';
import { STALE_VERSION_MESSAGE, isStaleVersion, reviewElement, writeErrorMessage, type ModelElement } from '../../../../services/semanticModelElements';
import {
  MAX_DATASET_RELATIONSHIPS,
  createElement,
  replaceElement,
  type DatasetFromTable,
  type Fragment,
} from '../../../../services/semanticModelAuthoring';
import { useConfirm } from '../../../../ui';
import { findRelationship } from '../../review/relationshipDocument';
import { ElementEditorDialog } from '../ElementEditorDialog';
import { RelationshipEditor } from '../RelationshipEditor';
import { newRelationshipFragment } from '../relationshipFragment';
import type { SaveOutcome } from '../saveSequence';
import type { StoredElement } from '../storedElement';
import { useAiAvailable, useAiDraft } from '../useAiDraft';
import { useElementEditor } from '../useElementEditor';
import { AddColumnsDialog } from './AddColumnsDialog';
import { DatasetCheckView } from './DatasetCheckView';
import { DatasetForm } from './DatasetForm';
import { addFields, datasetMissing, emptyDataset, fieldNames, fieldsOf, nameOf, removeFieldAt, replaceFieldAt } from './datasetDraft';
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
import { isNewToModel, querySourceBody, type ModelSource } from './modelSource';
import { EditQueryDialog } from './query/EditQueryDialog';
import { QuerySourceBlock } from './query/QuerySourceBlock';
import { isQueryDataset, listOf, originOf, shortTable, tablesNamedIn, uncheckedSince, withQuery, type QueryOrigin } from './query/queryDataset';
import type { TestedQuery } from './query/QueryStep';
import { checkInWords, inWords, saveNewQueryDataset } from './query/saveNewQueryDataset';
import { useWarehouseAccess } from '../../../access/WarehouseAccess';
import { confirmRename } from './RenameDependents';
import { findStoredField } from './storedField';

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
  /** The stored dataset and its fragment; null for a new one. Read when the editor opens. */
  opened: StoredElement | null;
  /** What a new dataset starts from (the draft of a table); default empty. Read when the editor opens. */
  initialFragment?: Fragment;
  fromTable?: TableDraft;
  /**
   * A new dataset made from a query that passed its test (#672). A stored
   * query dataset needs none of this: the editor sees that its source is a query.
   */
  query?: {
    /** The tables the query reads, and the table of each column, as the test said. */
    origin: QueryOrigin;
    /** "Edit query": back to the query step, with the draft of this editor. */
    onEditQuery: (fragment: Fragment) => void;
  };
  /**
   * "Edit query" from another screen (#673): a stored query dataset opens with
   * the query step over it. Read when the editor opens; nothing for any other dataset.
   */
  startWithQuery?: boolean;
  canWrite: boolean;
  onSaved: (outcome: SaveOutcome) => void;
  onClose: () => void;
  onReload: () => void;
}

const count = (n: number, one: string, many: string) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

/** What is open on top of the dataset. `stored`: a field or relationship the model has, saved by its own editor. */
type Open =
  | { kind: 'field'; index: number | null; stored: StoredElement | null }
  | { kind: 'columns' }
  | { kind: 'query' }
  | { kind: 'relationship'; row: DraftRelationship | null; stored: StoredElement | null }
  | null;

/** A field and a relationship are written on their own, and a write takes the whole dataset's draft along: save that first. */
const SAVE_FIRST = 'Save the dataset first';

/** A name typed over in the YAML would rename or remove a stored field with the dataset, which the API refuses. */
function storedFieldGone(fragment: Fragment, stored: string[]): string | null {
  const names = fieldNames(fragment);
  const gone = stored.find((n) => !names.includes(n));
  return gone === undefined ? null : `The stored field ${gone} is missing from the draft. Put it back: rename or remove it with its own buttons in the Fields list.`;
}

/** A new dataset from a query is stored with one field per result column: a column whose field was renamed or removed in the YAML would come back. */
function columnFieldGone(fragment: Fragment, columns: string[]): string | null {
  const names = fieldNames(fragment);
  const gone = columns.find((n) => !names.includes(n));
  return gone === undefined ? null : `The field ${gone} is missing from the draft. Each column of the query is a field: put it back, or take the column out of the query with Edit query.`;
}

export function DatasetEditor({ modelId, modelVersion, document, source, opened, initialFragment: newFragment, fromTable, query, startWithQuery = false, canWrite, onSaved, onClose, onReload }: DatasetEditorProps) {
  const confirm = useConfirm();
  const warehouse = useWarehouseAccess();
  const [initialFragment] = useState<Fragment>(() => opened?.fragment ?? newFragment ?? emptyDataset(source?.choice));
  const [rows, setRows] = useState<DraftRelationship[]>(() =>
    fromTable ? foreignKeyRows(fromTable.relationships.map((r) => r.fragment), nameOf(initialFragment)) : [],
  );
  const [open, setOpen] = useState<Open>(() => (startWithQuery && canWrite && source && opened && !warehouse.blocks(opened.fragment) && isQueryDataset(opened.fragment) ? { kind: 'query' } : null));
  const [compact, setCompact] = useState(false);
  const [notice, setNotice] = useState<{ text: string; severity: 'info' | 'success' | 'warning' | 'error'; reload?: boolean } | null>(null);
  /** The model version a write of a field or relationship made; until it is loaded the form shows the one before. */
  const [awaited, setAwaited] = useState(0);
  const loading = modelVersion < awaited;
  /** The row of a stored field is being asked for, or the field is being rejected. */
  const [fieldBusy, setFieldBusy] = useState(false);
  const ticked = rows.filter((r) => r.ticked);
  /** The source is a query, decided when the editor opens: the form of a query dataset has no Source input to type a table in. */
  const [isQuery] = useState(() => query !== undefined || isQueryDataset(initialFragment));
  const [origin, setOrigin] = useState<QueryOrigin | null>(query?.origin ?? null);
  /** The query the editor opened with: the one that was tested. */
  const [openedSql] = useState(() => (typeof initialFragment.source === 'string' ? initialFragment.source : ''));
  /** A new dataset from a query: the API makes its fields from the columns, so each column keeps its field until the save. */
  const queryColumns = useMemo(() => (query ? fieldNames(initialFragment) : []), [query, initialFragment]);
  /** What the save of a new query dataset has to tell besides "saved". */
  const saveNotes = useRef<string[]>([]);
  /** #647: the connection chosen for a new dataset goes with every request about it. */
  const datasetSource = opened ? undefined : source?.choice;

  const textsOnly = opened && warehouse.blocks(opened.fragment) ? warehouse.reason : null;

  const editor = useElementEditor<DatasetCheckResult>({
    modelId,
    modelVersion,
    kind: 'dataset',
    element: opened?.element ?? null,
    initialFragment,
    canWrite,
    textsOnly,
    fallbackName: 'the new dataset',
    // A new dataset from a query: the query was written and tested before this editor opened
    unsavedWork: query !== undefined,
    missing: (f, stored) =>
      datasetMissing(f, isQuery) ??
      storedFieldGone(f, stored ? fieldNames(stored.fragment) : []) ??
      columnFieldGone(f, queryColumns) ??
      (ticked.length > MAX_DATASET_RELATIONSHIPS ? `One save takes at most ${MAX_DATASET_RELATIONSHIPS} relationships. Untick some to save.` : null),
    ...(opened
      ? {
          // The dry run of a rename also describes a changed query, so it can be refused for the query's reasons
          beforeSave: (f: Fragment, version: number, stored: StoredElement | null) =>
            confirmRename(confirm, modelId, stored?.element ?? opened.element, f, version).catch((err: unknown) => {
              throw isQueryDataset(initialFragment) ? inWords(err) : err;
            }),
          // A query dataset: the API describes a changed query before it stores it, and its refusals are about the query
          ...(isQueryDataset(initialFragment)
            ? {
                write: (f: Fragment, version: number) =>
                  replaceElement(modelId, opened.element.id, { fragment: f }, version).catch((err: unknown) => {
                    throw inWords(err);
                  }),
              }
            : {}),
        }
      : {
          runCheck: (f: Fragment, o: { run: boolean; modelVersion: number }) => checkDataset(modelId, f, rows, { ...o, ...(datasetSource ? { datasetSource } : {}) }).catch((err: unknown) => {
              throw query && isNewToModel(source) ? checkInWords(err) : err;
            }),
          write: async (f: Fragment, version: number) => {
            if (query) {
              const saved = await saveNewQueryDataset(modelId, f, initialFragment, version, querySourceBody(source));
              saveNotes.current = saved.notes;
              return saved.written;
            }
            const relationships = tickedFragments(rows, nameOf(f));
            return createElement(modelId, { kind: 'dataset', fragment: f, ...(relationships.length > 0 ? { relationships } : {}), ...(datasetSource ? { datasetSource } : {}) }, version);
          },
        }),
    onSaved: (outcome) => {
      const notes = saveNotes.current;
      onSaved(notes.length === 0 ? outcome : { ...outcome, complete: false, message: `${outcome.message.replace(/\.$/, '')}. ${notes.join(' ')}` });
    },
    onClose,
    onReload,
  });
  // A reload can bring another row and fragment: a new name, status or list of fields
  const { fragment, element, stored } = editor;
  const storedFields = useMemo(() => (stored ? fieldNames(stored.fragment) : []), [stored]);
  const name = nameOf(fragment);
  const result = editor.result as DatasetCheckResult | null;
  /** The stored check lost its result when the query or the key changed: said until a check runs or the draft changes. */
  const unchecked = isQuery && !editor.dirty && editor.busy !== 'check' ? uncheckedSince(element) : null;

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
  const unnamed = datasetMissing(fragment, isQuery);

  const askDescriptions = async () => {
    setNotice(null);
    const asked = fragment;
    const answer = await describe.ask({ kind: 'dataset', fragment: asked, ...(element ? { elementId: element.id } : {}) });
    if (!answer) return;
    // Typed over in the YAML while the AI was answering: what a person wrote stays
    if (latest.current !== asked) setNotice({ text: 'The draft changed while the AI was answering, so its answer was left out. Ask again to use it.', severity: 'info' });
    else if (answer.drafts.length === 0) setNotice({ text: 'The AI proposed nothing for this dataset.', severity: 'info' });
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
  const locked = editor.readOnly || describe.loading || loading || fieldBusy;
  const storedBlocked = editor.dirty ? SAVE_FIRST : null;
  const [tableFields] = useState(() => (fromTable || query ? fieldNames(initialFragment) : null));
  const onePerColumn = tableFields !== null && JSON.stringify(tableFields) === JSON.stringify(fieldNames(fragment));

  const applyField = (index: number | null, field: Fragment) => {
    setOpen(null);
    if (index === null) return editor.update((f) => addFields(f, [field]));
    const before = nameOf(fieldsOf(fragment)[index]);
    editor.update((f) => replaceFieldAt(f, index, field));
    if (before && before !== nameOf(field)) setRows((cur) => cur.map((r) => renameRowField(r, before, nameOf(field))));
  };

  /** A field or relationship was stored on its own: the dataset goes on from the version it made. */
  const goOn = (version: number, text: string, complete: boolean) => {
    setOpen(null);
    setNotice({ text, severity: complete ? 'success' : 'warning' });
    setAwaited(version);
    editor.reload(false);
  };

  /** The model has a newer version than this editor. There is nothing unsaved here, so it is simply loaded. */
  const storedFailed = (err: unknown) => {
    if (isStaleVersion(err)) {
      setNotice({ text: 'The model changed in the meantime and was loaded again. Look at it, then try again.', severity: 'warning' });
      editor.reload(false);
    } else setNotice({ text: writeErrorMessage(err), severity: 'error' });
  };

  /** What was asked for is not in the loaded model as it is listed: a blank editor would replace it with nothing. */
  const refuse = () => setNotice({ text: STALE_VERSION_MESSAGE, severity: 'warning', reload: true });

  const editField = async (index: number) => {
    const field = nameOf(fieldsOf(fragment)[index] ?? {});
    // With unsaved edits (an AI draft of the descriptions, for one) a stored field is edited as part of the draft, without its name
    if (!element || !storedFields.includes(field) || editor.dirty) return setOpen({ kind: 'field', index, stored: null });
    setNotice(null);
    setFieldBusy(true);
    try {
      const row = await findStoredField(modelId, element.key, field);
      const own = stored && fieldsOf(stored.fragment).find((f) => nameOf(f) === field);
      if (row && own) setOpen({ kind: 'field', index, stored: { element: row, fragment: own } });
      else refuse();
    } catch (err) {
      storedFailed(err);
    } finally {
      setFieldBusy(false);
    }
  };

  const removeField = async (index: number) => {
    const field = nameOf(fieldsOf(fragment)[index] ?? {});
    if (!element || !storedFields.includes(field)) return editor.update((f) => removeFieldAt(f, index));
    const ok = await confirm({
      title: `Reject ${field}?`,
      body: 'The model already has this field, so removing it rejects it. It leaves the model now, not when you save the dataset. It stays in the review list as Rejected, where you can restore it.',
      confirmLabel: 'Reject field',
      destructive: true,
    });
    if (!ok) return;
    setNotice(null);
    setFieldBusy(true);
    try {
      const row = await findStoredField(modelId, element.key, field);
      if (!row) return refuse();
      const { modelVersion: version } = await reviewElement(modelId, row.id, 'rejected', modelVersion);
      goOn(version, `${field} was rejected. The review list keeps it, and can restore it.`, true);
    } catch (err) {
      storedFailed(err);
    } finally {
      setFieldBusy(false);
    }
  };

  // ---------------------------------------------------------------- the query
  const sql = typeof fragment.source === 'string' ? fragment.source : '';
  const reads = useMemo(() => (origin && origin.reads.length > 0 ? origin.reads : tablesNamedIn(sql)), [origin, sql]);
  /** A query that passed its test replaces the one of a stored dataset: a field per column it gained. */
  const takeQuery = (tested: TestedQuery) => {
    setOpen(null);
    setOrigin(originOf(tested.columns, tested.reads));
    const { added, lost } = withQuery(fragment, tested.sql, tested.columns);
    editor.update((f) => withQuery(f, tested.sql, tested.columns).fragment);
    const parts = [
      'The query is in the draft. Nothing is stored until you save.',
      added.length > 0 ? `Added ${count(added.length, 'field', 'fields')} for the new ${added.length === 1 ? 'column' : 'columns'}: ${added.join(', ')}.` : '',
      lost.length > 0 ? `The result no longer has the ${lost.length === 1 ? 'column' : 'columns'} of ${lost.join(', ')}: a save is refused while a metric or a relationship uses ${lost.length === 1 ? 'it' : 'them'}.` : '',
    ];
    setNotice({ text: parts.filter(Boolean).join(' '), severity: lost.length > 0 ? 'warning' : 'info' });
  };
  const sourceProblem = editor.fieldProps('/source');
  const querySource = isQuery ? (
    <QuerySourceBlock
      modelId={modelId}
      sql={sql}
      reads={reads}
      source={source}
      readOnly={locked || !canWrite || textsOnly !== null}
      onEditQuery={() => (query ? query.onEditQuery(fragment) : setOpen({ kind: 'query' }))}
      onTested={setOrigin}
      problem={sourceProblem.error ? String(sourceProblem.helperText) : null}
    />
  ) : null;

  // ---------------------------------------------------------------- relationships
  const otherDrafts = useMemo(
    () => (open?.kind === 'relationship' ? rows.filter((r) => r.id !== open.row?.id).map((r) => rowFragment(r, name)) : []),
    [open, rows, name],
  );
  const addRelationship = () => {
    if (!element) setCompact(true);
    setOpen({ kind: 'relationship', row: null, stored: null });
  };
  const editRelationship = (row: ModelElement) => {
    const own = findRelationship(document, row.key);
    if (own) setOpen({ kind: 'relationship', row: null, stored: { element: row, fragment: own } });
    else refuse();
  };
  const close = useCallback(() => setOpen(null), []);

  const status = result?.check?.status;
  const failed = ticked.filter((r) => result?.rows?.[r.id]?.check?.status === 'failed').length;
  const blocked = editor.stale || editor.reloading || editor.gone !== null;
  const settled = !blocked && !element && ticked.length > 0 && result?.valid === true && editor.busy === null && editor.step === null && editor.missing === null && !editor.yamlInvalid;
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
  ) : query ? (
    <>
      From a query{reads.length > 0 && <> over {listOf(reads.map(shortTable))}</>} · {editor.tab === 'yaml' ? 'the YAML is the same draft as the form' : 'filled from the query result'}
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
        <Alert
          severity={notice.severity}
          {...(loading
            ? { action: <Button color="inherit" size="small" sx={{ minHeight: { xs: 44, sm: 32 } }} onClick={() => editor.reload(false)}>Load again</Button> }
            : notice.reload
              ? {
                  action: (
                    <Button
                      color="inherit"
                      size="small"
                      sx={{ minHeight: { xs: 44, sm: 32 } }}
                      onClick={() => {
                        setNotice(null);
                        editor.reload(false);
                      }}
                    >
                      Reload
                    </Button>
                  ),
                }
              : { onClose: () => setNotice(null) })}
        >
          {notice.text}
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
        onAddField={() => setOpen({ kind: 'field', index: null, stored: null })}
        // A query dataset has the columns of its stored query (#673); a new one is one field per column already
        onAddColumns={source && (!isQuery || opened) ? () => setOpen({ kind: 'columns' }) : null}
        {...(querySource ? { query: { source: querySource, from: origin?.from ?? {} } } : {})}
        lockedFields={queryColumns}
        structureLocked={textsOnly}
        onEditField={(index) => void editField(index)}
        onRemoveField={(index) => void removeField(index)}
        storedFields={storedFields}
        storedBlocked={storedBlocked}
      />
      {element ? (
        <StoredRelationships
          modelId={modelId}
          dataset={element.key}
          modelVersion={modelVersion}
          {...(locked ? {} : { onAdd: addRelationship, onEdit: editRelationship })}
          blocked={storedBlocked}
          addBlocked={textsOnly}
        />
      ) : query ? (
        <Typography variant="body2" color="text.secondary">
          Relationships of this dataset are added after it is saved, from the dataset or the Relationships tab.
        </Typography>
      ) : (
        <DraftRelationships
          rows={rows}
          dataset={name}
          result={result}
          readOnly={locked}
          onTick={(id, on) => changeRows((cur) => cur.map((r) => (r.id === id ? { ...r, ticked: on } : r)))}
          onAdd={addRelationship}
          onEdit={(row) => setOpen({ kind: 'relationship', row, stored: null })}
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
        checkView={
          result ? (
            <DatasetCheckView result={result.dataset ?? result} checkedAt={editor.checkedAt} query={isQuery} />
          ) : unchecked ? (
            <Box component="section" aria-label="Check result" data-check="not_checked" sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1.5, border: 1, borderColor: 'divider', borderRadius: 1, p: 2, minWidth: 0 }}>
              <Box sx={{ flex: '1 1 240px', minWidth: 0 }}>
                <Typography component="h3" variant="subtitle1" sx={{ fontWeight: 600 }}>
                  {unchecked}
                </Typography>
                <Typography variant="body2" color="text.secondary">
                  Check runs the query read-only and proves the primary key again. Nothing is stored.
                </Typography>
              </Box>
              <Button variant="outlined" onClick={() => void editor.check()} disabled={!editor.canCheck} title={textsOnly ?? undefined} sx={{ minHeight: 44 }}>
                Check
              </Button>
            </Box>
          ) : null
        }
        ai={
          aiAvailable
            ? { label: 'Draft descriptions with AI', onClick: () => void askDescriptions(), active: false, loading: describe.loading, disabled: unnamed !== null || editor.yamlInvalid }
            : null
        }
        headerChips={query && sql === openedSql ? <Chip size="small" color="success" variant="outlined" label="Query tested" /> : undefined}
        notCheckedHint={
          isQuery
            ? 'Check runs the query read-only, compares its columns with the fields, and proves the primary key is unique.'
            : "Check looks at the Ossie schema, the model's rules, and the source and columns on the connection."
        }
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
          {...(open.stored
            ? {
                stored: open.stored,
                onSaved: (o: SaveOutcome) => goOn(o.modelVersion, o.message, o.complete),
              }
            : {
                draft: { dataset: fragment, index: open.index, ...(element ? { datasetElementId: element.id } : {}), onApply: (f: Fragment) => applyField(open.index, f) },
                nameLocked:
                  open.index !== null && storedFields.includes(nameOf(fieldsOf(fragment)[open.index] ?? {}))
                    ? `${SAVE_FIRST} to rename this field`
                    : open.index !== null && queryColumns.includes(nameOf(fieldsOf(fragment)[open.index] ?? {}))
                      ? 'A field of a new query dataset is named after its column. Rename the column in the query with AS, or rename the field after the save.'
                      : null,
              })}
          canWrite={canWrite}
          textsOnly={textsOnly}
          onClose={close}
          onReload={open.stored ? () => editor.reload(false) : onReload}
        />
      )}
      {open?.kind === 'columns' && source && (
        <AddColumnsDialog
          source={source}
          dataset={fragment}
          {...(opened ? { stored: { modelId, elementId: opened.element.id } } : {})}
          onAdd={(fields) => {
            setOpen(null);
            editor.update((f) => addFields(f, fields));
          }}
          onClose={close}
        />
      )}
      {open?.kind === 'query' && source && <EditQueryDialog modelId={modelId} source={source} datasetName={name} sql={sql} onUse={takeQuery} onClose={close} />}
      {open?.kind === 'relationship' && (
        <RelationshipEditor
          key={open.row?.id ?? open.stored?.element.id ?? 'new'}
          modelId={modelId}
          modelVersion={modelVersion}
          document={document}
          canWrite={canWrite}
          onClose={close}
          {...(element
            ? {
                element: open.stored?.element ?? null,
                initialFragment: open.stored?.fragment ?? newRelationshipFragment({ from: element.key }),
                onSaved: (o: SaveOutcome) => goOn(o.modelVersion, o.message, o.complete),
                // Nothing is unsaved in the dataset, so it goes to the new version with the relationship
                onReload: () => editor.reload(false),
              }
            : {
                ...(open.row ? { initialFragment: rowFragment(open.row, name) } : {}),
                datasetFragment: fragment,
                datasetSource,
                otherDrafts,
                onReload,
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
