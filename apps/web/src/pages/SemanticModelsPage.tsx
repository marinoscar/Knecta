import { useState, useEffect, useCallback, useRef } from 'react';
import { Link as RouterLink, useLocation, useNavigate } from 'react-router-dom';
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  FormControl,
  IconButton,
  InputLabel,
  MenuItem,
  Select,
  Snackbar,
  Stack,
  Tab,
  TablePagination,
  Tabs,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material';
import {
  Add as AddIcon,
  Visibility as VisibilityIcon,
  Download as DownloadIcon,
  Delete as DeleteIcon,
  Replay as ReplayIcon,
  AccountTree as AccountTreeIcon,
  UploadFileOutlined as FileIcon,
  PersonAddAltOutlined as ShareIcon,
} from '@mui/icons-material';
import { useSemanticModels } from '../hooks/useSemanticModels';
import { useDeleteSemanticModel } from '../hooks/useDeleteSemanticModel';
import { useFinishedDeletions } from '../hooks/useFinishedDeletions';
import { POLL_MS, usePolling } from '../hooks/usePolling';
import { useCanOpenLlmProviders } from '../hooks/useCanOpenLlmProviders';
import { usePermissions } from '../hooks/usePermissions';
import { ownedBy } from '../services/ownedItems';
import { AccessChip } from '../components/access/AccessChip';
import { OwnerName } from '../components/access/OwnerName';
import { OwnershipCut, OwnershipFilter, type OwnershipChoice } from '../components/access/OwnershipFilter';
import { ShareDialog } from '../components/access/ShareDialog';
import { useItemRights, useMyId } from '../components/access/useItemAccess';
import { listAllRuns, deleteSemanticModelRun, getSemanticModel } from '../services/api';
import { ModelConnectionNames, ModelDatabaseNames } from '../components/semantic-models/ModelSourcesLine';
import { isModelDeleting, isModelDeletionRunning, isModelDeletionStopped, modelJobStatus, modelsDeletedText } from '../components/semantic-models/deletion/deletionText';
import { STOPPED_DELETION_POLL_MS } from '../components/ontologies/deletion/deletionText';
import { severalSources } from '../components/semantic-models/modelSources';
import { needsNames, runSourcesText, sourcesOfRun, tablesOfRun } from '../components/semantic-models/runs/runSources';
import { useConnectionNames } from '../components/semantic-models/runs/useConnectionNames';
import { runErrorText, runJobStatus } from '../components/semantic-models/runs/runText';
import { useLiveRuns } from '../components/semantic-models/runs/useLiveRuns';
import { useExcelPanel, type ExcelPanel } from '../components/excel/useExcelPanel'
import type { ExcelJob } from '../services/excelWorkbooks';
import { NewModelExcelDialog } from '../components/excel/NewModelExcelDialog';
import { newModelExcelSubject, newModelFileSubject } from '../components/excel/excelSubject';
import { fromRunState, isRunLive } from '../services/semanticModelRuns';
import type { SemanticModel, SemanticModelStatus, SemanticModelRun } from '../types';
import {
  CATCHES_UP,
  ConnectionNotice,
  EmptyState,
  ErrorBanner,
  JobStatusCompact,
  ListSkeleton,
  PageContainer,
  PageHeader,
  ResponsiveList,
  statusLabel,
  useConfirm,
  type Column,
  type PageAction,
  RelativeTime,
} from '../ui';
import { FLOW, flowSubtitle } from '../components/shell/flowText';

const STATUS_OPTIONS: SemanticModelStatus[] = ['draft', 'generating', 'ready', 'failed', 'deleting'];

/** The status of a run row, in the words its chip uses. */
const RUN_STATUS_OPTIONS: [status: string, label: string][] = [
  ['executing', 'Generating'],
  ['completed', 'Completed'],
  ['failed', 'Run stopped'],
  ['cancelled', 'Cancelled'],
];

/** A row of the Models tab: a model, with the run that works on it, or a run that has no model yet (#822). */
type ModelRow = { model: SemanticModel; run: SemanticModelRun | null } | { model: null; run: SemanticModelRun };

const SEE_PROGRESS_SX = { minHeight: 44, minWidth: 0, px: { xs: 0.75, md: 0 }, whiteSpace: 'nowrap' };

const rowKey = ({ model, run }: ModelRow): string => model?.id ?? `run:${run?.id}`;
const runName = (run: SemanticModelRun): string => run.name || 'Generation run';

export default function SemanticModelsPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const confirm = useConfirm();
  const {
    models,
    total,
    page,
    pageSize,
    truncated,
    isLoading,
    error,
    fetchModels,
    replaceModel,
    exportYaml,
  } = useSemanticModels();

  const { hasPermission } = usePermissions();
  const canOpenProviders = useCanOpenLlmProviders();
  const canGenerate = hasPermission('semantic_models:generate');
  const canDelete = hasPermission('semantic_models:delete');
  const myId = useMyId();
  const rightsOn = useItemRights('semantic_model');

  // #958: a model from a file; its datasets are put on connections the person can read
  const canImport = hasPermission('semantic_models:write') && hasPermission('connections:read');
  const newFromFile = {
    enabled: canImport,
    canImport,
    Dialog: NewModelExcelDialog,
    onImported: (job: ExcelJob) => {
      if (job.semanticModelId) navigate(`/semantic-models/${job.semanticModelId}`);
    },
  };
  // #1266: the same from a workbook, checked and created in the background
  const excel = useExcelPanel(newModelExcelSubject, { ...newFromFile, onYaml: () => fileImport.openImport() });
  // OSL.14: and from a YAML or JSON file
  const fileImport: ExcelPanel = useExcelPanel(newModelFileSubject, { ...newFromFile, onExcel: () => excel.openImport() });

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('');
  const [ownership, setOwnership] = useState<OwnershipChoice>('');
  const [sharing, setSharing] = useState<SemanticModel | null>(null);
  const [snackbar, setSnackbar] = useState<{
    open: boolean;
    message: string;
    severity: 'success' | 'error' | 'info';
  }>({ open: false, message: '', severity: 'success' });

  const [activeTab, setActiveTab] = useState(0);
  const [runs, setRuns] = useState<SemanticModelRun[]>([]);
  const [runsTotal, setRunsTotal] = useState(0);
  const [runsPage, setRunsPage] = useState(1);
  const [runsPageSize, setRunsPageSize] = useState(20);
  const [runsLoading, setRunsLoading] = useState(false);
  const [runsLoaded, setRunsLoaded] = useState(false);
  const [runsStatusFilter, setRunsStatusFilter] = useState<string>('');

  // The skeleton shows until the first load has finished; later loads dim the list instead.
  const sawLoading = useRef(false);
  const [firstLoadDone, setFirstLoadDone] = useState(false);
  useEffect(() => {
    if (isLoading) sawLoading.current = true;
    else if (sawLoading.current) setFirstLoadDone(true);
  }, [isLoading]);

  const filters = useCallback(
    () => ({ search: search || undefined, status: statusFilter || undefined, owned: ownedBy(ownership, myId) }),
    [search, statusFilter, ownership, myId],
  );
  const currentParams = () => ({ page, pageSize, ...filters() });

  useEffect(() => {
    fetchModels({ page, pageSize, ...filters() });
  }, [page, pageSize, filters, fetchModels]);

  // A deletion ended while the list showed it: say so. One that left through a filter or a page did not end.
  const checkingDeletions = useFinishedDeletions(models, getSemanticModel, (names) =>
    setSnackbar({ open: true, message: modelsDeletedText(names), severity: 'success' }),
  );

  // The page of a deleted model sends the person here with its name.
  const deletedElsewhere = (location.state as { deletedSemanticModel?: unknown } | null)?.deletedSemanticModel;
  useEffect(() => {
    if (typeof deletedElsewhere !== 'string') return;
    setSnackbar({ open: true, message: modelsDeletedText([deletedElsewhere]), severity: 'success' });
    // Said once: not again after a reload or on the way back.
    navigate(location.pathname + location.search, { replace: true, state: null });
  }, [deletedElsewhere, navigate, location.pathname, location.search]);

  // The last row of the last page was deleted: show the page before it.
  const pastTheEnd = models.length === 0 && page > 1 && total > 0 && !isLoading && !error;
  useEffect(() => {
    if (pastTheEnd) void fetchModels({ page: page - 1, pageSize, ...filters() });
  }, [pastTheEnd, page, pageSize, filters, fetchModels]);

  // A run ended and the models that are listed are older than that.
  const [modelsBehind, setModelsBehind] = useState(false);

  // While a model on this page is being deleted, the list is refreshed silently.
  // Slowly when all there is is a deletion that stopped: someone else may continue it.
  const deletionRuns = checkingDeletions || models.some(isModelDeletionRunning);
  const pollModels = async () => {
    await fetchModels(currentParams(), { silent: true });
    setModelsBehind(false);
  };
  const { failing: modelsFailing } = usePolling(pollModels, {
    active: deletionRuns || modelsBehind || models.some(isModelDeletionStopped),
    intervalMs: deletionRuns || modelsBehind ? POLL_MS : STOPPED_DELETION_POLL_MS,
  });
  /** Once, after a change; a failure keeps the list as it is. */
  const refreshQuietly = () => void pollModels().catch(() => undefined);

  const { runs: liveRuns, failing: liveFailing } = useLiveRuns(activeTab === 0, () => {
    setModelsBehind(true);
    refreshQuietly();
  });
  // Runs name their connections; an older API gave ids only, and the names are looked up
  const nameOf = useConnectionNames((activeTab === 1 ? runs : liveRuns).some(needsNames));
  const connectionsOf = (run: SemanticModelRun) => runSourcesText(sourcesOfRun(run), nameOf);

  /** Counts the loads: an answer that a newer load overtook is dropped. */
  const runsLoad = useRef(0);
  const readRuns = useCallback(async () => {
    const load = runsLoad.current;
    const result = await listAllRuns({
      page: runsPage,
      pageSize: runsPageSize,
      status: runsStatusFilter || undefined,
    });
    if (load !== runsLoad.current) return;
    setRuns(result.items);
    setRunsTotal(result.total);
  }, [runsPage, runsPageSize, runsStatusFilter]);

  const fetchRunsData = useCallback(async () => {
    runsLoad.current += 1;
    setRunsLoading(true);
    try {
      await readRuns();
    } catch (err) {
      setSnackbar({
        open: true,
        message: err instanceof Error ? err.message : 'Failed to load runs',
        severity: 'error',
      });
    } finally {
      setRunsLoading(false);
      setRunsLoaded(true);
    }
  }, [readRuns]);

  // Silently, so the rows stay as they are on screen
  const { failing: runsFailing } = usePolling(readRuns, { active: activeTab === 1 && runs.some((r) => isRunLive(r.status)) });

  useEffect(() => {
    if (activeTab === 1) {
      fetchRunsData();
    }
  }, [activeTab, fetchRunsData]);

  const handlePageChange = (_: unknown, newPage: number) => {
    fetchModels({ ...currentParams(), page: newPage + 1 });
  };

  const handleRowsPerPageChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    fetchModels({ ...currentParams(), page: 1, pageSize: parseInt(event.target.value, 10) });
  };

  const handleView = (id: string) => {
    navigate(`/semantic-models/${id}`);
  };

  const handleExport = async (model: SemanticModel) => {
    try {
      const yaml = await exportYaml(model.id);

      // Create a blob and download it
      const blob = new Blob([yaml], { type: 'text/yaml' });
      const url = window.URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `${model.name.replace(/[^a-z0-9]/gi, '_').toLowerCase()}.yaml`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.URL.revokeObjectURL(url);

      setSnackbar({ open: true, message: 'YAML exported successfully', severity: 'success' });
    } catch (err) {
      setSnackbar({
        open: true,
        message: err instanceof Error ? err.message : 'Failed to export YAML',
        severity: 'error',
      });
    }
  };

  const { askToDelete, dialog: inUseDialog } = useDeleteSemanticModel({
    canOpenOntologies: hasPermission('ontologies:read'),
    onStarted: (deleting) => {
      replaceModel(deleting);
      setSnackbar({ open: true, message: `Deleting “${deleting.name}”. You can leave this page.`, severity: 'info' });
      // Newer than a refresh that was on its way and still shows it as it was.
      refreshQuietly();
    },
    onError: (message, outOfDate) => {
      setSnackbar({ open: true, message, severity: 'error' });
      if (outOfDate) refreshQuietly();
    },
  });

  // Its name, tables and context come back as a draft of the wizard (#1340)
  const retryRun = (runId: string) => navigate('/semantic-models/new', { state: fromRunState(runId) });

  /** A run opens its report: on its model's Run report tab, or on the run page (live progress, or a run that saved no model). */
  const openRun = (run: SemanticModelRun) => {
    if (run.status === 'completed' && run.semanticModelId) {
      navigate(`/semantic-models/${run.semanticModelId}/run-report?run=${run.id}`);
    } else {
      navigate(`/semantic-models/runs/${run.id}`);
    }
  };

  const handleDeleteRun = async (run: SemanticModelRun) => {
    const ok = await confirm({
      title: 'Delete this run?',
      body: `The run on “${connectionsOf(run)}” will be deleted. This cannot be undone.`,
      confirmLabel: 'Delete',
      destructive: true,
    });
    if (!ok) return;
    try {
      await deleteSemanticModelRun(run.id);
      setSnackbar({ open: true, message: 'Run deleted successfully', severity: 'success' });
      fetchRunsData();
    } catch (err) {
      setSnackbar({
        open: true,
        message: err instanceof Error ? err.message : 'Failed to delete run',
        severity: 'error',
      });
    }
  };

  // ---- Models ----

  const runStatus = (run: SemanticModelRun, fullWidth = false) => <JobStatusCompact {...runJobStatus(run, runName(run))} fullWidth={fullWidth} />;

  const seeProgress = (run: SemanticModelRun) => (
    <Button size="small" onClick={() => navigate(`/semantic-models/runs/${run.id}`)} aria-label={`See progress of ${runName(run)}`} sx={SEE_PROGRESS_SX}>
      See progress
    </Button>
  );

  const modelActions = ({ model, run }: ModelRow) => model && isModelDeleting(model) ? (
    <Button component={RouterLink} to={`/semantic-models/${model.id}`} size="small" aria-label={`See progress of ${model.name}`} sx={SEE_PROGRESS_SX}>
      See progress
    </Button>
  ) : (
    // In the table the link stands above the icons: the status of a live row takes the width.
    <Box sx={{ display: 'flex', gap: 0.5, justifyContent: 'flex-end', alignItems: { xs: 'center', md: 'flex-end' }, flexDirection: { xs: 'row', md: 'column' } }}>
      {run && seeProgress(run)}
      {model && <Box sx={{ display: 'flex', gap: 0.5, '& .MuiIconButton-root': { minWidth: { xs: 44, md: 0 }, minHeight: { xs: 44, md: 0 } } }}>{modelIcons(model)}</Box>}
    </Box>
  );

  const modelIcons = (model: SemanticModel) => (
    <>
      <Tooltip title="View details">
        <IconButton size="small" aria-label={`View ${model.name}`} onClick={() => handleView(model.id)}>
          <VisibilityIcon />
        </IconButton>
      </Tooltip>
      {model.status === 'ready' && (
        <Tooltip title="Export YAML">
          <IconButton size="small" aria-label={`Export ${model.name} as YAML`} onClick={() => handleExport(model)}>
            <DownloadIcon />
          </IconButton>
        </Tooltip>
      )}
      {rightsOn(model).canShare && (
        <Tooltip title="Share model">
          <IconButton size="small" aria-label={`Share ${model.name}`} onClick={() => setSharing(model)}>
            <ShareIcon />
          </IconButton>
        </Tooltip>
      )}
      {rightsOn(model).canDelete && (
        <Tooltip title="Delete model">
          <IconButton size="small" aria-label={`Delete ${model.name}`} onClick={() => void askToDelete(model)} color="error">
            <DeleteIcon />
          </IconButton>
        </Tooltip>
      )}
    </>
  );

  const modelName = ({ model, run }: ModelRow) => {
    const by = !model && run.progress?.startedBy?.name;
    const under = model ? model.description : by && `Started by ${by}`;
    return (
      // A name breaks anywhere: without a width of its own it gives way to every other column.
      <Box sx={{ minWidth: 170 }}>
        <Typography variant="body2" sx={{ fontWeight: 500, overflowWrap: 'anywhere' }}>
          {model ? model.name : runName(run)}
        </Typography>
        {under && (
          <Typography variant="caption" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
            {under}
          </Typography>
        )}
      </Box>
    );
  };

  /** Text that wraps between words, within a readable width. */
  const wrapped = (minWidth: number, text: React.ReactNode) => <Box sx={{ whiteSpace: 'normal', minWidth }}>{text}</Box>;
  const connectionCell = ({ model, run }: ModelRow) =>
    wrapped(110, model ? <ModelConnectionNames model={model} /> : connectionsOf(run));
  /** The connection of a run that has no model yet names its database already. */
  const databaseCell = ({ model }: ModelRow) => (!model ? '-' : severalSources(model.sources) ? wrapped(90, <ModelDatabaseNames model={model} />) : <ModelDatabaseNames model={model} />);

  const modelStatus = ({ model, run }: ModelRow, fullWidth = false) =>
    run ? runStatus(run, fullWidth) : model && <JobStatusCompact {...modelJobStatus(model)} fullWidth={fullWidth} />;

  const modelColumns: Column<ModelRow>[] = [
    { key: 'name', header: 'Name', render: modelName },
    { key: 'connection', header: 'Connection', render: connectionCell },
    { key: 'database', header: 'Database', hideBelow: 'xl', render: databaseCell },
    { key: 'status', header: 'Status', render: (r) => modelStatus(r) },
    { key: 'owner', header: 'Owner', render: ({ model }) => <OwnerName access={model?.access} /> },
    { key: 'access', header: 'Access', render: ({ model }) => <AccessChip access={model?.access} /> },
    { key: 'tables', header: 'Tables', align: 'right', hideBelow: 'xl', render: ({ model, run }) => (model ? model.tableCount : tablesOfRun(run)) },
    { key: 'fields', header: 'Fields', align: 'right', hideBelow: 'xl', render: ({ model }) => (model ? model.fieldCount : '-') },
    { key: 'updated', header: 'Updated', hideBelow: 'lg', render: ({ model, run }) => wrapped(90, <RelativeTime value={model ? model.updatedAt : run.createdAt} />) },
    { key: 'actions', header: 'Actions', align: 'right', render: modelActions },
  ];

  const modelCard = (row: ModelRow) => {
    const { model, run } = row;
    // A bar takes the width of the card, a chip alone does not
    const wide = Boolean(run || model?.deletion);
    const facts = model ? (
      <>
        {model.tableCount} tables · {model.fieldCount} fields · <RelativeTime value={model.updatedAt} prefix="Updated" />
      </>
    ) : (
      <>
        {tablesOfRun(run)} tables · <RelativeTime value={run.createdAt} prefix="Started" />
      </>
    );
    return (
      <Card variant="outlined">
        <CardContent sx={{ p: 2, '&:last-child': { pb: 2 } }}>
          <Stack direction="row" spacing={1} sx={{ alignItems: 'flex-start' }}>
            <Box sx={{ flexGrow: 1, minWidth: 0 }}>{modelName(row)}</Box>
            {!wide && modelStatus(row)}
          </Stack>
          {wide && <Box sx={{ mt: 1.5 }}>{modelStatus(row, true)}</Box>}
          <Typography variant="body2" color="text.secondary" sx={{ mt: 1, overflowWrap: 'anywhere' }}>
            {!model ? (
              connectionsOf(run)
            ) : severalSources(model.sources) ? (
              <ModelConnectionNames model={model} />
            ) : (
              [model.connection?.name, model.databaseName].filter(Boolean).join(' · ') || '-'
            )}
          </Typography>
          {model?.access && (
            <Stack direction="row" spacing={1} sx={{ mt: 1, alignItems: 'center' }}>
              <AccessChip access={model.access} />
              <Typography variant="body2" color="text.secondary" component="span" sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                <OwnerName access={model.access} />
              </Typography>
            </Stack>
          )}
          <Stack direction="row" spacing={1} useFlexGap sx={{ mt: 1, alignItems: 'center', flexWrap: 'wrap' }}>
            <Typography variant="caption" color="text.secondary" sx={{ flexGrow: 1 }}>
              {facts}
            </Typography>
            {modelActions(row)}
          </Stack>
        </CardContent>
      </Card>
    );
  };

  // ---- Runs ----

  // A run of an existing model is started again on that model
  const isRetryable = (run: SemanticModelRun) => ['failed', 'cancelled'].includes(run.status) && !run.semanticModelId;

  const runActions = (run: SemanticModelRun) => (
    <Box sx={{ display: 'flex', gap: 0.5, justifyContent: 'flex-end' }}>
      {isRunLive(run.status) ? (
        seeProgress(run)
      ) : (
        <Tooltip title="Open the run report">
          <IconButton size="small" aria-label="Open the run report" onClick={() => openRun(run)}>
            <VisibilityIcon />
          </IconButton>
        </Tooltip>
      )}
      {isRetryable(run) && canGenerate && (
        <Tooltip title="Retry">
          <IconButton size="small" aria-label="Retry run" onClick={() => retryRun(run.id)}>
            <ReplayIcon />
          </IconButton>
        </Tooltip>
      )}
      {isRetryable(run) && canDelete && (
        <Tooltip title="Delete run">
          <IconButton size="small" aria-label="Delete run" onClick={() => handleDeleteRun(run)} color="error">
            <DeleteIcon />
          </IconButton>
        </Tooltip>
      )}
    </Box>
  );

  /** Why it failed: the sentence of its code; the stored message is all an old run has. */
  const runErrorOf = (run: SemanticModelRun): string | null => (run.status === 'failed' && run.progress?.errorCode ? runErrorText(run.progress.errorCode, canOpenProviders) : run.errorMessage);

  const runError = (run: SemanticModelRun) => {
    const error = runErrorOf(run);
    return error ? (
      <Tooltip title={error}>
        <Typography variant="caption" color="error" noWrap sx={{ maxWidth: 200, display: 'block' }}>
          {error}
        </Typography>
      </Tooltip>
    ) : (
      '-'
    );
  };

  const runColumns: Column<SemanticModelRun>[] = [
    { key: 'connections', header: 'Connections', render: (r) => <Box sx={{ whiteSpace: 'normal', overflowWrap: 'anywhere' }}>{connectionsOf(r)}</Box> },
    { key: 'tables', header: 'Tables', align: 'right', render: (r) => tablesOfRun(r) },
    { key: 'status', header: 'Status', render: (r) => runStatus(r) },
    { key: 'error', header: 'Error', render: runError },
    { key: 'created', header: 'Created', render: (r) => <RelativeTime value={r.createdAt} interactive={false} /> },
    { key: 'actions', header: 'Actions', align: 'right', render: runActions },
  ];

  const runCard = (run: SemanticModelRun) => (
    <Card variant="outlined">
      <CardContent sx={{ p: 2, '&:last-child': { pb: 2 } }}>
        <Stack direction="row" spacing={1} sx={{ alignItems: 'flex-start' }}>
          <Typography variant="body2" sx={{ fontWeight: 500, flexGrow: 1, minWidth: 0, overflowWrap: 'anywhere' }}>
            {connectionsOf(run)}
          </Typography>
          {!isRunLive(run.status) && runStatus(run)}
        </Stack>
        {isRunLive(run.status) && <Box sx={{ mt: 1 }}>{runStatus(run, true)}</Box>}
        {runErrorOf(run) && (
          <Typography variant="caption" color="error" sx={{ display: 'block', mt: 0.5, overflowWrap: 'anywhere' }}>
            {runErrorOf(run)}
          </Typography>
        )}
        <Stack direction="row" spacing={1} sx={{ mt: 1, alignItems: 'center' }}>
          <Typography variant="caption" color="text.secondary" sx={{ flexGrow: 1 }}>
            {tablesOfRun(run)} tables · <RelativeTime value={run.createdAt} />
          </Typography>
          {runActions(run)}
        </Stack>
      </CardContent>
    </Card>
  );

  const filtered = Boolean(search || statusFilter || ownership);
  // A run that has no model yet comes first, where the filters let a model that is being generated through
  const starting = page === 1 && !ownership && (!statusFilter || statusFilter === 'generating') ? liveRuns.filter((r) => !r.semanticModelId && runName(r).toLowerCase().includes(search.trim().toLowerCase())) : [];
  const rows: ModelRow[] = [
    ...starting.map((run) => ({ model: null, run })),
    // A model that is being deleted shows that, whatever the last read of the runs said
    ...models.map((model) => ({ model, run: (!isModelDeleting(model) && liveRuns.find((r) => r.semanticModelId === model.id)) || null })),
  ];
  const showSkeleton = !firstLoadDone && !error;
  const modelsEmpty = firstLoadDone && !isLoading && rows.length === 0;
  const runsEmpty = runsLoaded && !runsLoading && runs.length === 0;

  const fromFile: PageAction = { key: 'from-file', label: 'From a file', Icon: FileIcon, onClick: excel.openImport, hidden: !canImport };

  return (
    <PageContainer width="wide">
      <PageHeader
        title="Semantic Models"
        subtitle={flowSubtitle(FLOW.semanticModel)}
        actions={[fromFile]}
        primary={{
          key: 'new',
          label: 'New semantic model',
          Icon: AddIcon,
          onClick: () => navigate('/semantic-models/new'),
          hidden: !canGenerate,
        }}
      />

      {excel.status}
      {fileImport.status}

      <Tabs value={activeTab} onChange={(_, v) => setActiveTab(v)} sx={{ mb: 2, borderBottom: 1, borderColor: 'divider' }}>
        <Tab label="Models" />
        <Tab label="Runs" />
      </Tabs>

      {activeTab === 0 && (
        <Box>
          <Stack
            direction={{ xs: 'column', sm: 'row' }}
            spacing={1.5}
            useFlexGap
            sx={{ mb: 2, alignItems: { sm: 'center' }, flexWrap: 'wrap' }}
            role="search"
            aria-label="Find semantic models"
          >
            <TextField
              label="Search"
              variant="outlined"
              size="small"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search by name or description"
              sx={{ width: { xs: '100%', sm: 300 } }}
            />
            <FormControl size="small" sx={{ width: { xs: '100%', sm: 180 } }}>
              <InputLabel>Status</InputLabel>
              <Select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} label="Status">
                <MenuItem value="">All</MenuItem>
                {STATUS_OPTIONS.map((status) => (
                  <MenuItem key={status} value={status}>
                    {statusLabel(status)}
                  </MenuItem>
                ))}
              </Select>
            </FormControl>
            <OwnershipFilter value={ownership} onChange={setOwnership} />
          </Stack>
          <OwnershipCut truncated={truncated} />

          <ErrorBanner error={error} onRetry={() => fetchModels(currentParams())} />
          {(modelsFailing || liveFailing) && <ConnectionNotice>This does not stop what runs. {CATCHES_UP}</ConnectionNotice>}

          {showSkeleton && <ListSkeleton rows={5} />}

          {modelsEmpty && !filtered && (
            <EmptyState
              Icon={AccountTreeIcon}
              title="No semantic models found"
              body={`${flowSubtitle(FLOW.semanticModel)} ${FLOW.semanticModel.next}`}
              action={{
                key: 'new',
                label: 'New semantic model',
                Icon: AddIcon,
                onClick: () => navigate('/semantic-models/new'),
                hidden: !canGenerate,
              }}
              secondary={fromFile}
            />
          )}

          {modelsEmpty && filtered && (
            <EmptyState
              title="No semantic models found matching your filters"
              body="Try another search, status or owner."
              action={{
                key: 'clear',
                label: 'Clear filters',
                onClick: () => {
                  setSearch('');
                  setStatusFilter('');
                  setOwnership('');
                },
              }}
            />
          )}

          {rows.length > 0 && (
            <Box sx={{ opacity: isLoading ? 0.6 : 1, transition: 'opacity 120ms' }} aria-busy={isLoading}>
              <ResponsiveList
                aria-label="Semantic models"
                items={rows}
                columns={modelColumns}
                getKey={rowKey}
                getLabel={({ model, run }) => (model ? model.name : runName(run))}
                isHighlighted={({ model }) => model !== null && isModelDeleting(model)}
                renderCard={modelCard}
                footer={
                  <TablePagination
                    component="div"
                    count={total}
                    page={page - 1}
                    onPageChange={handlePageChange}
                    rowsPerPage={pageSize}
                    onRowsPerPageChange={handleRowsPerPageChange}
                    rowsPerPageOptions={[10, 20, 50]}
                  />
                }
              />
            </Box>
          )}
        </Box>
      )}

      {activeTab === 1 && (
        <Box>
          <Stack direction="row" spacing={1.5} sx={{ mb: 2 }} role="search" aria-label="Filter runs">
            <FormControl size="small" sx={{ width: { xs: '100%', sm: 180 } }}>
              <InputLabel>Status</InputLabel>
              <Select value={runsStatusFilter} onChange={(e) => setRunsStatusFilter(e.target.value)} label="Status">
                <MenuItem value="">All</MenuItem>
                {RUN_STATUS_OPTIONS.map(([status, label]) => (
                  <MenuItem key={status} value={status}>
                    {label}
                  </MenuItem>
                ))}
              </Select>
            </FormControl>
          </Stack>

          {runsFailing && <ConnectionNotice>This does not stop what runs. {CATCHES_UP}</ConnectionNotice>}

          {!runsLoaded && <ListSkeleton rows={5} />}

          {runsEmpty && (
            <EmptyState
              title={runsStatusFilter ? 'No runs found matching your filter' : 'No runs found'}
              body={runsStatusFilter ? 'Try another status.' : 'Each semantic model generation is recorded here as a run.'}
              action={
                runsStatusFilter
                  ? { key: 'clear', label: 'Clear filter', onClick: () => setRunsStatusFilter('') }
                  : undefined
              }
            />
          )}

          {runs.length > 0 && (
            <Box sx={{ opacity: runsLoading ? 0.6 : 1, transition: 'opacity 120ms' }} aria-busy={runsLoading}>
              <ResponsiveList
                aria-label="Semantic model runs"
                items={runs}
                columns={runColumns}
                getKey={(r) => r.id}
                onRowClick={openRun}
                renderCard={runCard}
                footer={
                  <TablePagination
                    component="div"
                    count={runsTotal}
                    page={runsPage - 1}
                    onPageChange={(_, newPage) => setRunsPage(newPage + 1)}
                    rowsPerPage={runsPageSize}
                    onRowsPerPageChange={(e) => {
                      setRunsPageSize(parseInt(e.target.value, 10));
                      setRunsPage(1);
                    }}
                    rowsPerPageOptions={[10, 20, 50]}
                  />
                }
              />
            </Box>
          )}
        </Box>
      )}

      {sharing && (
        <ShareDialog
          type="semantic_model"
          id={sharing.id}
          name={sharing.name}
          onClose={() => setSharing(null)}
          onChanged={(shared) => sharing.access && replaceModel({ ...sharing, access: { ...sharing.access, shared } })}
        />
      )}
      {excel.dialog}
      {fileImport.dialog}
      {inUseDialog}

      <Snackbar
        open={snackbar.open}
        autoHideDuration={6000}
        onClose={() => setSnackbar({ ...snackbar, open: false })}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
      >
        <Alert onClose={() => setSnackbar({ ...snackbar, open: false })} severity={snackbar.severity} sx={{ width: '100%' }}>
          {snackbar.message}
        </Alert>
      </Snackbar>
    </PageContainer>
  );
}
