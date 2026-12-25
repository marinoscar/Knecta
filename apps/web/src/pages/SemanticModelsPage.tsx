import { useState, useEffect, useCallback, useRef } from 'react';
import { Link as RouterLink, useLocation, useNavigate } from 'react-router-dom';
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  CircularProgress,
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
} from '@mui/icons-material';
import { useSemanticModels } from '../hooks/useSemanticModels';
import { useDeleteSemanticModel } from '../hooks/useDeleteSemanticModel';
import { useFinishedDeletions } from '../hooks/useFinishedDeletions';
import { POLL_MS, usePolling } from '../hooks/usePolling';
import { usePermissions } from '../hooks/usePermissions';
import { listAllRuns, deleteSemanticModelRun, getSemanticModel, getSemanticModelRun } from '../services/api';
import { ModelConnectionNames, ModelDatabaseNames } from '../components/semantic-models/ModelSourcesLine';
import { isModelDeleting, isModelDeletionRunning, isModelDeletionStopped, modelJobStatus, modelsDeletedText } from '../components/semantic-models/deletion/deletionText';
import { STOPPED_DELETION_POLL_MS } from '../components/ontologies/deletion/deletionText';
import { severalSources } from '../components/semantic-models/modelSources';
import { needsNames, runSourcesText, sourcesOfRun, tablesOfRun } from '../components/semantic-models/runs/runSources';
import { useConnectionNames } from '../components/semantic-models/runs/useConnectionNames';
import { isRunLive, retryRunState } from '../services/semanticModelRuns';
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
  StatusChip,
  statusLabel,
  useConfirm,
  type Column,
} from '../ui';

const STATUS_OPTIONS: SemanticModelStatus[] = ['draft', 'generating', 'ready', 'failed', 'deleting'];

const RUN_STATUS_OPTIONS = ['pending', 'planning', 'executing', 'completed', 'failed', 'cancelled'] as const;

export default function SemanticModelsPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const confirm = useConfirm();
  const {
    models,
    total,
    page,
    pageSize,
    isLoading,
    error,
    fetchModels,
    replaceModel,
    exportYaml,
  } = useSemanticModels();

  const { hasPermission } = usePermissions();
  const canGenerate = hasPermission('semantic_models:generate');
  const canDelete = hasPermission('semantic_models:delete');

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('');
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

  // Runs name their connections; an older API gave ids only, and the names are looked up
  const nameOf = useConnectionNames(activeTab === 1 && runs.some(needsNames));
  const connectionsOf = (run: SemanticModelRun) => runSourcesText(sourcesOfRun(run), nameOf);

  // The run whose Retry is reading it. The ref blocks a second press before the state renders.
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const retrying = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // The skeleton shows until the first load has finished; later loads dim the list instead.
  const sawLoading = useRef(false);
  const [firstLoadDone, setFirstLoadDone] = useState(false);
  useEffect(() => {
    if (isLoading) sawLoading.current = true;
    else if (sawLoading.current) setFirstLoadDone(true);
  }, [isLoading]);

  const currentParams = () => ({
    page,
    pageSize,
    search: search || undefined,
    status: statusFilter || undefined,
  });

  useEffect(() => {
    fetchModels({
      page,
      pageSize,
      search: search || undefined,
      status: statusFilter || undefined,
    });
  }, [page, pageSize, search, statusFilter, fetchModels]);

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
    if (pastTheEnd) void fetchModels({ page: page - 1, pageSize, search: search || undefined, status: statusFilter || undefined });
  }, [pastTheEnd, page, pageSize, search, statusFilter, fetchModels]);

  // While a model on this page is being deleted, the list is refreshed silently.
  // Slowly when all there is is a deletion that stopped: someone else may continue it.
  const deletionRuns = checkingDeletions || models.some(isModelDeletionRunning);
  const pollModels = () => fetchModels(currentParams(), { silent: true });
  const { failing: modelsFailing } = usePolling(pollModels, {
    active: deletionRuns || models.some(isModelDeletionStopped),
    intervalMs: deletionRuns ? POLL_MS : STOPPED_DELETION_POLL_MS,
  });
  /** Once, after a change; a failure keeps the list as it is. */
  const refreshQuietly = () => void pollModels().catch(() => undefined);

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
    setRuns(result.runs);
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

  // SMQ.14: Retry carries the model name and the context into the wizard. A list row has the
  // context only as one text, so the run is read first: its parts keep the attached files apart.
  const handleRetryRun = async (runId: string) => {
    if (retrying.current) return;
    retrying.current = true;
    setRetryingId(runId);
    try {
      const run = await getSemanticModelRun(runId);
      // The person may have left the page while the run was read.
      if (mounted.current) navigate('/semantic-models/new', { state: retryRunState(run) });
    } catch (err) {
      setSnackbar({
        open: true,
        message: err instanceof Error ? err.message : 'Failed to read the run',
        severity: 'error',
      });
    } finally {
      retrying.current = false;
      setRetryingId(null);
    }
  };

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

  const formatDate = (dateString: string) => {
    return new Date(dateString).toLocaleString();
  };

  // ---- Models ----

  const modelActions = (model: SemanticModel) => isModelDeleting(model) ? (
    <Button component={RouterLink} to={`/semantic-models/${model.id}`} size="small" aria-label={`See progress of ${model.name}`} sx={{ minHeight: { xs: 44, md: 0 }, minWidth: 0, px: { xs: 0.75, md: 0 }, whiteSpace: 'nowrap' }}>
      See progress
    </Button>
  ) : (
    <Box sx={{ display: 'flex', gap: 0.5, justifyContent: 'flex-end' }}>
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
      {canDelete && (
        <Tooltip title="Delete model">
          <IconButton size="small" aria-label={`Delete ${model.name}`} onClick={() => void askToDelete(model)} color="error">
            <DeleteIcon />
          </IconButton>
        </Tooltip>
      )}
    </Box>
  );

  const modelName = (model: SemanticModel) => (
    <Box sx={{ minWidth: 0 }}>
      <Typography variant="body2" sx={{ fontWeight: 500, overflowWrap: 'anywhere' }}>
        {model.name}
      </Typography>
      {model.description && (
        <Typography variant="caption" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
          {model.description}
        </Typography>
      )}
    </Box>
  );

  /** Several names wrap within a readable width; one name keeps its line. */
  const namesCell = (model: SemanticModel, minWidth: number, names: React.ReactNode) =>
    severalSources(model.sources) ? <Box sx={{ whiteSpace: 'normal', minWidth }}>{names}</Box> : names;

  const modelColumns: Column<SemanticModel>[] = [
    { key: 'name', header: 'Name', render: modelName },
    { key: 'connection', header: 'Connection', render: (m) => namesCell(m, 180, <ModelConnectionNames model={m} />) },
    { key: 'database', header: 'Database', render: (m) => namesCell(m, 120, <ModelDatabaseNames model={m} />) },
    { key: 'status', header: 'Status', render: (m) => <JobStatusCompact {...modelJobStatus(m)} /> },
    { key: 'tables', header: 'Tables', align: 'right', render: (m) => m.tableCount },
    { key: 'fields', header: 'Fields', align: 'right', render: (m) => m.fieldCount },
    { key: 'updated', header: 'Updated', hideBelow: 'lg', render: (m) => formatDate(m.updatedAt) },
    { key: 'actions', header: 'Actions', align: 'right', render: modelActions },
  ];

  const modelCard = (model: SemanticModel) => (
    <Card variant="outlined">
      <CardContent sx={{ p: 2, '&:last-child': { pb: 2 } }}>
        <Stack direction="row" spacing={1} sx={{ alignItems: 'flex-start' }}>
          <Box sx={{ flexGrow: 1, minWidth: 0 }}>{modelName(model)}</Box>
          {!model.deletion && <JobStatusCompact {...modelJobStatus(model)} />}
        </Stack>
        {model.deletion && (
          <Box sx={{ mt: 1.5 }}>
            <JobStatusCompact {...modelJobStatus(model)} fullWidth />
          </Box>
        )}
        <Typography variant="body2" color="text.secondary" sx={{ mt: 1, overflowWrap: 'anywhere' }}>
          {severalSources(model.sources) ? (
            <ModelConnectionNames model={model} />
          ) : (
            [model.connection?.name, model.databaseName].filter(Boolean).join(' · ') || '-'
          )}
        </Typography>
        <Stack direction="row" spacing={1} sx={{ mt: 1, alignItems: 'center' }}>
          <Typography variant="caption" color="text.secondary" sx={{ flexGrow: 1 }}>
            {model.tableCount} tables · {model.fieldCount} fields · Updated {formatDate(model.updatedAt)}
          </Typography>
          {modelActions(model)}
        </Stack>
      </CardContent>
    </Card>
  );

  // ---- Runs ----

  const isRetryable = (run: SemanticModelRun) => ['failed', 'cancelled'].includes(run.status);

  const runActions = (run: SemanticModelRun) => (
    <Box sx={{ display: 'flex', gap: 0.5, justifyContent: 'flex-end' }}>
      <Tooltip title={isRunLive(run.status) ? 'Follow progress' : 'Open the run report'}>
        <IconButton size="small" aria-label={isRunLive(run.status) ? 'Follow progress' : 'Open the run report'} onClick={() => openRun(run)}>
          <VisibilityIcon />
        </IconButton>
      </Tooltip>
      {isRetryable(run) && canGenerate && (
        <Tooltip title="Retry">
          {/* aria-disabled, not disabled: a disabled button lets the click through to the row, which opens the run, and loses focus. */}
          <IconButton
            size="small"
            aria-label="Retry run"
            aria-busy={retryingId === run.id}
            aria-disabled={retryingId !== null}
            onClick={() => handleRetryRun(run.id)}
            sx={{ '&[aria-disabled="true"]': { color: 'action.disabled', cursor: 'default' } }}
          >
            {retryingId === run.id ? <CircularProgress size={24} aria-hidden /> : <ReplayIcon />}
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

  const runError = (run: SemanticModelRun) =>
    run.errorMessage ? (
      <Tooltip title={run.errorMessage}>
        <Typography variant="caption" color="error" noWrap sx={{ maxWidth: 200, display: 'block' }}>
          {run.errorMessage}
        </Typography>
      </Tooltip>
    ) : (
      '-'
    );

  const runColumns: Column<SemanticModelRun>[] = [
    { key: 'connections', header: 'Connections', render: (r) => <Box sx={{ whiteSpace: 'normal', overflowWrap: 'anywhere' }}>{connectionsOf(r)}</Box> },
    { key: 'tables', header: 'Tables', align: 'right', render: (r) => tablesOfRun(r) },
    { key: 'status', header: 'Status', render: (r) => <StatusChip status={r.status} /> },
    { key: 'error', header: 'Error', render: runError },
    { key: 'created', header: 'Created', render: (r) => formatDate(r.createdAt) },
    { key: 'actions', header: 'Actions', align: 'right', render: runActions },
  ];

  const runCard = (run: SemanticModelRun) => (
    <Card variant="outlined">
      <CardContent sx={{ p: 2, '&:last-child': { pb: 2 } }}>
        <Stack direction="row" spacing={1} sx={{ alignItems: 'flex-start' }}>
          <Typography variant="body2" sx={{ fontWeight: 500, flexGrow: 1, minWidth: 0, overflowWrap: 'anywhere' }}>
            {connectionsOf(run)}
          </Typography>
          <StatusChip status={run.status} />
        </Stack>
        {run.errorMessage && (
          <Typography variant="caption" color="error" sx={{ display: 'block', mt: 0.5, overflowWrap: 'anywhere' }}>
            {run.errorMessage}
          </Typography>
        )}
        <Stack direction="row" spacing={1} sx={{ mt: 1, alignItems: 'center' }}>
          <Typography variant="caption" color="text.secondary" sx={{ flexGrow: 1 }}>
            {tablesOfRun(run)} tables · {formatDate(run.createdAt)}
          </Typography>
          {runActions(run)}
        </Stack>
      </CardContent>
    </Card>
  );

  const filtered = Boolean(search || statusFilter);
  const showSkeleton = !firstLoadDone && !error;
  const modelsEmpty = firstLoadDone && !isLoading && models.length === 0;
  const runsEmpty = runsLoaded && !runsLoading && runs.length === 0;

  return (
    <PageContainer width="wide">
      <PageHeader
        title="Semantic Models"
        subtitle="Generate and manage semantic models for natural language queries"
        primary={{
          key: 'new',
          label: 'New semantic model',
          Icon: AddIcon,
          onClick: () => navigate('/semantic-models/new'),
          hidden: !canGenerate,
        }}
      />

      <Tabs value={activeTab} onChange={(_, v) => setActiveTab(v)} sx={{ mb: 2, borderBottom: 1, borderColor: 'divider' }}>
        <Tab label="Models" />
        <Tab label="Runs" />
      </Tabs>

      {activeTab === 0 && (
        <Box>
          <Stack
            direction={{ xs: 'column', sm: 'row' }}
            spacing={1.5}
            sx={{ mb: 2, alignItems: { sm: 'center' } }}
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
          </Stack>

          <ErrorBanner error={error} onRetry={() => fetchModels(currentParams())} />
          {modelsFailing && <ConnectionNotice>This does not stop what runs. {CATCHES_UP}</ConnectionNotice>}

          {showSkeleton && <ListSkeleton rows={5} />}

          {modelsEmpty && !filtered && (
            <EmptyState
              Icon={AccountTreeIcon}
              title="No semantic models found"
              body="A semantic model describes your database so the Data Agent can answer questions about it."
              action={{
                key: 'new',
                label: 'New semantic model',
                Icon: AddIcon,
                onClick: () => navigate('/semantic-models/new'),
                hidden: !canGenerate,
              }}
            />
          )}

          {modelsEmpty && filtered && (
            <EmptyState
              title="No semantic models found matching your filters"
              body="Try another search or status."
              action={{
                key: 'clear',
                label: 'Clear filters',
                onClick: () => {
                  setSearch('');
                  setStatusFilter('');
                },
              }}
            />
          )}

          {models.length > 0 && (
            <Box sx={{ opacity: isLoading ? 0.6 : 1, transition: 'opacity 120ms' }} aria-busy={isLoading}>
              <ResponsiveList
                aria-label="Semantic models"
                items={models}
                columns={modelColumns}
                getKey={(m) => m.id}
                getLabel={(m) => m.name}
                isHighlighted={isModelDeleting}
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
                {RUN_STATUS_OPTIONS.map((key) => (
                  <MenuItem key={key} value={key}>
                    {statusLabel(key)}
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
