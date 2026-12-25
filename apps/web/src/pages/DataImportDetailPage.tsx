import { useState, useEffect, useCallback, useRef } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import {
  Typography,
  Box,
  Paper,
  Tabs,
  Tab,
  Chip,
  Alert,
  Snackbar,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Grid,
} from '@mui/material';
import {
  PlayArrow as RunIcon,
  Delete as DeleteIcon,
} from '@mui/icons-material';
import { DataImportStatusChip } from '../components/data-imports/DataImportStatusChip';
import { ImportRunPanel } from '../components/data-imports/ImportRunPanel';
import { liveImportRun, useDataImportRun } from '../hooks/useDataImportRun';
import { usePolling } from '../hooks/usePolling';
import { usePermissions } from '../hooks/usePermissions';
import {
  getDataImport,
  getDataImportRuns,
  deleteDataImport,
} from '../services/api';
import type { DataImport, DataImportRun } from '../types';
import { CATCHES_UP, CardSkeleton, ConnectionNotice, ErrorBanner, PageContainer, PageHeader, useConfirm } from '../ui';

const BACK = { to: '/data-imports', label: 'Data imports' };

function formatBytes(bytes: number | null | undefined): string {
  if (bytes == null) return '-';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export default function DataImportDetailPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { hasPermission } = usePermissions();
  const canWrite = hasPermission('data_imports:write');
  const canDelete = hasPermission('data_imports:delete');

  const [dataImport, setDataImport] = useState<DataImport | null>(null);
  /** The newest run, null when there is none; undefined when it could not be read. */
  const [lastRun, setLastRun] = useState<DataImportRun | null | undefined>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [activeTab, setActiveTab] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const confirm = useConfirm();

  const [snackbar, setSnackbar] = useState<{
    open: boolean;
    message: string;
    severity: 'success' | 'error';
  }>({ open: false, message: '', severity: 'success' });

  const onEnded = useRef<() => void>();
  const runHook = useDataImportRun({ canStart: canWrite, onEnded: () => onEnded.current?.() });
  const { follow, isLive } = runHook;

  /** Reads the import and follows its live run, whoever started it. Rejects when either could not be read. */
  const refresh = useCallback(async () => {
    if (!id) return;
    setDataImport(await getDataImport(id));
    try {
      const { items } = await getDataImportRuns(id);
      setLastRun(items[0] ?? null);
      const live = liveImportRun(items);
      if (live) follow(live);
    } catch (err) {
      setLastRun(undefined);
      throw err;
    }
  }, [id, follow]);

  const fetchImport = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      await refresh();
    } catch (err) {
      // Shown when there is no import; runs that could not be read are asked for again below
      setError(err instanceof Error ? err.message : 'Failed to load import');
    } finally {
      setIsLoading(false);
    }
  }, [refresh]);

  /** The end of a run could not be read yet. */
  const [stale, setStale] = useState(false);
  onEnded.current = () => {
    setStale(true);
    refresh().then(
      () => setStale(false),
      () => undefined,
    );
  };

  // "Importing" with no live run: one is about to appear, or a cancelled one is still stopping
  const waiting = dataImport?.status === 'importing' || lastRun === undefined || stale;
  const { failing } = usePolling(
    async () => {
      await refresh();
      setStale(false);
    },
    { active: dataImport !== null && !isLive && waiting },
  );

  useEffect(() => {
    fetchImport();
  }, [fetchImport]);

  const handleStartRun = async () => {
    if (!id) return;
    try {
      await runHook.start(id);
      setSnackbar({ open: true, message: 'Import run started', severity: 'success' });
    } catch (err) {
      setSnackbar({
        open: true,
        message: err instanceof Error ? err.message : 'Failed to start run',
        severity: 'error',
      });
    }
  };

  const handleDeleteImport = async () => {
    if (!id || !dataImport) return;
    const ok = await confirm({
      title: 'Delete Import',
      body: `Are you sure you want to delete "${dataImport.name}"? This will remove all associated data and runs. This action cannot be undone.`,
      confirmLabel: 'Delete',
      destructive: true,
    });
    if (!ok) return;
    try {
      await deleteDataImport(id);
      navigate('/data-imports');
    } catch (err) {
      setSnackbar({
        open: true,
        message: err instanceof Error ? err.message : 'Failed to delete import',
        severity: 'error',
      });
    }
  };

  if (isLoading) {
    return (
      <PageContainer width="wide">
        <PageHeader title="Data import" back={BACK} />
        <CardSkeleton rows={2} />
      </PageContainer>
    );
  }

  if (!dataImport) {
    return (
      <PageContainer width="wide">
        <PageHeader title="Data import" back={BACK} />
        <ErrorBanner error={error || 'Import not found'} onRetry={fetchImport} />
      </PageContainer>
    );
  }

  const canRunImport = ['draft', 'pending', 'failed', 'partial', 'ready'].includes(dataImport.status);
  const isActiveImport = dataImport.status === 'importing';

  return (
    <PageContainer width="wide">
      <PageHeader
        title={dataImport.name}
        back={BACK}
        primary={{
          key: 'run',
          label: 'Run Import',
          Icon: RunIcon,
          onClick: handleStartRun,
          hidden: !(canWrite && canRunImport && !isActiveImport && !isLive),
        }}
        actions={[
          {
            key: 'delete',
            label: 'Delete',
            Icon: DeleteIcon,
            color: 'error',
            onClick: handleDeleteImport,
            disabled: isActiveImport || isLive,
            hidden: !canDelete,
          },
        ]}
      >
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
          <DataImportStatusChip status={dataImport.status} />
          <Chip
            label={dataImport.sourceFileType.toUpperCase()}
            size="small"
            variant="outlined"
          />
          <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
            {dataImport.sourceFileName}
          </Typography>
        </Box>
      </PageHeader>

      {/* Stats row */}
      <Grid container spacing={2} sx={{ mb: 3 }}>
        <Grid item xs={6} sm={3}>
          <Paper variant="outlined" sx={{ p: 2, textAlign: 'center' }}>
            <Typography variant="h5">
              {dataImport.totalRowCount != null
                ? dataImport.totalRowCount.toLocaleString()
                : '-'}
            </Typography>
            <Typography variant="body2" color="text.secondary">
              Total Rows
            </Typography>
          </Paper>
        </Grid>
        <Grid item xs={6} sm={3}>
          <Paper variant="outlined" sx={{ p: 2, textAlign: 'center' }}>
            <Typography variant="h5">
              {dataImport.outputTables != null ? dataImport.outputTables.length : '-'}
            </Typography>
            <Typography variant="body2" color="text.secondary">
              Output Tables
            </Typography>
          </Paper>
        </Grid>
        <Grid item xs={6} sm={3}>
          <Paper variant="outlined" sx={{ p: 2, textAlign: 'center' }}>
            <Typography variant="h5">{formatBytes(dataImport.sourceFileSizeBytes)}</Typography>
            <Typography variant="body2" color="text.secondary">
              Source Size
            </Typography>
          </Paper>
        </Grid>
        <Grid item xs={6} sm={3}>
          <Paper variant="outlined" sx={{ p: 2, textAlign: 'center' }}>
            <Typography variant="h5">{formatBytes(dataImport.totalSizeBytes)}</Typography>
            <Typography variant="body2" color="text.secondary">
              Output Size
            </Typography>
          </Paper>
        </Grid>
      </Grid>

      {failing && <ConnectionNotice>This does not stop an import. {CATCHES_UP}</ConnectionNotice>}

      {/* The run followed in this page view, with how it ended */}
      {runHook.run && (
        <Paper sx={{ p: { xs: 2, sm: 3 }, mb: 3 }}>
          <ImportRunPanel following={runHook} canWrite={canWrite} onTryAgain={() => void handleStartRun()} />
        </Paper>
      )}

      {/* How the last run ended, before this page view */}
      {!runHook.run && lastRun?.status === 'cancelled' && (
        <Alert severity="info" sx={{ mb: 2 }}>
          The import was cancelled.
        </Alert>
      )}
      {!runHook.run && dataImport.status === 'failed' && lastRun?.status !== 'cancelled' && (
        <ErrorBanner
          error={`Import failed: ${dataImport.errorMessage || 'none of the tables could be imported.'}`}
          onRetry={canWrite ? () => void handleStartRun() : undefined}
          retryLabel="Try again"
        />
      )}

      {/* Tabs */}
      <Tabs
        value={activeTab}
        onChange={(_, v) => setActiveTab(v)}
        variant="scrollable"
        allowScrollButtonsMobile
        sx={{ mb: 2 }}
      >
        <Tab label="Tables" />
        <Tab label="Config" />
      </Tabs>

      <Paper>
        {/* Tab 0: Output Tables */}
        {activeTab === 0 && (
          <>
            {!dataImport.outputTables || dataImport.outputTables.length === 0 ? (
              <Box sx={{ p: 4, textAlign: 'center' }}>
                <Typography color="text.secondary">
                  {['draft', 'pending', 'importing'].includes(dataImport.status)
                    ? 'Output tables will appear here after the import completes.'
                    : 'No output tables found.'}
                </Typography>
              </Box>
            ) : (
              <TableContainer>
                <Table>
                  <TableHead>
                    <TableRow>
                      <TableCell>Table Name</TableCell>
                      <TableCell align="right">Rows</TableCell>
                      <TableCell align="right">Columns</TableCell>
                      <TableCell align="right">Size</TableCell>
                      <TableCell>Output Path</TableCell>
                      <TableCell>Columns</TableCell>
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {dataImport.outputTables.map((table, idx) => (
                      <TableRow key={idx} hover>
                        <TableCell>
                          <Typography variant="body2" fontWeight="medium">
                            {table.tableName}
                          </Typography>
                        </TableCell>
                        <TableCell align="right">
                          {table.rowCount.toLocaleString()}
                        </TableCell>
                        <TableCell align="right">{table.columnCount}</TableCell>
                        <TableCell align="right">
                          {formatBytes(table.outputSizeBytes)}
                        </TableCell>
                        <TableCell>
                          <Typography
                            variant="caption"
                            color="text.secondary"
                            sx={{ fontFamily: 'monospace', wordBreak: 'break-all' }}
                          >
                            {table.outputPath}
                          </Typography>
                        </TableCell>
                        <TableCell>
                          <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5 }}>
                            {table.columns.slice(0, 5).map((col, colIdx) => (
                              <Chip
                                key={colIdx}
                                label={`${col.name}: ${col.type}`}
                                size="small"
                                variant="outlined"
                                sx={{ fontFamily: 'monospace', fontSize: '0.65rem' }}
                              />
                            ))}
                            {table.columns.length > 5 && (
                              <Chip
                                label={`+${table.columns.length - 5} more`}
                                size="small"
                                variant="outlined"
                              />
                            )}
                          </Box>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </TableContainer>
            )}
          </>
        )}

        {/* Tab 1: Config */}
        {activeTab === 1 && (
          <Box sx={{ p: 3 }}>
            {!dataImport.config ? (
              <Typography color="text.secondary">No configuration saved.</Typography>
            ) : (
              <>
                <Typography variant="subtitle2" gutterBottom>
                  Import Configuration
                </Typography>
                {/* CSV config display */}
                {dataImport.config.delimiter != null && (
                  <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1, mb: 2 }}>
                    <Typography variant="body2">
                      <strong>Delimiter:</strong>{' '}
                      {dataImport.config.delimiter === '\t'
                        ? 'Tab'
                        : dataImport.config.delimiter === ','
                          ? 'Comma'
                          : dataImport.config.delimiter === ';'
                            ? 'Semicolon'
                            : dataImport.config.delimiter === '|'
                              ? 'Pipe'
                              : `"${dataImport.config.delimiter}"`}
                    </Typography>
                    <Typography variant="body2">
                      <strong>Has Header:</strong>{' '}
                      {dataImport.config.hasHeader ? 'Yes' : 'No'}
                    </Typography>
                    {dataImport.config.encoding && (
                      <Typography variant="body2">
                        <strong>Encoding:</strong> {dataImport.config.encoding}
                      </Typography>
                    )}
                  </Box>
                )}
                {/* Excel sheet config display */}
                {dataImport.config.sheets && dataImport.config.sheets.length > 0 && (
                  <Box>
                    <Typography variant="body2" sx={{ mb: 1 }}>
                      <strong>Sheets ({dataImport.config.sheets.length}):</strong>
                    </Typography>
                    {dataImport.config.sheets.map((sheet, idx) => (
                      <Box
                        key={idx}
                        sx={{
                          mb: 1,
                          p: 1.5,
                          bgcolor: 'action.hover',
                          borderRadius: 1,
                        }}
                      >
                        <Typography variant="body2" fontWeight="medium">
                          {sheet.sheetName}
                        </Typography>
                        <Typography variant="caption" color="text.secondary">
                          Header: {sheet.hasHeader !== false ? 'Yes' : 'No'}
                          {sheet.range &&
                            ` | Range: rows ${sheet.range.startRow}${sheet.range.endRow ? `–${sheet.range.endRow}` : '+'}, cols ${sheet.range.startCol}${sheet.range.endCol ? `–${sheet.range.endCol}` : '+'}`}
                        </Typography>
                      </Box>
                    ))}
                  </Box>
                )}
              </>
            )}
          </Box>
        )}
      </Paper>

      <Snackbar
      open={snackbar.open}
      autoHideDuration={6000}
      onClose={() => setSnackbar({ ...snackbar, open: false })}
      anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
      >
      <Alert
        onClose={() => setSnackbar({ ...snackbar, open: false })}
        severity={snackbar.severity}
        sx={{ width: '100%' }}
      >
        {snackbar.message}
      </Alert>
      </Snackbar>
    </PageContainer>
  );
}
