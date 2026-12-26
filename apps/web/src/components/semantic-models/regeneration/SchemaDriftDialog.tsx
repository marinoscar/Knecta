/**
 * Schema changes (SMQ.16): `GET /semantic-models/:id/drift` compares the
 * model with the live catalog (read-only, no model call) and lists new
 * tables, removed tables, new and removed columns and changed types.
 *
 * - New tables can be added (a regeneration with scope `new_tables`).
 * - Datasets with column changes can be regenerated (scope `datasets`).
 * - A catalog read that failed is shown as such: an inconclusive check never
 *   reads "No changes". `partial` says which part was not read.
 * - A model with several sources (#647) shows one group per source, each with
 *   its own result; the two actions stand above the groups, because one run
 *   can take tables and datasets of all of them.
 * - A dataset whose source is a query (#673) is compared with the result of
 *   its query. It has no table: it is named by its dataset with the "Query"
 *   chip. One that could not be compared is listed under "Not checked" with
 *   why, and "Edit query" where changing the query settles it.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import {
  Alert,
  AlertTitle,
  Box,
  Button,
  Checkbox,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  FormGroup,
  Typography,
} from '@mui/material';
import { Refresh as RefreshIcon } from '@mui/icons-material';
import type { SemanticModelSource } from '../../../types';
import { driftChangeCount, driftErrorMessage, getSchemaDrift, type EntryScope, type SchemaDrift, type SourceDrift } from '../../../services/semanticModelRegeneration';
import { ErrorBanner, ListSkeleton, useBreakpoint, DateTime } from '../../../ui';
import { keyLabel, severalSources, sourceLabel, tableId, tableRequest } from '../modelSources';
import { queryNotCheckedSentence, queryReasonNeedsEdit, reasonSentence } from '../review/reasonSentences';
import { QueryChip } from '../authoring/dataset/query/QueryParts';
import type { RegenerationTarget } from './RegenerateDialog';

export interface SchemaDriftDialogProps {
  open: boolean;
  modelId: string;
  /** The sources of the model: with several, the changes are grouped by connection. */
  sources?: readonly SemanticModelSource[];
  /** `semantic_models:generate`: the add and regenerate buttons. */
  canGenerate: boolean;
  onClose: () => void;
  /** Start a regeneration (the dialog closes first). */
  onRegenerate: (target: RegenerationTarget) => void;
  /** #623: make the dataset of one new table from the catalog, without AI (the dialog closes first). Left out without `semantic_models:write`. */
  onAddDataset?: (table: string, scope?: EntryScope) => void;
  /** #673: open the editor of a query dataset, to change its query (the dialog closes first). Left out without `semantic_models:write`. */
  onEditDataset?: (dataset: string) => void;
}

const n = (x: number) => x.toLocaleString('en-US');

function Section({ title, count, children, action, inGroup }: { title: string; count: number; children: React.ReactNode; action?: React.ReactNode; inGroup?: boolean }) {
  return (
    <Box component="section" aria-label={title} sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1, justifyContent: 'space-between' }}>
        <Typography variant="subtitle2" component={inGroup ? 'h4' : 'h3'}>
          {title} ({n(count)})
        </Typography>
        {action}
      </Box>
      {children}
    </Box>
  );
}

const Mono = ({ children }: { children: React.ReactNode }) => (
  <Box component="span" sx={{ fontFamily: 'monospace', overflowWrap: 'anywhere' }}>
    {children}
  </Box>
);

/** An entry of a dataset whose source is a query: it has no table. */
const isQueryEntry = (entry: { sourceKind?: 'query' }): boolean => entry.sourceKind === 'query';

/** What the check could not read: schemas, tables and query datasets. */
const notCheckedCount = (d: Pick<SchemaDrift, 'schemas' | 'inconclusiveTables'>): number =>
  d.inconclusiveTables.length + d.schemas.filter((s) => s.status === 'inconclusive').length;

/** What was not read, for a drift with no query dataset among it. A column entry (#1135) is not a listing. */
function unreadSentence(d: Pick<SchemaDrift, 'schemas' | 'inconclusiveTables'>): string {
  const unread = notCheckedCount(d);
  const columns = d.inconclusiveTables.filter((t) => t.column).length;
  const noun = columns === 0 ? 'listing' : columns === unread ? 'column' : 'part';
  return `${n(unread)} ${noun}${unread === 1 ? '' : 's'} could not be ${columns === 0 ? 'read' : 'checked'}.`;
}

/** The headline of a drift result: never "no changes" when a read failed. */
export function driftHeadline(d: SchemaDrift, several = false): { severity: 'success' | 'info' | 'warning'; title: string; body: string } {
  const changes = driftChangeCount(d);
  if (d.status === 'inconclusive') {
    return {
      severity: 'warning',
      title: several ? 'Could not check any of the connections' : 'Could not check the database',
      body: several
        ? 'Knecta could not read their catalogs, so it does not know whether the tables changed. Check the connections, then check again.'
        : 'Knecta could not read the catalog, so it does not know whether the tables changed. Check the connection, then check again.',
    };
  }
  const scope = several ? 'the model' : 'the database';
  const unread = notCheckedCount(d);
  const queries = d.inconclusiveTables.filter(isQueryEntry).length;
  // Whatever the status says, something that was not compared never reads as "no changes"
  if (d.status === 'partial' || unread > 0) {
    const what =
      queries === 0
        ? unreadSentence(d)
        : queries === unread
          ? `${n(queries)} ${queries === 1 ? 'dataset from a query was' : 'datasets from a query were'} not checked.`
          : `${n(unread)} parts could not be checked, ${n(queries)} of them ${queries === 1 ? 'a dataset' : 'datasets'} from a query.`;
    return {
      severity: 'warning',
      title: changes > 0 ? `${n(changes)} ${changes === 1 ? 'change' : 'changes'} found; part of ${scope} was not checked` : `Part of ${scope} was not checked`,
      body: `${several ? 'Each connection below says what was read.' : what} ${changes > 0 ? 'The changes below cover only what was read.' : 'No change was found in what was read, but the rest is unknown.'}`,
    };
  }
  if (changes === 0) return { severity: 'success', title: 'No changes found', body: `Every table and column of the model matches ${several ? 'its connection' : 'the database'}.` };
  return { severity: 'info', title: `${n(changes)} ${changes === 1 ? 'change' : 'changes'} found`, body: 'The model was built from an earlier shape of these tables.' };
}

/** Where an entry is, or nothing when the API did not need to say. */
const scopeOf = ({ sourceKey, database }: EntryScope): EntryScope | undefined =>
  sourceKey || database ? { ...(sourceKey ? { sourceKey } : {}), ...(database ? { database } : {}) } : undefined;

/** With its database, where the source has several. */
const inDatabase = (entry: EntryScope, name: string) => (entry.database ? `${entry.database}.${name}` : name);

/** Datasets whose columns changed: regenerate them to take the change in. */
const changedDatasetsOf = (d: SchemaDrift): string[] => [...new Set([...d.newColumns, ...d.removedColumns, ...d.changedTypes].map((c) => c.dataset))].sort();

interface DriftListsProps {
  drift: SchemaDrift;
  picked: string[];
  onPick: (update: (picked: string[]) => string[]) => void;
  canGenerate: boolean;
  onAddDataset?: (table: string, scope?: EntryScope) => void;
  /** The buttons of a list, for a model with one source. */
  addAction?: React.ReactNode;
  regenerateAction?: React.ReactNode;
  /** Inside the group of one connection, named `where`. */
  inGroup?: boolean;
  where?: string;
  onEditDataset?: (dataset: string) => void;
}

/** #676: the names of the connections a query over several reads ("Warehouse + Operations"); null outside such a group. */
const AcrossLabel = createContext<((keys: string[]) => string) | null>(null);

/** An entry of a dataset whose query reads several connections (#676). */
const isAcross = (entry: EntryScope): boolean => (entry.sourceKeys?.length ?? 0) > 1;

/** The dataset of an entry, with the chip that says its source is a query, and its connections when the query reads several. */
function DatasetName({ entry, children }: { entry: { dataset: string; sourceKind?: 'query'; sourceKeys?: string[] }; children?: React.ReactNode }) {
  const across = useContext(AcrossLabel);
  if (!isQueryEntry(entry)) return <Mono>{children ?? entry.dataset}</Mono>;
  return (
    <Box component="span" sx={{ display: 'inline-flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 0.75, rowGap: 0.25, minWidth: 0, verticalAlign: 'middle' }}>
      <Mono>{children ?? entry.dataset}</Mono>
      <QueryChip />
      {across && isAcross(entry) && (
        <Typography component="span" variant="caption" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
          {across(entry.sourceKeys ?? [])}
        </Typography>
      )}
    </Box>
  );
}

/**
 * #676: " on Operations" after a table of a query over several connections:
 * the API says the connection of the table (`sourceKey`) next to those of the
 * query (`sourceKeys`). Nothing for any other entry.
 */
function OnConnection({ entry }: { entry: EntryScope }) {
  const across = useContext(AcrossLabel);
  if (!across || !isAcross(entry) || !entry.sourceKey) return null;
  return <> on {across([entry.sourceKey])}</>;
}

/** What was not checked, the new and removed tables and the changed columns. */
function DriftLists({ drift, picked, onPick, canGenerate, onAddDataset, addAction, regenerateAction, inGroup, where, onEditDataset }: DriftListsProps) {
  return (
    <>
      {(drift.schemas.some((s) => s.status === 'inconclusive') || drift.inconclusiveTables.length > 0) && (
        <Section inGroup={inGroup} title="Not checked" count={notCheckedCount(drift)}>
          <Box component="ul" sx={{ m: 0, pl: 2.5, display: 'flex', flexDirection: 'column', gap: 0.5 }}>
            {drift.schemas
              .filter((s) => s.status === 'inconclusive')
              .map((s) => (
                <Typography component="li" variant="body2" key={`schema:${s.database ?? ''}:${s.schema}`}>
                  Schema <Mono>{inDatabase(s, s.schema)}</Mono>: {reasonSentence(s.reasonCode ?? 'discovery_failed')}
                </Typography>
              ))}
            {drift.inconclusiveTables.map((t) =>
              isQueryEntry(t) ? (
                <Typography component="li" variant="body2" key={`query:${t.dataset}`}>
                  <Box component="span" sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1.5, rowGap: 0.5 }}>
                    <Box component="span" sx={{ flex: '1 1 260px', minWidth: 0 }}>
                      <DatasetName entry={t} /> {queryNotCheckedSentence(t.reasonCode)}
                      {t.table && isAcross(t) && (
                        <>
                          {' '}
                          {t.column ? (
                            <>
                              The column is <Mono>{t.column}</Mono> of table <Mono>{inDatabase(t, t.table)}</Mono>
                            </>
                          ) : (
                            <>
                              The table is <Mono>{inDatabase(t, t.table)}</Mono>
                            </>
                          )}
                          <OnConnection entry={t} />.
                        </>
                      )}
                    </Box>
                    {onEditDataset && queryReasonNeedsEdit(t.reasonCode) && (
                      <Button size="small" variant="outlined" onClick={() => onEditDataset(t.dataset)} aria-label={`Edit query of ${t.dataset}`} sx={{ minHeight: 44, flexShrink: 0 }}>
                        Edit query
                      </Button>
                    )}
                  </Box>
                </Typography>
              ) : (
                <Typography component="li" variant="body2" key={`table:${t.dataset}:${tableId(t)}:${t.column ?? ''}`}>
                  {t.column && (
                    <>
                      Column <Mono>{t.column}</Mono> of{' '}
                    </>
                  )}
                  <Mono>{inDatabase(t, t.table)}</Mono> ({t.dataset}):{' '}
                  {t.column && t.reasonCode === 'permission_denied' ? 'Knecta may not read this column, so it was not compared.' : reasonSentence(t.reasonCode)}
                </Typography>
              ),
            )}
          </Box>
        </Section>
      )}

      {drift.newTables.length > 0 && (
        <Section
          inGroup={inGroup}
          title="New tables"
          count={drift.counts.newTables}
          action={addAction}
        >
          {/* A wrapping column measures a row at its narrowest and leaves a gap under it */}
          <FormGroup sx={{ flexWrap: 'nowrap' }}>
            {drift.newTables.map((t) => (
              <Box key={tableId(t)} sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1 }}>
                <FormControlLabel
                  disabled={!canGenerate}
                  slotProps={{ typography: { variant: 'body2' } }}
                  sx={{ minHeight: 44, mr: 0, flex: '1 1 220px', minWidth: 0 }}
                  control={
                    <Checkbox
                      checked={picked.includes(tableId(t))}
                      onChange={(e) => onPick((p) => (e.target.checked ? [...p, tableId(t)] : p.filter((x) => x !== tableId(t))))}
                      sx={{ width: 44, height: 44 }}
                    />
                  }
                  label={
                    <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, alignItems: 'center', minWidth: 0 }}>
                      <Mono>{inDatabase(t, t.table)}</Mono>
                      {t.type && t.type !== 'TABLE' && <Chip size="small" variant="outlined" label={t.type.toLowerCase()} />}
                      {t.previouslyFailed && <Chip size="small" color="warning" variant="outlined" label="Failed in an earlier run" />}
                    </Box>
                  }
                />
                {onAddDataset && (
                  <Button
                    size="small"
                    onClick={() => onAddDataset(t.table, scopeOf(t))}
                    aria-label={`Add ${t.table}${where ? ` of ${where}` : ''} without AI`}
                    sx={{ minHeight: 44 }}
                  >
                    Add without AI
                  </Button>
                )}
              </Box>
            ))}
          </FormGroup>
        </Section>
      )}

      {drift.removedTables.length > 0 && (
        <Section inGroup={inGroup} title="Tables no longer in the database" count={drift.counts.removedTables}>
          <Typography variant="body2" color="text.secondary">
            Their datasets stay in the model until you reject them. Questions that use them will fail.
          </Typography>
          <Box component="ul" sx={{ m: 0, pl: 2.5 }}>
            {drift.removedTables.map((t) => (
              <Typography component="li" variant="body2" key={`${t.dataset}:${tableId(t)}`}>
                {isQueryEntry(t) ? (
                  <>
                    <DatasetName entry={t} /> reads <Mono>{inDatabase(t, t.table)}</Mono>
                    <OnConnection entry={t} />, which is gone. Its query fails until it is edited.
                  </>
                ) : (
                  <>
                    <Mono>{t.dataset}</Mono> (<Mono>{inDatabase(t, t.table)}</Mono>)
                  </>
                )}
              </Typography>
            ))}
          </Box>
        </Section>
      )}

      {changedDatasetsOf(drift).length > 0 && (
        <Section
          inGroup={inGroup}
          title="Column changes"
          count={drift.counts.newColumns + drift.counts.removedColumns + drift.counts.changedTypes}
          action={regenerateAction}
        >
          <Box component="ul" sx={{ m: 0, pl: 2.5, display: 'flex', flexDirection: 'column', gap: 0.5 }}>
            {drift.newColumns.map((c) => (
              <Typography component="li" variant="body2" key={`new:${c.dataset}.${c.column}`}>
                {isQueryEntry(c) ? 'New column of the query result' : 'New column'} <DatasetName entry={c}>{`${c.dataset}.${c.column}`}</DatasetName> ({c.dataType})
              </Typography>
            ))}
            {drift.removedColumns.map((c) => (
              <Typography component="li" variant="body2" key={`gone:${c.field}`}>
                {isQueryEntry(c) ? 'Column no longer in the query result' : 'Column removed'}: <DatasetName entry={c}>{c.field}</DatasetName>. The field is kept and flagged when the dataset is regenerated.
              </Typography>
            ))}
            {drift.changedTypes.map((c) => (
              <Typography component="li" variant="body2" key={`type:${c.field}`}>
                Type changed: <DatasetName entry={c}>{c.field}</DatasetName> from <Mono>{c.modelType}</Mono> to <Mono>{c.liveType}</Mono>
              </Typography>
            ))}
          </Box>
        </Section>
      )}
    </>
  );
}

/**
 * The part of a drift that one source is in; `null` for datasets whose source
 * is not known; `ACROSS` for datasets whose query reads several connections
 * (#676), which are on none of them alone.
 */
const ACROSS = Symbol('across');
function driftOf(d: SchemaDrift, key: string | null | typeof ACROSS): SchemaDrift {
  const own = <T extends EntryScope>(items: T[]) => items.filter((x) => (key === ACROSS ? isAcross(x) : !isAcross(x) && (x.sourceKey ?? null) === key));
  const part = {
    schemas: own(d.schemas),
    newTables: own(d.newTables),
    removedTables: own(d.removedTables),
    newColumns: own(d.newColumns),
    removedColumns: own(d.removedColumns),
    changedTypes: own(d.changedTypes),
    inconclusiveTables: own(d.inconclusiveTables),
  };
  const counts = {
    newTables: part.newTables.length,
    removedTables: part.removedTables.length,
    newColumns: part.newColumns.length,
    removedColumns: part.removedColumns.length,
    changedTypes: part.changedTypes.length,
  };
  return { ...d, ...part, counts };
}

/** What was read of one connection, in words. Only a full read can say that nothing changed. */
export function sourceDriftSentence(source: SourceDrift, changes: number, notChecked = 0): { severity: 'success' | 'info' | 'warning'; text: string } {
  // The reasons of a partial read are with what was not checked, in the list below
  const why = !source.reasonCode ? '' : source.reasonCode === 'permission_denied' ? ' Knecta may not read its tables.' : ` ${reasonSentence(source.reasonCode)}`;
  if (source.status === 'unavailable') return { severity: 'warning', text: `This connection could not be checked, so its changes are not known.${why}` };
  if (source.status === 'partial' || notChecked > 0) {
    return { severity: 'warning', text: `Only part of this connection was checked. ${changes > 0 ? 'There may be more changes than those below.' : 'No change was found in what was read, but the rest is not known.'}` };
  }
  if (changes === 0) return { severity: 'success', text: 'No changes found.' };
  return { severity: 'info', text: `${n(changes)} ${changes === 1 ? 'change' : 'changes'} found.` };
}

const GROUP_SX = { border: 1, borderColor: 'divider', borderRadius: 1, p: { xs: 1.5, sm: 2 }, display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 } as const;

export function SchemaDriftDialog({ open, modelId, sources, canGenerate, onClose, onRegenerate, onAddDataset, onEditDataset }: SchemaDriftDialogProps) {
  const { isPhone } = useBreakpoint();
  const [drift, setDrift] = useState<SchemaDrift | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<string[]>([]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const d = await getSchemaDrift(modelId);
      setDrift(d);
      setPicked(d.newTables.map(tableId));
    } catch (err) {
      setError(driftErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [modelId]);

  useEffect(() => {
    if (open) void load();
  }, [open, load]);

  const changedDatasets = useMemo(() => (drift ? changedDatasetsOf(drift) : []), [drift]);

  const go = (target: RegenerationTarget) => {
    onClose();
    onRegenerate(target);
  };

  // A drift without `sources` is one of a model with one source
  const several = severalSources(sources) && !!drift?.sources;
  const head = drift ? driftHeadline(drift, several) : null;
  const hasQuery = !!drift && [drift.inconclusiveTables, drift.removedTables, drift.newColumns, drift.removedColumns, drift.changedTypes].some((list) => list.some(isQueryEntry));
  const statuses = drift?.sources ?? [];
  const unplaced = drift ? driftOf(drift, null) : null;
  const across = drift ? driftOf(drift, ACROSS) : null;
  const acrossLabel = (keys: string[]) => keys.map((key) => keyLabel(key, sources ?? [])).join(' + ');
  const pickedTables = drift ? drift.newTables.filter((t) => picked.includes(tableId(t))) : [];
  const addAction = canGenerate && drift && (
    <Button
      variant="contained"
      size="small"
      disabled={pickedTables.length === 0}
      onClick={() => go({ scope: 'new_tables', tables: pickedTables.map((t) => tableRequest(t, sources)) })}
      sx={{ minHeight: 44 }}
    >
      {pickedTables.length === drift.newTables.length ? 'Add the new tables' : `Add ${n(pickedTables.length)} selected`}
    </Button>
  );
  const regenerateAction = canGenerate && (
    <Button variant="outlined" size="small" onClick={() => go({ scope: 'datasets', datasets: changedDatasets })} sx={{ minHeight: 44 }}>
      {changedDatasets.length === 1 ? `Regenerate ${changedDatasets[0]}` : `Regenerate ${n(changedDatasets.length)} datasets`}
    </Button>
  );
  const lists = {
    picked,
    onPick: setPicked,
    canGenerate,
    ...(onAddDataset
      ? {
          onAddDataset: (table: string, scope?: EntryScope) => {
            onClose();
            if (scope) onAddDataset(table, scope);
            else onAddDataset(table);
          },
        }
      : {}),
    ...(onEditDataset
      ? {
          onEditDataset: (dataset: string) => {
            onClose();
            onEditDataset(dataset);
          },
        }
      : {}),
  };

  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="md" fullScreen={isPhone} aria-labelledby="schema-drift-title">
      <DialogTitle id="schema-drift-title">Schema changes</DialogTitle>
      <DialogContent sx={{ display: 'flex', flexDirection: 'column', gap: 2.5 }}>
        <Typography variant="body2" color="text.secondary">
          {several ? 'Compares the model with the tables on each of its connections now.' : 'Compares the model with the tables in the database now.'} It reads the catalog only: no data and no language model.{hasQuery ? ' A dataset from a query is compared with the columns its query returns, read without a row.' : ''}
        </Typography>
        {error ? (
          <ErrorBanner error={error} onRetry={() => void load()} />
        ) : loading && !drift ? (
          <ListSkeleton rows={4} />
        ) : drift && head ? (
          <>
            <Alert severity={head.severity} role="status">
              <AlertTitle>{head.title}</AlertTitle>
              {head.body}
            </Alert>

            {several ? (
              <>
                {canGenerate && (drift.newTables.length > 0 || changedDatasets.length > 0) && (
                  <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
                    {drift.newTables.length > 0 && addAction}
                    {changedDatasets.length > 0 && regenerateAction}
                  </Box>
                )}
                {statuses.map((status) => {
                  const own = driftOf(drift, status.key);
                  const said = sourceDriftSentence(status, driftChangeCount(own), notCheckedCount(own));
                  const source = sources.find((x) => x.key === status.key);
                  const label = keyLabel(status.key, sources);
                  return (
                    <Box key={status.key} component="section" aria-label={label} sx={GROUP_SX}>
                      <Box>
                        <Typography variant="subtitle1" component="h3" sx={{ fontWeight: 600, overflowWrap: 'anywhere' }}>
                          {label}
                        </Typography>
                        {source && sourceLabel(source, sources) === source.connectionName && (
                          <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
                            {source.databaseName ? `Database ${source.databaseName}` : 'All databases'}
                          </Typography>
                        )}
                      </Box>
                      <Alert severity={said.severity}>{said.text}</Alert>
                      <DriftLists drift={own} {...lists} inGroup where={label} />
                    </Box>
                  );
                })}
                {across && driftChangeCount(across) + notCheckedCount(across) > 0 && (
                  <Box component="section" aria-label="Queries over several connections" sx={GROUP_SX}>
                    <Box>
                      <Typography variant="subtitle1" component="h3" sx={{ fontWeight: 600 }}>
                        Queries over several connections
                      </Typography>
                      <Typography variant="body2" color="text.secondary">
                        Datasets whose query reads tables of two or more connections. Each is compared with the result of its query.
                      </Typography>
                    </Box>
                    <AcrossLabel.Provider value={acrossLabel}>
                      <DriftLists drift={across} {...lists} inGroup />
                    </AcrossLabel.Provider>
                  </Box>
                )}
                {unplaced && unplaced.inconclusiveTables.length + unplaced.schemas.length > 0 && (
                  <Box component="section" aria-label="Connection not known" sx={GROUP_SX}>
                    <Typography variant="subtitle1" component="h3" sx={{ fontWeight: 600 }}>
                      Connection not known
                    </Typography>
                    <DriftLists drift={unplaced} {...lists} inGroup />
                  </Box>
                )}
              </>
            ) : (
              <DriftLists drift={drift} {...lists} addAction={addAction} regenerateAction={regenerateAction} />
            )}

            {drift.uncheckedFields > 0 && (
              <Typography variant="body2" color="text.secondary">
                {n(drift.uncheckedFields)} {drift.uncheckedFields === 1 ? 'field has' : 'fields have'} a computed expression, so there is no column to compare.
              </Typography>
            )}
            <Typography variant="caption" color="text.secondary">
              Checked <DateTime value={drift.checkedAt} /> against model version {drift.modelVersion}.
            </Typography>
          </>
        ) : null}
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2, gap: 1, flexWrap: 'wrap' }}>
        <Button startIcon={<RefreshIcon aria-hidden />} onClick={() => void load()} disabled={loading} sx={{ minHeight: 44 }}>
          {loading ? 'Checking…' : 'Check again'}
        </Button>
        <Button variant="outlined" onClick={onClose} sx={{ minHeight: 44 }}>
          Close
        </Button>
      </DialogActions>
    </Dialog>
  );
}
