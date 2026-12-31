/**
 * OD.16 (#584): point a field at another column of its table, after a rename
 * in the data source.
 *
 * The dialog needs only the model and the element, so any screen can open it
 * (a field's row in the model editor, a finding of the Ontology Doctor). It
 * loads the model for its version, and the live columns of the table through
 * the connection's column list. Choosing a column asks for a dry run, which
 * shows what follows the field and what a person still has to edit. **Apply**
 * sends the same request with `If-Match`; a stale version offers Reload, and
 * the reloaded model is previewed again before it can be applied.
 *
 * After the apply the dialog stays open with the edits that remain, and says
 * that the ontology needs a rebuild. Full screen on a phone.
 */
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import {
  Alert,
  AlertTitle,
  Box,
  Button,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Link,
  MenuItem,
  Skeleton,
  TextField,
  Typography,
} from '@mui/material';
import { ArrowForward as ToIcon } from '@mui/icons-material';
import { ApiError, getConnectionColumns, getSemanticModel } from '../../services/api';
import { catalogFailureMessage } from '../../services/catalogFailure';
import { getDatasetColumns } from '../../services/semanticModelDatasetColumns';
import { isStaleVersion, listElements } from '../../services/semanticModelElements';
import { getElementDetail } from '../../services/semanticModelRegeneration';
import { applyFieldRemap, previewFieldRemap, remapErrorMessage, type FieldRemapResult } from '../../services/semanticModelRemap';
import type { ColumnInfo } from '../../types';
import { ErrorBanner, useBreakpoint } from '../../ui';
import { datasetSourceLabel, placeOfDataset, severalSources, sourceLabel, sourcesOfCrossQuery } from './modelSources';
import { isQueryDataset } from './authoring/dataset/query/queryDataset';
import { queryColumnsErrorMessage, resultColumns } from './queryColumns';
import { reasonSentence } from './review/reasonSentences';
import { fieldSourceColumn, findDataset, findField, sourceTable } from './review/datasetDocument';
import { problemsOf } from './review/ossieProblems';
import { CodeText } from './review/ReviewParts';

export interface RemapFieldDialogProps {
  open: boolean;
  modelId: string;
  /** The review element of the field (`semantic_model_elements`). */
  elementId: string;
  /** How the field is called on the calling screen (`orders.region`). */
  fieldLabel: string;
  /** The column the field reads now; the loaded model wins when it says otherwise. */
  currentColumn: string;
  /** Chosen when the dialog opens, if the table has it (the Doctor's rename candidate). */
  suggestedColumn?: string;
  onClose: () => void;
  /** After the remap is stored. The dialog stays open until the person closes it. */
  onApplied: (result: FieldRemapResult) => void;
  /** Offers "Run a check-up" after the remap; the dialog closes first. */
  onRunCheckup?: () => void;
}

/** Names shown per group before "Show all". */
const NAMES_SHOWN = 5;

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const count = (n: number, one: string, many: string) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

interface Loaded {
  modelVersion: number;
  /** The column the stored field reads. */
  current: string;
  /** Null when the column list could not be read (then only the suggestion can be chosen). */
  columns: ColumnInfo[] | null;
  columnsError: string | null;
  /** Column (lower case) to the other field that reads it. */
  usedBy: Map<string, string>;
  /** #647: the connection the columns are read from, for a model with several. */
  connection: string | null;
  /** #673: the dataset reads a query, so the columns are those of its result. */
  ofQuery: boolean;
}

interface Failure {
  message: string;
  problems: string[];
  stale: boolean;
}

async function loadField(modelId: string, elementId: string, currentColumn: string): Promise<Loaded> {
  const [model, element] = await Promise.all([getSemanticModel(modelId), getElementDetail(modelId, elementId)]);
  const dataset = findDataset(model.model, element.key.split('.')[0]);
  const field = findField(model.model, element.key);
  const usedBy = new Map<string, string>();
  for (const f of Array.isArray(dataset?.fields) ? dataset!.fields : []) {
    const column = f?.name === field?.name ? null : fieldSourceColumn(f);
    if (column) usedBy.set(column.toLowerCase(), String(f.name));
  }
  // The columns are those of the connection the dataset is on, which need not be the model's first
  const { sources } = model;
  const place = placeOfDataset(dataset, sources);
  // #676: a query over several connections names each of them
  const connection = sourcesOfCrossQuery(dataset, sources).length > 0 ? datasetSourceLabel(dataset, sources) : severalSources(sources) && place ? sourceLabel(place.source, sources) : null;
  const ofQuery = isQueryDataset(dataset);
  const loaded = { modelVersion: model.modelVersion, current: fieldSourceColumn(field) ?? currentColumn, usedBy, connection, ofQuery };
  if (ofQuery) {
    // A query has no table in a catalog: the API reads the columns its result has, with a run of zero rows
    try {
      const name = element.key.split('.')[0];
      const row = (await listElements(modelId, { kind: 'dataset', dataset: name, pageSize: 1 })).items.find((d) => d.key === name);
      if (!row) return { ...loaded, columns: null, columnsError: 'The table of this field is no longer in the model, so the columns of its query cannot be listed.' };
      const columns = resultColumns(await getDatasetColumns(modelId, row.id));
      if (columns.length > 0) return { ...loaded, columns, columnsError: null };
      return { ...loaded, columns: null, columnsError: 'The query returns no column.' };
    } catch (err) {
      return { ...loaded, columns: null, columnsError: queryColumnsErrorMessage(err) };
    }
  }
  const table = sourceTable(dataset);
  if (!table) return { ...loaded, columns: null, columnsError: 'The table of this field does not name a table of the database, so its columns cannot be listed.' };
  if (severalSources(sources) && !place) return { ...loaded, columns: null, columnsError: `The columns cannot be listed. ${reasonSentence('source_unknown')}` };
  try {
    const at = severalSources(sources) && place ? { connectionId: place.source.connectionId, database: place.database ?? '' } : { connectionId: model.connectionId, database: model.databaseName || place?.database || '' };
    const columns = await getConnectionColumns(at.connectionId, at.database, table.schema, table.table);
    if (columns.length > 0) return { ...loaded, columns, columnsError: null };
    return { ...loaded, columns: null, columnsError: 'The table was not found in the data source, or the connection may not read its columns.' };
  } catch (err) {
    return { ...loaded, columns: null, columnsError: `The columns of the table could not be read. ${catalogFailureMessage(err) ?? (err instanceof Error ? err.message : '')}`.trim() };
  }
}

/** One group of dependents: what happens to them, then their names. */
function Group({ title, note, names }: { title: string; note?: string; names: { key: string; label: string; note?: string; to?: string; onOpen?: () => void }[] }) {
  const [all, setAll] = useState(false);
  const shown = all ? names : names.slice(0, NAMES_SHOWN);
  return (
    <Box component="li" sx={{ px: 2, py: 1.25, '&:not(:last-of-type)': { borderBottom: 1, borderColor: 'divider' } }}>
      <Typography variant="body2" sx={{ fontWeight: 600 }}>
        {title}
      </Typography>
      {note && (
        <Typography variant="body2" color="text.secondary">
          {note}
        </Typography>
      )}
      {shown.length > 0 && (
        <Box component="ul" sx={{ m: 0, mt: 0.5, pl: 2.5 }}>
          {shown.map((n) => (
            <Typography key={n.key} component="li" variant="body2" sx={{ overflowWrap: 'anywhere' }}>
              {n.to ? (
                <Link component={RouterLink} to={n.to} onClick={n.onOpen} sx={{ display: 'inline-flex', alignItems: 'center', minHeight: { xs: 44, sm: 0 } }}>
                  {n.label}
                </Link>
              ) : (
                n.label
              )}
              {n.note && (
                <Box component="span" sx={{ color: 'text.secondary', display: { xs: 'block', sm: 'inline' } }}>
                  {' '}
                  ({n.note})
                </Box>
              )}
            </Typography>
          ))}
        </Box>
      )}
      {names.length > NAMES_SHOWN && !all && (
        <Button size="small" onClick={() => setAll(true)} sx={{ minHeight: 44 }}>
          Show all {names.length.toLocaleString('en-US')}
        </Button>
      )}
    </Box>
  );
}

function GroupList({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <Box component="section" aria-label={title}>
      <Typography variant="subtitle2" component="h3" sx={{ mb: 0.75 }}>
        {title}
      </Typography>
      <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0, border: 1, borderColor: 'divider', borderRadius: 1 }}>
        {children}
      </Box>
    </Box>
  );
}

const HIDDEN_NAMES = 'You need the ontology read permission to see which.';

/** Always shown: the API does not count what keeps the old column. */
function KeepsOldColumn() {
  return (
    <Typography variant="body2" color="text.secondary">
      Rejected elements, and new versions still waiting for a decision, keep the old column.
    </Typography>
  );
}

/** What needs a person: never changed by the remap. Links only once it is applied, so a click does not lose the preview. */
function StillToEdit({ modelId, result, applied, onOpen }: { modelId: string; result: FieldRemapResult; applied: boolean; onOpen: () => void }) {
  const { metrics, fields, verifiedQueries, verifiedQueryCount } = result.dependents;
  const toEdit = metrics.filter((m) => m.needsEdit);
  if (toEdit.length + fields.length + verifiedQueryCount === 0) return null;
  const link = (to: string) => (applied ? { to, onOpen } : {});
  return (
    <GroupList title="Still to edit by hand">
      {toEdit.length > 0 && (
        <Group
          title={count(toEdit.length, 'metric', 'metrics')}
          note="The formula may name the old column and cannot be rewritten safely."
          names={toEdit.map((m) => ({ key: m.key, label: m.key, ...link(`/semantic-models/${modelId}/metrics`) }))}
        />
      )}
      {fields.length > 0 && (
        <Group
          title={count(fields.length, 'computed field', 'computed fields')}
          note="The expression uses the old column."
          names={fields.map((f) => ({
            key: f.key,
            label: f.key,
            ...link(`/semantic-models/${modelId}/datasets?dataset=${encodeURIComponent(f.key.split('.')[0])}&field=${encodeURIComponent(f.key)}`),
          }))}
        />
      )}
      {verifiedQueryCount > 0 && (
        <Group
          title={count(verifiedQueryCount, 'verified query', 'verified queries')}
          note={`The SQL names the old column and is never changed for you.${verifiedQueries.length === 0 ? ` ${HIDDEN_NAMES}` : ''}`}
          names={verifiedQueries.map((q) => ({
            key: q.id,
            label: q.question,
            note: q.unread ? 'could not be read with certainty, so check it' : undefined,
            ...link(`/ontologies/${q.ontologyId}?section=verified`),
          }))}
        />
      )}
    </GroupList>
  );
}

/** What moves with the field. */
function Follows({ result, applied }: { result: FieldRemapResult; applied: boolean }) {
  const { relationships, metrics, concepts, conceptCount } = result.dependents;
  const rewritten = metrics.filter((m) => m.rewritten);
  const unchanged = metrics.filter((m) => !m.rewritten && !m.needsEdit);
  if (relationships.length + rewritten.length + unchanged.length + conceptCount === 0) return null;
  const names = (list: { key: string }[]) => list.map((x) => ({ key: x.key, label: x.key }));
  const checks = (tab: string) => (applied ? `Now "Not checked". Run the check again in the ${tab} tab.` : 'Back to "Not checked" after the change.');
  return (
    <GroupList title="Follows the field">
      {relationships.length > 0 && <Group title={count(relationships.length, 'relationship', 'relationships')} note={checks('Relationships')} names={names(relationships)} />}
      {rewritten.length > 0 && (
        <Group
          title={`${count(rewritten.length, 'metric', 'metrics')} rewritten`}
          note={`The formula ${applied ? 'names' : 'will name'} the new column. ${checks('Metrics')}`}
          names={names(rewritten)}
        />
      )}
      {unchanged.length > 0 && <Group title={`${count(unchanged.length, 'metric', 'metrics')} with the same formula`} note={checks('Metrics')} names={names(unchanged)} />}
      {conceptCount > 0 && (
        <Group
          title={count(conceptCount, 'business concept', 'business concepts')}
          note={`Mapped to the field, so nothing to change.${concepts.length === 0 ? ` ${HIDDEN_NAMES}` : ''}`}
          names={concepts.map((c) => ({ key: c.id, label: c.name }))}
        />
      )}
    </GroupList>
  );
}

/** Column and type, before and after. */
function Change({ result }: { result: FieldRemapResult }) {
  const row = (label: string, from: string, to: string) => (
    <>
      <Typography component="dt" variant="body2" color="text.secondary">
        {label}
      </Typography>
      <Box component="dd" sx={{ m: 0, display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1, minWidth: 0 }}>
        <CodeText>{from}</CodeText>
        <ToIcon fontSize="small" color="action" titleAccess="to" />
        <CodeText>{to}</CodeText>
      </Box>
    </>
  );
  return (
    <Box component="dl" sx={{ m: 0, display: 'grid', gridTemplateColumns: 'auto minmax(0, 1fr)', columnGap: 2, rowGap: 0.75 }}>
      {row('Column', result.from, result.to)}
      {row('Type', result.typeFrom ?? 'not recorded', result.typeTo)}
    </Box>
  );
}

export function RemapFieldDialog({
  open,
  modelId,
  elementId,
  fieldLabel,
  currentColumn,
  suggestedColumn,
  onClose,
  onApplied,
  onRunCheckup,
}: RemapFieldDialogProps) {
  const { isPhone } = useBreakpoint();
  const titleId = useId();
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [column, setColumn] = useState('');
  const [preview, setPreview] = useState<FieldRemapResult | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [applying, setApplying] = useState(false);
  const [applied, setApplied] = useState<FieldRemapResult | null>(null);
  const loadRequest = useRef(0);
  const previewRequest = useRef(0);

  const load = useCallback(
    async (keep: string) => {
      const id = ++loadRequest.current;
      previewRequest.current += 1;
      setLoading(true);
      setLoadError(null);
      setFailure(null);
      setPreview(null);
      try {
        const next = await loadField(modelId, elementId, currentColumn);
        if (id !== loadRequest.current) return;
        // The person's choice survives a reload while it can still be chosen; else the suggestion
        const free = (name: string | undefined) => {
          if (!name || same(name, next.current) || next.usedBy.has(name.toLowerCase())) return undefined;
          return next.columns ? next.columns.find((c) => same(c.name, name))?.name : name;
        };
        setColumn(free(keep) ?? free(suggestedColumn) ?? '');
        setLoaded(next);
      } catch (err) {
        if (id === loadRequest.current) setLoadError(remapErrorMessage(err, keep));
      } finally {
        if (id === loadRequest.current) setLoading(false);
      }
    },
    [modelId, elementId, currentColumn, suggestedColumn],
  );

  // A fresh dialog each time it opens. The caller's props can change after the
  // apply (its own reload), which must not start the dialog over.
  const loadRef = useRef(load);
  loadRef.current = load;
  useEffect(() => {
    if (!open) return;
    setLoaded(null);
    setApplied(null);
    setColumn('');
    void loadRef.current('');
    return () => {
      loadRequest.current += 1;
      previewRequest.current += 1;
    };
  }, [open, modelId, elementId]);

  const fail = useCallback((err: unknown, to: string) => {
    setFailure({
      message: remapErrorMessage(err, to),
      problems: err instanceof ApiError && (err.code === 'MODEL_INVALID' || err.code === 'OSSIE_SCHEMA_INVALID') ? problemsOf(err) : [],
      stale: isStaleVersion(err),
    });
  }, []);

  // The dry run, again for each column and after a reload
  useEffect(() => {
    if (!open || !loaded || !column) return;
    const id = ++previewRequest.current;
    setPreview(null);
    setFailure(null);
    previewFieldRemap(modelId, elementId, column, loaded.modelVersion)
      .then((result) => id === previewRequest.current && setPreview(result))
      .catch((err) => {
        if (id === previewRequest.current) fail(err, column);
      });
  }, [open, modelId, elementId, loaded, column, fail]);

  const apply = async () => {
    if (!loaded || !preview) return;
    setApplying(true);
    setFailure(null);
    try {
      const result = await applyFieldRemap(modelId, elementId, column, loaded.modelVersion);
      setApplied(result);
      onApplied(result);
    } catch (err) {
      // What was previewed may no longer hold: a retry previews again first
      setPreview(null);
      fail(err, column);
    } finally {
      setApplying(false);
    }
  };

  const close = () => {
    if (!applying) onClose();
  };

  const options = useMemo((): { name: string; dataType?: string }[] => {
    if (!loaded) return [];
    if (loaded.columns) return loaded.columns.filter((c) => !same(c.name, loaded.current));
    return suggestedColumn && !same(suggestedColumn, loaded.current) ? [{ name: suggestedColumn }] : [];
  }, [loaded, suggestedColumn]);
  const currentMissing = loaded?.columns ? !loaded.columns.some((c) => same(c.name, loaded.current)) : false;
  const suggestionMissing = !!suggestedColumn && !!loaded?.columns && !loaded.columns.some((c) => same(c.name, suggestedColumn));
  const previewing = column !== '' && !preview && !failure && !loading;
  const actionSx = { minHeight: 44, width: { xs: '100%', sm: 'auto' } };

  return (
    <Dialog open={open} onClose={close} fullWidth maxWidth="sm" fullScreen={isPhone} aria-labelledby={titleId}>
      <DialogTitle id={titleId} sx={{ overflowWrap: 'anywhere' }}>
        {applied ? 'Source column changed' : 'Change source column'}
      </DialogTitle>
      <DialogContent sx={{ display: 'flex', flexDirection: 'column', gap: 2.5 }}>
        {applied ? (
          <>
            <Alert severity="success" role="status">
              <CodeText>{fieldLabel}</CodeText> now reads the column <CodeText>{applied.to}</CodeText>.
            </Alert>
            <Alert severity="warning">
              <AlertTitle>Rebuild the ontology</AlertTitle>
              The Data Agent uses the new column only after each ontology built from this model is rebuilt.
            </Alert>
            <StillToEdit modelId={modelId} result={applied} applied onOpen={onClose} />
            <KeepsOldColumn />
            <Follows result={applied} applied />
          </>
        ) : (
          <>
            <Typography variant="body2" color="text.secondary">
              Point <CodeText>{fieldLabel}</CodeText> at another column of its table, for example after a rename. Its name, display name, description, synonyms
              and review status stay.
            </Typography>
            {loadError ? (
              <ErrorBanner error={loadError} onRetry={() => void load(column)} />
            ) : !loaded ? (
              <Box role="status" aria-label="Reading the columns">
                <Skeleton variant="rounded" height={56} />
                <Skeleton variant="rounded" height={120} sx={{ mt: 2 }} />
              </Box>
            ) : (
              <>
                {loaded.columnsError && (
                  <Alert
                    severity="warning"
                    action={
                      <Button color="inherit" size="small" onClick={() => void load(column)} disabled={loading || applying} sx={{ minHeight: 44 }}>
                        Try again
                      </Button>
                    }
                  >
                    {loaded.columnsError}
                  </Alert>
                )}
                <Box>
                  <Typography variant="caption" component="p" color="text.secondary">
                    Current column
                  </Typography>
                  <CodeText>{loaded.current}</CodeText>
                  {loaded.connection && (
                    <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
                      The columns are read from the connection {loaded.connection}.
                    </Typography>
                  )}
                  {loaded.ofQuery && loaded.columns && (
                    <Typography variant="body2" color="text.secondary">
                      This table reads a query: the columns to choose from are those the query returns.
                    </Typography>
                  )}
                  {currentMissing && (
                    <Typography variant="body2" color="text.secondary">
                      {loaded.ofQuery ? 'The query no longer returns this column.' : 'The table no longer has this column.'}
                    </Typography>
                  )}
                </Box>
                {options.length > 0 ? (
                  <TextField
                    select
                    fullWidth
                    label="New column"
                    value={column}
                    onChange={(e) => setColumn(e.target.value)}
                    disabled={loading || applying}
                    helperText={
                      suggestionMissing
                        ? loaded.ofQuery
                          ? `The query does not return the suggested column ${suggestedColumn}.`
                          : `The suggested column ${suggestedColumn} is not in the table any more.`
                        : suggestedColumn && same(column, suggestedColumn)
                          ? 'Suggested: likely the renamed column'
                          : undefined
                    }
                    SelectProps={{ renderValue: (v) => <CodeText>{String(v)}</CodeText>, MenuProps: { PaperProps: { sx: { maxHeight: 360 } } } }}
                  >
                    {options.map((c) => {
                      const user = loaded.usedBy.get(c.name.toLowerCase());
                      return (
                        <MenuItem key={c.name} value={c.name} disabled={user !== undefined} sx={{ minHeight: 44, display: 'flex', flexWrap: 'wrap', columnGap: 1, whiteSpace: 'normal' }}>
                          <CodeText>{c.name}</CodeText>
                          <Typography component="span" variant="body2" color="text.secondary">
                            {user !== undefined ? `used by ${user}` : c.dataType}
                          </Typography>
                        </MenuItem>
                      );
                    })}
                  </TextField>
                ) : (
                  loaded.columns && <Alert severity="info">{loaded.ofQuery ? 'The query returns no other column.' : 'The table has no other column.'}</Alert>
                )}
                {previewing && (
                  <Box role="status" aria-label="Checking what follows">
                    <Skeleton variant="rounded" height={120} />
                  </Box>
                )}
                {preview && (
                  <>
                    <Change result={preview} />
                    {preview.typeChange === 'unknown' && (
                      <Alert severity="warning">Knecta cannot tell whether the two types mean the same. Check that the new column holds the same kind of data.</Alert>
                    )}
                    <StillToEdit modelId={modelId} result={preview} applied={false} onOpen={onClose} />
                    <KeepsOldColumn />
                    <Follows result={preview} applied={false} />
                  </>
                )}
              </>
            )}
            {failure && (
              <Alert
                severity={failure.stale ? 'warning' : 'error'}
                role="alert"
                sx={{ overflowWrap: 'anywhere' }}
                action={
                  <Button color="inherit" size="small" onClick={() => void load(column)} sx={{ minHeight: 44, whiteSpace: 'nowrap' }}>
                    {failure.stale ? 'Reload' : 'Try again'}
                  </Button>
                }
              >
                {failure.message}
                {failure.problems.length > 0 && (
                  <Box component="ul" sx={{ m: 0, mt: 0.5, pl: 2 }}>
                    {failure.problems.map((p) => (
                      <li key={p}>{p}</li>
                    ))}
                  </Box>
                )}
              </Alert>
            )}
          </>
        )}
      </DialogContent>
      <DialogActions
        sx={{ px: 3, pb: isPhone ? 'calc(16px + env(safe-area-inset-bottom))' : 2, flexDirection: { xs: 'column-reverse', sm: 'row' }, gap: 1, '& > :not(style) ~ :not(style)': { ml: 0 } }}
      >
        {applied ? (
          <>
            {/* The button that had the focus is gone: the next step takes it */}
            <Button key="done" onClick={onClose} autoFocus={!onRunCheckup} variant={onRunCheckup ? 'text' : 'contained'} sx={actionSx}>
              Close
            </Button>
            {onRunCheckup && (
              <Button
                key="checkup"
                variant="contained"
                autoFocus
                onClick={() => {
                  onClose();
                  onRunCheckup();
                }}
                sx={actionSx}
              >
                Run a check-up
              </Button>
            )}
          </>
        ) : (
          <>
            <Button key="cancel" onClick={close} disabled={applying} sx={actionSx}>
              Cancel
            </Button>
            <Button
              key="apply"
              variant="contained"
              onClick={() => void apply()}
              disabled={!preview || applying || loading}
              startIcon={applying ? <CircularProgress size={16} color="inherit" aria-hidden /> : undefined}
              sx={actionSx}
            >
              Apply
            </Button>
          </>
        )}
      </DialogActions>
    </Dialog>
  );
}
