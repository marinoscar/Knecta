/**
 * The Datasets tab of a semantic model (SMQ.12, mock 2). Three columns from
 * `lg` up: the dataset list, the dataset detail with its fields, and the
 * field panel. Below `lg` the panel is a drawer (full screen on a phone); on
 * a phone the list and the detail are one screen at a time.
 *
 * - Dataset list: server-side search over dataset and field names, display
 *   names, synonyms and descriptions (`GET /elements?kind=dataset&q=`), a
 *   chip per dataset ("N to review", "Reviewed", "Failed" for a table the
 *   last run could not build), one page of 50 at a time.
 * - Fields table: `GET /elements?kind=field&dataset=`, one page of 50.
 * - The selected dataset and field are in the address (`?dataset=&field=`).
 *
 * Unsaved changes in the field panel ask before another field or dataset
 * opens, the panel closes or the window unloads.
 *
 * SMQ.16: "Regenerate this dataset", "Retry this table" and "Retry failed
 * tables" start a regeneration through `onRegenerate` (the page's flow);
 * rows with a regenerated version waiting carry "New version available".
 *
 * SMS.4 (#463): with `semantic_models:write`, a banner "N fields in M datasets
 * have no synonyms" opens the bulk suggestion dialog. N is counted from the
 * model document (`synonymCoverage`), so it is current after every write. The
 * suggestions are made in a background job (`useSynonymJob`); while one runs or
 * waits for review, the banner says so.
 *
 * OD.16 (#584): with `semantic_models:write`, the row of a field that reads a
 * plain column has "Change source column", which opens `RemapFieldDialog`.
 * The open field panel has it too; beside the panel the table is too narrow
 * for the extra column, so the rows drop it.
 *
 * SMS.7 (#494): "Reopen" on an accepted or rejected dataset (here) or field
 * (in the panel) puts it back to "needs review" with `If-Match`.
 */
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Alert,
  Box,
  Button,
  Card,
  CardActionArea,
  CardActions,
  CardContent,
  Chip,
  Drawer,
  IconButton,
  InputAdornment,
  List,
  ListItemButton,
  ListItemText,
  MenuItem,
  Pagination,
  Paper,
  Snackbar,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material';
import { useTheme } from '@mui/material/styles';
import useMediaQuery from '@mui/material/useMediaQuery';
import { visuallyHidden } from '@mui/utils';
import {
  Add as AddIcon,
  ArrowBack as BackIcon,
  DoneAll as AcceptAllIcon,
  CheckCircleOutline as ReviewedIcon,
  ErrorOutline as FailedIcon,
  HourglassEmpty as WaitingIcon,
  Replay as RetryIcon,
  Search as SearchIcon,
  SwapHoriz as RemapIcon,
  TableChartOutlined as DatasetIcon,
} from '@mui/icons-material';
import {
  STALE_VERSION_MESSAGE,
  isStaleVersion,
  listElements,
  reviewElement,
  writeErrorMessage,
  type ElementPage,
  type ElementQuery,
  type ModelElement,
} from '../../../services/semanticModelElements';
import type { SemanticModelLastRun, SemanticModelSource } from '../../../types';
import { EmptyState, ErrorBanner, ListSkeleton, ResponsiveList, useBreakpoint, useConfirm, type Column } from '../../../ui';
import { CodeText, ReviewStatusChip, decisionMessage } from './ReviewParts';
import { DatasetDetail, type FailedTable } from './DatasetDetail';
import { DatasetEditor, FieldEditor, modelSourceOfDataset, type ModelSource } from '../authoring/dataset';
import { fieldNames } from '../authoring/dataset/datasetDraft';
import type { SaveOutcome } from '../authoring';
import type { StoredElement } from '../authoring/storedElement';
import type { Fragment } from '../../../services/semanticModelAuthoring';
import { AcceptAllDialog } from './AcceptAllDialog';
import { BulkSynonymsDialog } from './BulkSynonymsDialog';
import { ContextButton } from '../context/ContextButton';
import { GenerationContextDialog } from '../context/GenerationContextDialog';
import { useModelContextInfo } from '../context/modelContextInfo';
import { synonymCoverage } from './synonymCoverage';
import { SynonymBanner } from './SynonymBanner';
import { useSynonymJob } from './useSynonymJob';
import { MAX_BULK_SYNONYM_FIELDS } from '../../../services/semanticModelBulkSynonyms';
import { listElementsWhere } from './filterElements';
import { NamesOnlyFilter, SortSelect, SourceLine } from './ReviewOrderControls';
import { useContextPartNames } from './useContextPartNames';
import { useReviewOrder } from './useReviewOrder';
import { FieldPanel } from './FieldPanel';
import { datasetDomain, datasetsOf, fieldSourceColumn, findDataset, findField, isKeyField } from './datasetDocument';
import { RemapFieldDialog } from '../RemapFieldDialog';
import { datasetOfTable, datasetSourceLabel, failedTableRequest, scopeLabel, severalSources, sourceKeysOfDataset, sourceLabel, tableId } from '../modelSources';
import { WarehouseAction, useWarehouseAccess } from '../../access/WarehouseAccess';
import { READ_ONLY_MODEL } from '../../access/useItemAccess';
import { failedNoun, queryDatasetOf } from '../queryEntries';
import { ProposalChip, ProposalNotice } from '../regeneration/ProposalCompare';
import type { RegenerationTarget } from '../regeneration/RegenerateDialog';

/** Search waits this long after the last keystroke. */
const SEARCH_DELAY_MS = 300;
/** Width of the dataset list column and of the field panel. */
const LIST_WIDTH = 230;
const PANEL_WIDTH = 360;

export interface DatasetsReviewTabProps {
  modelId: string;
  document: Record<string, unknown> | null;
  modelVersion: number;
  /** The newest generation run: its failed tables get a "Failed" chip. */
  lastRun?: SemanticModelLastRun | null;
  /** SMQ.16: tables no run could generate yet; replaces the last run's list when given. */
  failedTables?: FailedTable[];
  canWrite: boolean;
  /** SMQ.16: `semantic_models:generate`. */
  canGenerate?: boolean;
  /** SMQ.16: start a regeneration (confirm dialog, then the run view). */
  onRegenerate?: (target: RegenerationTarget) => void;
  /** After a write: reload the model and the summary. */
  onChanged: () => void;
  /** Load the latest model (after a stale-version answer). */
  onReload: () => void;
  /** #466: datasets and fields still waiting for review (the summary), for "Accept all (N)"; null while unknown. */
  waitingCount?: number | null;
  /** #623: where the model's tables are; null when its connection is gone. */
  source?: ModelSource | null;
  /** #647: every source of the model; with several, a dataset says which connection it is on. */
  sources?: readonly SemanticModelSource[];
  /** #623: opens "Add dataset"; the page owns that dialog. */
  onAddDataset?: () => void;
  /** #1509: what the list says of a table's use by concepts, or null when it cannot be told. */
  tableUse?: (table: string) => string | null;
}

/** Values of the connection filter that are not the key of a source. */
const ANY_SOURCE = '';
const UNKNOWN_SOURCE = '?';

/** The dataset name of a failed `schema.table`. */
const tableName = (table: string) => table.split('.').pop() ?? table;

const range = (page: ElementPage) =>
  `${((page.page - 1) * page.pageSize + 1).toLocaleString('en-US')}–${Math.min(page.page * page.pageSize, page.total).toLocaleString('en-US')} of ${page.total.toLocaleString('en-US')}`;

/** "2 to review", "Reviewed" or "Failed" for a dataset of the list. */
export function DatasetChip({ element, failed }: { element: ModelElement | null; failed: boolean }) {
  if (failed) return <Chip size="small" color="error" icon={<FailedIcon aria-hidden />} label="Failed" />;
  if (!element) return null;
  if (element.regeneratedProposal) return <ProposalChip />;
  if (!element.inModel) return <ReviewStatusChip reviewStatus={element.reviewStatus} checkStatus={element.checkStatus} />;
  const waiting = element.reviewCounts?.needs_review ?? (element.reviewStatus === 'needs_review' ? 1 : 0);
  if (waiting > 0) return <Chip size="small" color="warning" icon={<WaitingIcon aria-hidden />} label={`${waiting.toLocaleString('en-US')} to review`} />;
  return <Chip size="small" color="success" icon={<ReviewedIcon aria-hidden />} label="Reviewed" />;
}

function Pager({ page, label, onChange, large }: { page: ElementPage; label: string; onChange: (p: number) => void; large: boolean }) {
  return (
    <Box sx={{ display: 'flex', justifyContent: 'center', alignItems: 'center', flexWrap: 'wrap', gap: 1, py: 1.5 }}>
      <Typography variant="body2" color="text.secondary">
        {range(page)}
      </Typography>
      {page.totalPages > 1 && <Pagination count={page.totalPages} page={page.page} onChange={(_e, p) => onChange(p)} size={large ? 'large' : 'medium'} aria-label={label} />}
    </Box>
  );
}

/** The connection of a dataset under its name in the list. */
function ListSource({ label }: { label: string }) {
  return (
    <Typography component="span" variant="caption" color="text.secondary" noWrap title={`Connection: ${label}`} sx={{ display: 'block' }}>
      {label}
    </Typography>
  );
}

export function DatasetsReviewTab({
  modelId,
  document,
  modelVersion,
  lastRun,
  failedTables: outstanding,
  canWrite,
  canGenerate = false,
  onRegenerate,
  onChanged,
  onReload,
  waitingCount = null,
  source = null,
  sources,
  onAddDataset,
  tableUse,
}: DatasetsReviewTabProps) {
  const theme = useTheme();
  const { isPhone, isDesktop } = useBreakpoint();
  const isWide = useMediaQuery(theme.breakpoints.up('lg'));
  const confirm = useConfirm();
  const panelHeadingId = useId();
  const [params, setParams] = useSearchParams();
  const datasetParam = params.get('dataset');
  const fieldParam = params.get('field');

  const [search, setSearch] = useState('');
  const [q, setQ] = useState('');
  const [dsPage, setDsPage] = useState(1);
  /** #646: the key of a source, or one of the two values above. */
  const [sourceFilter, setSourceFilter] = useState(ANY_SOURCE);
  const [datasets, setDatasets] = useState<ElementPage | null>(null);
  const [dsLoading, setDsLoading] = useState(true);
  const [dsError, setDsError] = useState<string | null>(null);
  const [selectedRow, setSelectedRow] = useState<ModelElement | null>(null);
  const [fieldPage, setFieldPage] = useState(1);
  const [fields, setFields] = useState<ElementPage | null>(null);
  const [fieldsLoading, setFieldsLoading] = useState(false);
  const [fieldsError, setFieldsError] = useState<string | null>(null);
  const [selectedField, setSelectedField] = useState<ModelElement | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  /** #623: the stored dataset open in the editor. Kept apart from the selection, which reloads after every write. */
  const [editingDataset, setEditingDataset] = useState<(StoredElement & { onQuery?: boolean }) | null>(null);
  const [addingField, setAddingField] = useState(false);
  const [toast, setToast] = useState<{ text: string; severity: 'success' | 'warning' } | null>(null);
  /** SMS.7: a dataset reopen in flight, and the error of the last action on the open dataset. */
  const [reopening, setReopening] = useState(false);
  const [datasetError, setDatasetError] = useState<{ message: string; stale: boolean } | null>(null);
  /** #466: the "Accept all" confirmation, for every dataset (`all`) or the open one. */
  const [acceptAll, setAcceptAll] = useState<'all' | 'dataset' | null>(null);
  /** SMS.4: the bulk synonym dialog, and the banner hidden for this visit. */
  const [bulkSynonyms, setBulkSynonyms] = useState(false);
  const [synonymBannerHidden, setSynonymBannerHidden] = useState(false);
  /** SMS.4: the context of the bulk request only (null: the model's saved context), as in SuggestionPanel. */
  const [synonymContext, setSynonymContext] = useState<string | null>(null);
  const [synonymContextOpen, setSynonymContextOpen] = useState(false);
  const [synonymAskAgain, setSynonymAskAgain] = useState(0);
  /** OD.16: the field whose source column is being changed. */
  const [remapping, setRemapping] = useState<{ field: ModelElement; column: string } | null>(null);
  const contextInfo = useModelContextInfo();
  /** #1350: one order for both lists; the filter is one of each, so that hiding a dataset never hides its fields unsaid. */
  const order = useReviewOrder(useCallback(() => { setDsPage(1); setFieldPage(1); }, []));
  const fieldOrder = useReviewOrder(useCallback(() => setFieldPage(1), []), 'fieldSource');
  const partNames = useContextPartNames(modelId, useMemo(() => [...(datasets?.items ?? []), ...(fields?.items ?? [])].flatMap((i) => i.provenance ?? []), [datasets, fields]));
  const warehouse = useWarehouseAccess();
  const dirty = useRef(false);
  const dsRequest = useRef(0);
  const fieldRequest = useRef(0);

  const coverage = useMemo(() => synonymCoverage(document), [document]);
  /** #827: this person's bulk synonym job, followed here so that it outlives the dialog. */
  const synonymJobs = useSynonymJob(modelId, canWrite);

  const failedTables: FailedTable[] = useMemo(() => outstanding ?? lastRun?.failedTables ?? [], [outstanding, lastRun]);
  const several = severalSources(sources);
  // Names of several connections need the width of the list: the chip goes under them
  const chipBelow = several && isDesktop;
  const rowWrap = chipBelow ? { flexWrap: 'wrap' as const, rowGap: 0, pb: 1 } : {};
  const textWrap = chipBelow ? { flex: '1 1 100%' } : {};
  /** Failed tables by the dataset they are of. Two connections can have a table of the same name. */
  const failedByName = useMemo(
    () => new Map(failedTables.map((t) => [queryDatasetOf(t) ?? (several ? (datasetOfTable(document, t, sources) ?? tableId(t)) : tableName(t.table)), t])),
    [failedTables, several, sources, document],
  );
  /** What opens a failed table that has no dataset. */
  const failedKey = useCallback((t: FailedTable) => queryDatasetOf(t) ?? (several ? tableId(t) : tableName(t.table)), [several]);

  const setDirty = useCallback((d: boolean) => {
    dirty.current = d;
  }, []);

  /** True when nothing is unsaved, or the person agrees to discard it. */
  const guard = useCallback(async () => {
    if (!dirty.current) return true;
    const ok = await confirm({
      title: 'Discard your changes?',
      body: 'The open field has unsaved changes. They are lost if you leave it.',
      confirmLabel: 'Discard',
      destructive: true,
    });
    if (ok) dirty.current = false;
    return ok;
  }, [confirm]);

  // Leaving the page with unsaved changes asks too
  useEffect(() => {
    const onUnload = (e: BeforeUnloadEvent) => {
      if (!dirty.current) return;
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onUnload);
    return () => window.removeEventListener('beforeunload', onUnload);
  }, []);

  const select = useCallback(
    (next: { dataset?: string | null; field?: string | null; edit?: string | null }) => {
      setParams(
        (cur) => {
          const p = new URLSearchParams(cur);
          for (const [k, v] of Object.entries(next)) {
            if (v) p.set(k, v);
            else p.delete(k);
          }
          return p;
        },
        { replace: true },
      );
    },
    [setParams],
  );

  /** A dataset in the document, else the table its review row names (a rejected one). */
  const described = useCallback((d: ModelElement) => findDataset(document, d.key) ?? { source: d.summary.source }, [document]);
  const rowSource = (d: ModelElement) => datasetSourceLabel(described(d), sources);
  // The list follows the model version, not each new document object
  const onSource = useRef<(d: ModelElement) => boolean>(() => true);
  // #676: a dataset whose query reads several connections is listed under each of them
  onSource.current = (d) => {
    const keys = sourceKeysOfDataset(described(d), sources);
    return keys.length > 0 ? keys.includes(sourceFilter) : sourceFilter === UNKNOWN_SOURCE;
  };
  /** Datasets nobody can place have a choice of their own, so no filter hides them silently. */
  const someUnknown = useMemo(
    () => several && [...datasetsOf(document), ...(datasets?.items ?? []).map(described)].some((d) => sourceKeysOfDataset(d, sources).length === 0),
    [several, document, datasets, described, sources],
  );

  // Search after a pause; a new search starts at page 1
  useEffect(() => {
    if (search.trim() === q) return; // nothing new to search: the page stays
    const t = setTimeout(() => {
      setQ(search.trim());
      setDsPage(1);
    }, SEARCH_DELAY_MS);
    return () => clearTimeout(t);
  }, [search, q]);

  // One page of datasets
  useEffect(() => {
    const id = ++dsRequest.current;
    setDsLoading(true);
    setDsError(null);
    const query: ElementQuery = { kind: 'dataset', ...(q ? { q } : {}), ...order.query };
    (sourceFilter === ANY_SOURCE ? listElements(modelId, { ...query, page: dsPage }) : listElementsWhere(modelId, query, (d) => onSource.current(d), dsPage))
      .then((page) => {
        if (id === dsRequest.current) setDatasets(page);
      })
      .catch((err) => {
        if (id === dsRequest.current) setDsError(err instanceof Error ? err.message : 'The tables could not be loaded');
      })
      .finally(() => {
        if (id === dsRequest.current) setDsLoading(false);
      });
  }, [modelId, q, sourceFilter, order.query, dsPage, reloadKey, modelVersion]);

  // Failed tables the model has no dataset for, listed under the datasets (first page, no search)
  const failedOnly = useMemo(
    // A failed query dataset is still a dataset of the model (#673): it is in the list above, never here
    () => (q || order.namesOnly || dsPage !== 1 ? [] : failedTables.filter((t) => queryDatasetOf(t) === null || !findDataset(document, queryDatasetOf(t)!)).filter((t) =>
            several ? !datasetOfTable(document, t, sources) && (sourceFilter === ANY_SOURCE || (t.sourceKey ?? UNKNOWN_SOURCE) === sourceFilter) : !findDataset(document, tableName(t.table)),
          )),
    [q, order.namesOnly, dsPage, failedTables, document, several, sources, sourceFilter],
  );

  // The open dataset: the address, else the first of the list (not on a phone, where the list is a screen of its own)
  const datasetKey = datasetParam ?? (isPhone ? null : datasets?.items[0]?.key ?? (failedOnly[0] && (several ? tableId(failedOnly[0]) : failedOnly[0].table)) ?? null);
  const failedSelected = datasetKey ? failedByName.get(datasetKey) ?? failedTables.find((t) => t.table === datasetKey) ?? null : null;

  // Its review row: from the page, else asked for on its own
  useEffect(() => {
    if (!datasetKey) {
      setSelectedRow(null);
      return;
    }
    const onPage = datasets?.items.find((d) => d.key === datasetKey);
    if (onPage) {
      setSelectedRow(onPage);
      return;
    }
    let live = true;
    listElements(modelId, { kind: 'dataset', dataset: datasetKey, pageSize: 1 })
      .then((page) => live && setSelectedRow(page.items.find((d) => d.key === datasetKey) ?? null))
      .catch(() => live && setSelectedRow(null));
    return () => {
      live = false;
    };
  }, [modelId, datasetKey, datasets]);

  useEffect(() => setFieldPage(1), [datasetKey]);

  // One page of its fields
  const datasetInModel = datasetKey !== null && findDataset(document, datasetKey) !== null;
  useEffect(() => {
    if (!datasetKey || !datasetInModel) {
      setFields(null);
      return;
    }
    const id = ++fieldRequest.current;
    setFieldsLoading(true);
    setFieldsError(null);
    listElements(modelId, { kind: 'field', dataset: datasetKey, ...fieldOrder.query, page: fieldPage })
      .then((page) => {
        if (id === fieldRequest.current) setFields(page);
      })
      .catch((err) => {
        if (id === fieldRequest.current) setFieldsError(err instanceof Error ? err.message : 'The fields could not be loaded');
      })
      .finally(() => {
        if (id === fieldRequest.current) setFieldsLoading(false);
      });
  }, [modelId, datasetKey, datasetInModel, fieldOrder.query, fieldPage, reloadKey, modelVersion]);

  // The open field: from the fields page, else asked for by name
  useEffect(() => {
    if (!fieldParam || !datasetKey || !fieldParam.startsWith(`${datasetKey}.`)) {
      setSelectedField(null);
      return;
    }
    const onPage = fields?.items.find((f) => f.key === fieldParam);
    if (onPage) {
      setSelectedField(onPage);
      return;
    }
    let live = true;
    listElements(modelId, { kind: 'field', dataset: datasetKey, q: fieldParam.slice(datasetKey.length + 1), pageSize: 100 })
      .then((page) => live && setSelectedField(page.items.find((f) => f.key === fieldParam) ?? null))
      .catch(() => live && setSelectedField(null));
    return () => {
      live = false;
    };
  }, [modelId, fieldParam, datasetKey, fields]);

  const openDataset = async (key: string) => {
    if (key === datasetKey && !isPhone) return;
    if (!(await guard())) return;
    select({ dataset: key, field: null });
  };
  const openField = async (f: ModelElement) => {
    if (f.key === selectedField?.key) return;
    if (!(await guard())) return;
    select({ field: f.key });
  };
  const closePanel = async () => {
    if (!(await guard())) return;
    select({ field: null });
  };
  const backToList = async () => {
    if (!(await guard())) return;
    select({ dataset: null, field: null });
  };

  const afterWrite = useCallback(
    (message: string, newKey?: string, severity: 'success' | 'warning' = 'success') => {
      dirty.current = false;
      setToast({ text: message, severity });
      setReloadKey((k) => k + 1);
      if (newKey) select({ field: newKey });
      onChanged();
    },
    [onChanged, select],
  );

  // The error belongs to the dataset it was about
  useEffect(() => setDatasetError(null), [datasetKey]);

  const reopenDataset = async (row: ModelElement) => {
    setReopening(true);
    setDatasetError(null);
    try {
      await reviewElement(modelId, row.id, 'needs_review', modelVersion);
      afterWrite(decisionMessage(row.key, 'needs_review'));
    } catch (err) {
      setDatasetError({ message: writeErrorMessage(err), stale: isStaleVersion(err) });
    } finally {
      setReopening(false);
    }
  };

  /** The column a field can be moved from; null when it cannot (no permission, rejected, or computed). */
  const remapColumn = (f: ModelElement) => (canWrite && f.inModel ? fieldSourceColumn(findField(document, f.key)) : null);
  const openRemap = async (field: ModelElement, column: string) => {
    if (!(await guard())) return;
    setRemapping({ field, column });
  };

  const datasetFragment = datasetKey ? findDataset(document, datasetKey) : null;
  /** The connection of a dataset in words; null with one source. */
  const sourceOf = (key: string) => datasetSourceLabel(findDataset(document, key), sources);
  const editorSource = several && editingDataset ? modelSourceOfDataset(editingDataset.fragment, sources) : source;
  /** What asks the connection of the open dataset is off without access to it. */
  const datasetBlocked = warehouse.blocks(datasetFragment);
  const fieldColumns: Column<ModelElement>[] = [
    {
      key: 'field',
      header: 'Field',
      width: '30%',
      render: (f) => (
        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.75, alignItems: 'center', minWidth: 0 }}>
          <Typography variant="body2" sx={{ fontFamily: 'monospace', fontWeight: 600, overflowWrap: 'break-word', wordBreak: 'normal', whiteSpace: 'normal', minWidth: 0 }}>
            {f.name}
          </Typography>
          {isKeyField(datasetFragment, f.name) && <Chip size="small" color="info" variant="outlined" label="Key" />}
          {f.summary.isTime && <Chip size="small" color="info" variant="outlined" label="Time" />}
        </Box>
      ),
    },
    {
      key: 'datatype',
      header: 'Datatype',
      width: 90,
      render: (f) => <Typography variant="body2" color={f.summary.dataType ? 'text.primary' : 'text.secondary'}>{f.summary.dataType ?? 'Not recorded'}</Typography>,
    },
    {
      key: 'description',
      header: 'Description',
      grow: true,
      render: (f) => (
        <>
          <Typography variant="body2" color={f.summary.description ? 'text.primary' : 'text.secondary'} sx={{ whiteSpace: 'normal' }}>
            {f.summary.description ?? 'No description'}
          </Typography>
          <SourceLine element={f} names={partNames} />
        </>
      ),
    },
    {
      key: 'status',
      header: 'Status',
      width: 150,
      render: (f) => (
        <Box sx={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 0.5 }}>
          <ReviewStatusChip reviewStatus={f.reviewStatus} checkStatus={f.checkStatus} />
          {f.regeneratedProposal && <ProposalChip />}
        </Box>
      ),
    },
    ...(canWrite && !(isWide && selectedField)
      ? [
          {
            key: 'remap',
            header: (
              <Box component="span" sx={visuallyHidden}>
                Change source column
              </Box>
            ),
            width: 44,
            render: (f: ModelElement) => {
              const column = remapColumn(f);
              return column === null ? null : (
                <Tooltip title={datasetBlocked ? warehouse.reason : 'Change source column'}>
                  {/* A disabled button fires no pointer events: the span has the tooltip */}
                  <Box component="span" sx={{ display: 'inline-flex', my: -0.75, mx: -1 }}>
                    <IconButton aria-label={`Change source column of ${f.name}`} disabled={datasetBlocked} onClick={() => void openRemap(f, column)} sx={{ width: 44, height: 44 }}>
                      <RemapIcon fontSize="small" />
                    </IconButton>
                  </Box>
                </Tooltip>
              );
            },
          },
        ]
      : []),
  ];

  const renderFieldCard = (f: ModelElement) => {
    const column = remapColumn(f);
    return (
      <Card variant="outlined" sx={{ borderColor: selectedField?.key === f.key ? 'primary.main' : undefined }}>
        <CardActionArea onClick={() => void openField(f)} aria-label={`Open ${f.key}`} sx={{ minHeight: 44 }}>
          <CardContent sx={{ display: 'flex', flexDirection: 'column', gap: 0.75 }}>
            <Box sx={{ display: 'flex', justifyContent: 'space-between', gap: 1, alignItems: 'flex-start' }}>
              <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.75, alignItems: 'center', minWidth: 0 }}>
                <CodeText>{f.name}</CodeText>
                {isKeyField(datasetFragment, f.name) && <Chip size="small" color="info" variant="outlined" label="Key" />}
                {f.summary.isTime && <Chip size="small" color="info" variant="outlined" label="Time" />}
              </Box>
              <ReviewStatusChip reviewStatus={f.reviewStatus} checkStatus={f.checkStatus} />
            </Box>
            {f.regeneratedProposal && (
              <Box>
                <ProposalChip />
              </Box>
            )}
            <Typography variant="caption" color="text.secondary">
              {f.summary.dataType ?? 'Datatype not recorded'}
            </Typography>
            <Typography variant="body2" color={f.summary.description ? 'text.primary' : 'text.secondary'}>
              {f.summary.description ?? 'No description'}
            </Typography>
            <SourceLine element={f} names={partNames} />
          </CardContent>
        </CardActionArea>
        {column !== null && (
          <CardActions sx={{ pt: 0 }}>
            <WarehouseAction blocked={datasetBlocked}>
              <Button
                size="small"
                startIcon={<RemapIcon aria-hidden />}
                aria-label={`Change source column of ${f.name}`}
                onClick={() => void openRemap(f, column)}
                sx={{ minHeight: 44 }}
              >
                Change source column
              </Button>
            </WarehouseAction>
          </CardActions>
        )}
      </Card>
    );
  };

  // ---------------------------------------------------------------- columns

  const openAcceptAll = async (scope: 'all' | 'dataset') => {
    if (!(await guard())) return;
    setAcceptAll(scope);
  };

  const openBulkSynonyms = async () => {
    if (!(await guard())) return;
    setSynonymContext(null);
    setBulkSynonyms(true);
  };

  const synonymBanner = canWrite && !synonymBannerHidden && (
    <SynonymBanner
      coverage={coverage}
      document={document}
      jobs={synonymJobs}
      onOpen={() => void openBulkSynonyms()}
      onHide={() => {
        synonymJobs.remember(false);
        setSynonymBannerHidden(true);
      }}
    />
  );

  /** #623: the editors open over the tab, so an unsaved field is asked about first. */
  const openEditor = async (start: () => void) => {
    if (await guard()) start();
  };
  const editDataset = async (key: string, onQuery = false) => {
    setDatasetError(null);
    try {
      // The row of the open dataset can still be on its way, or be gone: renamed elsewhere since the document was loaded
      const row =
        selectedRow?.key === key ? selectedRow : (await listElements(modelId, { kind: 'dataset', dataset: key, pageSize: 1 })).items.find((d) => d.key === key);
      const fragment = findDataset(document, key);
      if (row?.inModel && fragment) setEditingDataset({ element: row, fragment, onQuery });
      // The list and the document are of different versions: a blank editor would replace the dataset with nothing
      else setDatasetError({ message: STALE_VERSION_MESSAGE, stale: true });
    } catch (err) {
      setDatasetError({ message: err instanceof Error ? err.message : 'The table could not be loaded', stale: false });
    }
  };
  // #673: a link with `?edit=query` (the "Edit query" of Schema changes) opens the editor of its dataset on its query, once; `?edit=1` the editor alone
  const editParam = params.get('edit');
  const editAsked = editParam === '1' || editParam === 'query';
  const editRef = useRef(editDataset);
  editRef.current = editDataset;
  useEffect(() => {
    if (!editAsked) return;
    // The document can still be on its way: the link waits for it
    if (canWrite && datasetParam && !document) return;
    select({ edit: null });
    if (canWrite && datasetParam) void editRef.current(datasetParam, editParam === 'query');
  }, [editAsked, editParam, canWrite, datasetParam, document, select]);
  /** A save that stopped half way is a warning. */
  const afterEditor = (outcome: SaveOutcome, newKey?: string) => afterWrite(outcome.message, newKey, outcome.complete ? 'success' : 'warning');
  const reloadModel = () => {
    setReloadKey((k) => k + 1);
    onReload();
  };

  const acceptAllButton = canWrite && (
    <Box sx={{ mb: 1.5 }}>
      <Button
        fullWidth
        variant="outlined"
        startIcon={<AcceptAllIcon aria-hidden />}
        onClick={() => void openAcceptAll('all')}
        disabled={waitingCount === 0}
        sx={{ minHeight: 44 }}
      >
        {waitingCount === null ? 'Accept all' : `Accept all (${waitingCount.toLocaleString('en-US')})`}
      </Button>
      {waitingCount !== null && (
        <Typography variant="caption" color="text.secondary" component="p" sx={{ textAlign: 'center', mt: 0.5 }}>
          {waitingCount === 0 ? 'Nothing waiting for review' : `${waitingCount.toLocaleString('en-US')} waiting for review`}
        </Typography>
      )}
    </Box>
  );

  const listColumn = (
    <Paper variant="outlined" component="nav" aria-label="Tables" sx={{ p: 1.5 }}>
      {canWrite && onAddDataset && (
        <Box sx={{ mb: 1.5 }}>
          <WarehouseAction fullWidth>
            <Button fullWidth variant="outlined" startIcon={<AddIcon aria-hidden />} onClick={() => void openEditor(onAddDataset)} sx={{ minHeight: 44 }}>
              Add table
            </Button>
          </WarehouseAction>
        </Box>
      )}
      {acceptAllButton}
      <TextField
        type="search"
        size="small"
        fullWidth
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        placeholder="Name, synonym, description"
        label="Search tables and fields"
        InputProps={{
          startAdornment: (
            <InputAdornment position="start">
              <SearchIcon fontSize="small" aria-hidden />
            </InputAdornment>
          ),
        }}
        sx={{ mb: 1, '& .MuiInputBase-root': { minHeight: 44 } }}
      />
      {several && (
        <TextField
          select
          size="small"
          fullWidth
          label="Connection"
          value={sourceFilter}
          onChange={(e) => {
            setSourceFilter(e.target.value);
            setDsPage(1);
          }}
          InputLabelProps={{ shrink: true }}
          SelectProps={{ displayEmpty: true }}
          sx={{ mt: 1, mb: 1, '& .MuiInputBase-root': { minHeight: 44 } }}
        >
          {[[ANY_SOURCE, 'All connections'], ...sources.map((s) => [s.key, sourceLabel(s, sources)]), ...(someUnknown || sourceFilter === UNKNOWN_SOURCE ? [[UNKNOWN_SOURCE, 'Not known']] : [])].map(([key, label]) => (
            <MenuItem key={key} value={key} sx={{ minHeight: 44, whiteSpace: 'normal', overflowWrap: 'anywhere' }}>
              {label}
            </MenuItem>
          ))}
        </TextField>
      )}
      <Box sx={{ mt: 1 }}>
        <SortSelect order={order} fullWidth />
        <NamesOnlyFilter order={order} of="tables" />
      </Box>
      {dsError ? (
        <ErrorBanner error={dsError} onRetry={() => setReloadKey((k) => k + 1)} />
      ) : dsLoading && !datasets ? (
        <ListSkeleton rows={5} />
      ) : (datasets?.items.length ?? 0) === 0 && failedOnly.length === 0 ? (
        <Typography variant="body2" color="text.secondary" sx={{ p: 1 }}>
          {q ? 'No table or field matches.' : order.namesOnly ? 'Every table here has a source beyond its names.' : sourceFilter !== ANY_SOURCE ? 'No table is on this connection.' : 'This model has no tables.'}
        </Typography>
      ) : (
        <>
          <List dense disablePadding aria-label="Tables of the model">
            {datasets!.items.map((d) => (
              <ListItemButton
                key={d.id}
                selected={d.key === datasetKey}
                onClick={() => void openDataset(d.key)}
                aria-current={d.key === datasetKey ? 'true' : undefined}
                sx={{ minHeight: 44, borderRadius: 1, gap: 1, flexWrap: 'wrap', rowGap: 0, ...rowWrap }}
              >
                <ListItemText
                  primary={d.name}
                  title={d.name}
                  sx={{ minWidth: 0, flex: '1 1 0', ...textWrap }}
                  primaryTypographyProps={{ noWrap: true, sx: { fontFamily: 'monospace' }, color: d.key === datasetKey ? 'primary' : undefined }}
                  secondary={
                    datasetDomain(document, d.key) || rowSource(d) || tableUse?.(d.key) ? (
                      <>
                        {rowSource(d) && <ListSource label={rowSource(d)!} />}
                        {datasetDomain(document, d.key) && (
                          <Chip
                            component="span"
                            size="small"
                            variant="outlined"
                            label={datasetDomain(document, d.key)}
                            title={`Domain: ${datasetDomain(document, d.key)}`}
                            sx={{ height: 20, maxWidth: '100%', mt: 0.25 }}
                          />
                        )}
                        {tableUse?.(d.key) && (
                          <Typography component="span" variant="caption" color="text.secondary" sx={{ display: 'block', overflowWrap: 'anywhere' }}>
                            {tableUse(d.key)}
                          </Typography>
                        )}
                      </>
                    ) : undefined
                  }
                  secondaryTypographyProps={{ component: 'span', sx: { display: 'block', minWidth: 0 } }}
                />
                <Box sx={{ flexShrink: 0 }}>
                  <DatasetChip element={d} failed={failedByName.has(d.key)} />
                </Box>
                {/* Under both, at the full width of the row */}
                <Box component="span" sx={{ flex: '1 1 100%', minWidth: 0 }}>
                  <SourceLine element={d} names={partNames} />
                </Box>
              </ListItemButton>
            ))}
            {failedOnly.map((t) => (
              <ListItemButton
                key={`failed:${tableId(t)}`}
                selected={t.table === datasetKey || failedKey(t) === datasetKey}
                onClick={() => void openDataset(failedKey(t))}
                sx={{ minHeight: 44, borderRadius: 1, gap: 1, ...rowWrap }}
              >
                <ListItemText
                  primary={queryDatasetOf(t) ?? tableName(t.table)}
                  title={t.table}
                  sx={{ minWidth: 0, ...textWrap }}
                  primaryTypographyProps={{ noWrap: true, sx: { fontFamily: 'monospace' } }}
                  secondary={several && scopeLabel(t, sources) ? <ListSource label={scopeLabel(t, sources)!} /> : undefined}
                  secondaryTypographyProps={{ component: 'span', sx: { display: 'block', minWidth: 0 } }}
                />
                <Box sx={{ flexShrink: 0 }}>
                  <DatasetChip element={null} failed />
                </Box>
              </ListItemButton>
            ))}
          </List>
          {datasets && datasets.total > 0 && <Pager page={datasets} label="Pages of tables" onChange={setDsPage} large={isPhone} />}
        </>
      )}
      {canGenerate && onRegenerate && failedTables.length > 0 && (
        <Box sx={{ mt: 1 }}>
          <WarehouseAction fullWidth>
            <Button
              fullWidth
              variant="outlined"
              startIcon={<RetryIcon aria-hidden />}
              onClick={() => onRegenerate({ scope: 'failed_tables' })}
              sx={{ minHeight: 44 }}
            >
              {failedTables.length === 1
                ? queryDatasetOf(failedTables[0]) !== null
                  ? `Retry ${queryDatasetOf(failedTables[0])}`
                  : 'Retry the failed table'
                : `Retry ${failedTables.length.toLocaleString('en-US')} failed ${failedNoun(failedTables)}`}
            </Button>
          </WarehouseAction>
        </Box>
      )}
    </Paper>
  );

  const fieldsSection = datasetInModel && (
    <Paper variant="outlined" component="section" aria-label="Fields" sx={{ overflow: 'hidden', border: isDesktop ? undefined : 0, bgcolor: isDesktop ? undefined : 'transparent' }}>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', p: { xs: 0, md: 1 }, pl: { md: 2 }, pb: { xs: 1, md: 1 } }}>
        <NamesOnlyFilter order={fieldOrder} of="fields" />
        {canWrite && (
          <WarehouseAction blocked={datasetBlocked}>
            <Button size="small" startIcon={<AddIcon aria-hidden />} onClick={() => void openEditor(() => setAddingField(true))} sx={{ minHeight: { xs: 44, md: 36 } }}>
              Add field
            </Button>
          </WarehouseAction>
        )}
      </Box>
      {fieldsError ? (
        <Box sx={{ p: 2 }}>
          <ErrorBanner error={fieldsError} onRetry={() => setReloadKey((k) => k + 1)} />
        </Box>
      ) : fieldsLoading && !fields ? (
        <ListSkeleton rows={6} />
      ) : (fields?.items.length ?? 0) === 0 ? (
        <Box sx={{ p: 2 }}>
          <Typography variant="body2" color="text.secondary">
            {fieldOrder.namesOnly ? 'Every field of this table has a source beyond its name.' : 'This table has no fields.'}
          </Typography>
        </Box>
      ) : (
        <ResponsiveList
          aria-label={`Fields of ${datasetKey}`}
          items={fields!.items}
          columns={fieldColumns}
          renderCard={renderFieldCard}
          getKey={(f) => f.id}
          onRowClick={(f) => void openField(f)}
          footer={fields && <Pager page={fields} label="Pages of fields" onChange={setFieldPage} large={isPhone} />}
        />
      )}
    </Paper>
  );

  const detailColumn = datasetKey ? (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
      {isPhone && (
        <Button startIcon={<BackIcon aria-hidden />} onClick={() => void backToList()} sx={{ alignSelf: 'flex-start', minHeight: 44 }}>
          All tables
        </Button>
      )}
      <DatasetDetail
        datasetKey={datasetKey}
        document={document}
        modelId={modelId}
        element={selectedRow}
        failed={failedSelected}
        connection={failedSelected && !datasetFragment ? scopeLabel(failedSelected, sources) : sourceOf(datasetKey)}
        canWrite={canWrite}
        onEdit={() => void openEditor(() => void editDataset(datasetKey))}
        canGenerate={canGenerate && !!onRegenerate}
        onRegenerate={() => onRegenerate?.({ scope: 'datasets', datasets: [datasetKey] })}
        onRetry={failedSelected ? () => onRegenerate?.({ scope: 'failed_tables', tables: [failedTableRequest(failedSelected, sources)] }) : undefined}
        onAcceptAll={datasetInModel ? () => void openAcceptAll('dataset') : undefined}
        acceptAllCount={selectedRow?.reviewCounts?.needs_review ?? null}
        onReopen={selectedRow && selectedRow.key === datasetKey ? () => void reopenDataset(selectedRow) : undefined}
        reopening={reopening}
        errorSlot={
          datasetError ? (
            <Alert
              severity={datasetError.stale ? 'warning' : 'error'}
              onClose={() => setDatasetError(null)}
              action={
                datasetError.stale ? (
                  <Button
                    color="inherit"
                    size="small"
                    onClick={() => {
                      setDatasetError(null);
                      reloadModel();
                    }}
                  >
                    Reload
                  </Button>
                ) : undefined
              }
            >
              {datasetError.stale ? STALE_VERSION_MESSAGE : datasetError.message}
            </Alert>
          ) : null
        }
        proposalSlot={
          selectedRow?.regeneratedProposal ? (
            <ProposalNotice
              modelId={modelId}
              element={selectedRow}
              modelVersion={modelVersion}
              canWrite={canWrite}
              onResolved={(message) => afterWrite(message)}
              onReload={onReload}
            />
          ) : null
        }
      />
      {fieldsSection}
    </Box>
  ) : (
    <EmptyState Icon={DatasetIcon} title="Choose a table" body="Its description, keys and fields appear here." />
  );

  const panelColumn = selectedField ? remapColumn(selectedField) : null;
  const panel = selectedField ? (
    <FieldPanel
      modelId={modelId}
      document={document}
      modelVersion={modelVersion}
      field={selectedField}
      canWrite={canWrite}
      onSaved={afterWrite}
      onReload={() => {
        setReloadKey((k) => k + 1);
        onReload();
      }}
      onClose={() => void closePanel()}
      onDirtyChange={setDirty}
      onRemap={panelColumn !== null ? () => void openRemap(selectedField, panelColumn) : undefined}
      textsOnly={datasetBlocked}
      headingId={panelHeadingId}
    />
  ) : null;

  return (
    <Box>
      {!canWrite && (
        <Alert severity="info" sx={{ mb: 2 }}>
          {READ_ONLY_MODEL}
        </Alert>
      )}
      {synonymBanner}
      {isPhone ? (
        datasetParam ? detailColumn : listColumn
      ) : (
        <Box sx={{ display: 'flex', gap: 2, alignItems: 'flex-start' }}>
          <Box sx={{ flex: `0 0 ${LIST_WIDTH}px`, maxWidth: LIST_WIDTH, minWidth: 0 }}>{listColumn}</Box>
          <Box sx={{ flex: '1 1 0', minWidth: 0 }}>{detailColumn}</Box>
          {isWide && panel && (
            <Paper variant="outlined" component="aside" aria-labelledby={panelHeadingId} sx={{ flex: `0 0 ${PANEL_WIDTH}px`, maxWidth: PANEL_WIDTH, position: 'sticky', top: 16 }}>
              {panel}
            </Paper>
          )}
        </Box>
      )}

      {!isWide && (
        <Drawer
          anchor="right"
          open={panel !== null}
          onClose={() => void closePanel()}
          PaperProps={{ sx: { width: { xs: '100%', sm: PANEL_WIDTH } }, 'aria-labelledby': panelHeadingId } as object}
        >
          {panel}
        </Drawer>
      )}

      {editingDataset && (
        <DatasetEditor
          key={editingDataset.element.id}
          modelId={modelId}
          modelVersion={modelVersion}
          document={document}
          source={editorSource}
          opened={editingDataset}
          startWithQuery={editingDataset.onQuery === true}
          canWrite={canWrite}
          onSaved={(outcome) => {
            setEditingDataset(null);
            if (outcome.element.key !== editingDataset.element.key) select({ dataset: outcome.element.key, field: null });
            afterEditor(outcome);
          }}
          onClose={() => setEditingDataset(null)}
          onReload={reloadModel}
        />
      )}

      {addingField && datasetKey && (
        <FieldEditor
          modelId={modelId}
          modelVersion={modelVersion}
          dataset={datasetKey}
          takenNames={fieldNames((datasetFragment ?? {}) as Fragment)}
          canWrite={canWrite}
          onSaved={(outcome) => {
            setAddingField(false);
            afterEditor(outcome, outcome.element.key);
          }}
          onClose={() => setAddingField(false)}
          onReload={reloadModel}
        />
      )}

      {remapping && (
        <RemapFieldDialog
          open
          modelId={modelId}
          elementId={remapping.field.id}
          fieldLabel={remapping.field.key}
          currentColumn={remapping.column}
          onClose={() => setRemapping(null)}
          // The dialog stays open with what is left to do, so no toast
          onApplied={() => {
            setReloadKey((k) => k + 1);
            onChanged();
          }}
        />
      )}

      {acceptAll && (
        <AcceptAllDialog
          open
          modelId={modelId}
          modelVersion={modelVersion}
          dataset={acceptAll === 'dataset' && datasetKey ? datasetKey : undefined}
          datasetFieldCount={acceptAll === 'dataset' ? (fields?.total ?? (selectedRow?.reviewCounts ? selectedRow.reviewCounts.total - 1 : undefined)) : undefined}
          onClose={() => setAcceptAll(null)}
          onAccepted={(result) => {
            const scope = acceptAll;
            setAcceptAll(null);
            afterWrite(
              `${result.counts.total.toLocaleString('en-US')} ${result.counts.total === 1 ? 'element' : 'elements'} accepted${scope === 'dataset' && datasetKey ? ` in ${datasetKey}` : ''}`,
            );
          }}
          onReload={() => {
            setAcceptAll(null);
            setReloadKey((k) => k + 1);
            onReload();
          }}
        />
      )}

      {bulkSynonyms && (
        <BulkSynonymsDialog
          open
          modelId={modelId}
          modelVersion={modelVersion}
          document={document}
          jobs={synonymJobs}
          fieldCount={Math.min(coverage.fields, MAX_BULK_SYNONYM_FIELDS)}
          contextControl={<ContextButton overridden={synonymContext !== null} onClick={() => setSynonymContextOpen(true)} />}
          context={synonymContext ?? undefined}
          refreshKey={synonymAskAgain}
          onClose={() => setBulkSynonyms(false)}
          onSaved={(result) => {
            setBulkSynonyms(false);
            const added = result.synonyms.added;
            afterWrite(
              added === 0
                ? 'Nothing new to add: the fields already have those synonyms'
                : `${added.toLocaleString('en-US')} ${added === 1 ? 'synonym' : 'synonyms'} added to ${result.changed.toLocaleString('en-US')} ${result.changed === 1 ? 'field' : 'fields'}`,
            );
          }}
          onReload={() => {
            setBulkSynonyms(false);
            setReloadKey((k) => k + 1);
            onReload();
          }}
        />
      )}

      {bulkSynonyms && (
        <GenerationContextDialog
          open={synonymContextOpen}
          modelId={modelId}
          modelName={contextInfo?.modelName}
          purpose="request"
          override={synonymContext}
          modelVersion={contextInfo?.modelVersion ?? modelVersion}
          canEdit
          saveNow
          onClose={() => setSynonymContextOpen(false)}
          onSaved={(ctx) => contextInfo?.onContextSaved(ctx)}
          onApply={({ override: next }) => {
            setSynonymContextOpen(false);
            // Same context as before: ask again anyway, so the person sees the result of their choice
            if (next === synonymContext) setSynonymAskAgain((n) => n + 1);
            else setSynonymContext(next);
          }}
        />
      )}

      <Snackbar open={toast !== null} autoHideDuration={5000} onClose={() => setToast(null)} anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}>
        <Alert severity={toast?.severity ?? 'success'} onClose={() => setToast(null)} sx={{ width: '100%' }}>
          {toast?.text}
        </Alert>
      </Snackbar>
    </Box>
  );
}
