import { useState, useEffect, useCallback, useRef } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { ItemNotFound } from '../components/access/ItemNotFound';
import { hasErrorStatus } from '../services/errorCodes';
import {
  Typography,
  Box,
  Paper,
  Tabs,
  Tab,
  Chip,
  Alert,
  Snackbar,
  Card,
  CardContent,
  Grid,
} from '@mui/material';
import {
  PlayArrow as RunIcon,
  Delete as DeleteIcon,
} from '@mui/icons-material';
import { DataImportStatusChip } from '../components/data-imports/DataImportStatusChip';
import { ImportProgressCard } from '../components/data-imports/ImportProgressCard';
import { fileProblemText, importStartedText } from '../components/data-imports/importText';
import { useDataImportRun } from '../hooks/useDataImportRun';
import { usePolling } from '../hooks/usePolling';
import { usePermissions } from '../hooks/usePermissions';
import {
  getDataImport,
  getDataImportRuns,
  deleteDataImport,
} from '../services/api';
import type { DataImport, DataImportStatus, OutputTableInfo } from '../types';
import { CATCHES_UP, CardSkeleton, ConnectionNotice, ErrorBanner, PageContainer, PageHeader, ResponsiveList, useConfirm, type Column, useDisplayTimeZone } from '../ui';

const BACK = { to: '/data-imports', label: 'Data imports' };

/** Their last run says what went wrong. */
const ENDED_SHORT: DataImportStatus[] = ['failed', 'partial'];

function formatBytes(bytes: number | null | undefined): string {
  if (bytes == null) return '-';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Fields named before "+N more". */
const FIELDS_SHOWN = 5;

/** "monto (2), fecha (1)": the columns with values their type could not hold. */
const unfitColumns = (table: OutputTableInfo): string =>
  table.columns
    .filter((column) => column.unfitValues)
    .map((column) => `${column.name} (${column.unfitValues!.toLocaleString()})`)
    .join(', ');

const tableName = (table: OutputTableInfo) => (
  <>
    <Typography variant="body2" fontWeight="medium" sx={{ overflowWrap: 'anywhere' }}>
      {table.tableName}
    </Typography>
    {table.sheetName && (
      <Typography variant="caption" color="text.secondary" component="div" sx={{ overflowWrap: 'anywhere' }}>
        From sheet “{table.sheetName}”
      </Typography>
    )}
    {unfitColumns(table) && (
      <Typography variant="caption" color="warning.main" component="div" sx={{ overflowWrap: 'anywhere' }}>
        Left empty, did not fit the type: {unfitColumns(table)}
      </Typography>
    )}
  </>
);

const outputPath = (table: OutputTableInfo) => (
  <Typography variant="caption" color="text.secondary" component="div" sx={{ fontFamily: 'monospace', wordBreak: 'break-all' }}>
    {table.s3Key}
  </Typography>
);

const fieldChips = (table: OutputTableInfo) => (
  <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5 }}>
    {table.columns.slice(0, FIELDS_SHOWN).map((col) => (
      <Chip
        key={col.name}
        label={`${col.name}: ${col.type}`}
        size="small"
        variant="outlined"
        sx={{ fontFamily: 'monospace', fontSize: '0.65rem' }}
      />
    ))}
    {table.columns.length > FIELDS_SHOWN && (
      <Chip label={`+${table.columns.length - FIELDS_SHOWN} more`} size="small" variant="outlined" />
    )}
  </Box>
);

const OUTPUT_COLUMNS: Column<OutputTableInfo>[] = [
  { key: 'name', header: 'Table Name', render: tableName },
  { key: 'rows', header: 'Rows', align: 'right', render: (table) => table.rowCount.toLocaleString() },
  { key: 'columns', header: 'Columns', align: 'right', render: (table) => table.columns.length.toLocaleString() },
  { key: 'size', header: 'Size', align: 'right', render: (table) => formatBytes(table.sizeBytes) },
  // The minimum widths keep a cell that wraps from shrinking to a few characters
  { key: 'path', header: 'Output Path', grow: true, render: (table) => <Box sx={{ minWidth: 160 }}>{outputPath(table)}</Box> },
  { key: 'fields', header: 'Fields', render: (table) => <Box sx={{ minWidth: 240 }}>{fieldChips(table)}</Box> },
];

const outputCard = (table: OutputTableInfo) => (
  <Card variant="outlined">
    <CardContent sx={{ p: 2, '&:last-child': { pb: 2 } }}>
      {tableName(table)}
      <Typography variant="body2" color="text.secondary" sx={{ my: 0.5 }}>
        {table.rowCount.toLocaleString()} {table.rowCount === 1 ? 'row' : 'rows'} · {table.columns.length.toLocaleString()}{' '}
        {table.columns.length === 1 ? 'column' : 'columns'} · {formatBytes(table.sizeBytes)}
      </Typography>
      {outputPath(table)}
      <Box sx={{ mt: 1 }}>{fieldChips(table)}</Box>
    </CardContent>
  </Card>
);

export default function DataImportDetailPage() {
  // The run line below holds a time in the display zone
  useDisplayTimeZone();
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { hasPermission } = usePermissions();
  const canWrite = hasPermission('data_imports:write');
  const canDelete = hasPermission('data_imports:delete');

  const [dataImport, setDataImport] = useState<DataImport | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [activeTab, setActiveTab] = useState(0);
  const [error, setError] = useState<string | null>(null);
  /** The API answered 404: no such import, or not one of this person. */
  const [missing, setMissing] = useState(false);
  const confirm = useConfirm();

  const [snackbar, setSnackbar] = useState<{
    open: boolean;
    message: string;
    severity: 'success' | 'error';
  }>({ open: false, message: '', severity: 'success' });

  /** Something could not be read yet: the last run, or the import after a run ended. */
  const [stale, setStale] = useState(false);
  const onEnded = useRef<() => void>();
  const runHook = useDataImportRun({ onEnded: () => onEnded.current?.() });
  const { follow, isLive } = runHook;

  /** Reads the import and shows its live run, whoever started it, or the run that ended short. Rejects when either could not be read. */
  const refresh = useCallback(async () => {
    if (!id) return;
    setStale(true);
    const next = await getDataImport(id);
    setDataImport(next);
    if (next.liveRun) follow(next.liveRun);
    else if (ENDED_SHORT.includes(next.status)) {
      const { items } = await getDataImportRuns(id, { pageSize: 1 });
      if (items[0]) follow(items[0]);
    }
    setStale(false);
  }, [id, follow]);
  onEnded.current = () => void refresh().catch(() => undefined);

  const fetchImport = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    setMissing(false);
    try {
      await refresh();
    } catch (err) {
      // Shown when there is no import; a run that could not be read is asked for again below
      setMissing(hasErrorStatus(err, 404));
      setError(err instanceof Error ? err.message : 'Failed to load import');
    } finally {
      setIsLoading(false);
    }
  }, [refresh]);

  // "Importing" with no live run: one is about to appear, or its end is being written
  const { failing } = usePolling(refresh, {
    active: dataImport !== null && !isLive && (stale || dataImport.status === 'importing'),
  });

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

  if (!dataImport && missing) return <ItemNotFound list="dataImports" />;

  if (!dataImport) {
    return (
      <PageContainer width="wide">
        <PageHeader title="Data import" back={BACK} />
        <ErrorBanner error={error || 'Import not found'} onRetry={fetchImport} />
      </PageContainer>
    );
  }

  const isActiveImport = isLive || dataImport.status === 'importing';
  const hasTables = Boolean(dataImport.outputTables?.length);
  /** Nothing to count or list until it ends. */
  const firstImport = isActiveImport && !hasTables;
  const cardOffersRetry = !isLive && Boolean(runHook.run?.progress.canRetry);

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
          disabled: runHook.isStarting,
          hidden: !canWrite || isActiveImport || cardOffersRetry,
        }}
        actions={[
          {
            key: 'delete',
            label: 'Delete',
            Icon: DeleteIcon,
            color: 'error',
            onClick: handleDeleteImport,
            disabled: isActiveImport,
            hidden: !canDelete,
          },
        ]}
      >
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
          <DataImportStatusChip status={isActiveImport ? 'importing' : dataImport.status} />
          <Chip
            label={dataImport.sourceFileType.toUpperCase()}
            size="small"
            variant="outlined"
          />
          <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
            {[dataImport.sourceFileName, firstImport && formatBytes(dataImport.sourceFileSizeBytes)].filter(Boolean).join(' · ')}
          </Typography>
        </Box>
        {isLive && runHook.run && (
          <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
            {importStartedText(runHook.run.progress)}
          </Typography>
        )}
      </PageHeader>

      {failing && <ConnectionNotice>This does not stop an import. {CATCHES_UP}</ConnectionNotice>}

      <ImportProgressCard following={runHook} canWrite={canWrite} onTryAgain={() => void handleStartRun()} hasEarlierTables={hasTables} />
      {firstImport && !runHook.run && <CardSkeleton rows={2} />}

      {!runHook.run && dataImport.status === 'draft' && dataImport.parseResult && 'error' in dataImport.parseResult && (
        <Alert severity="warning" sx={{ mb: 2 }}>
          {fileProblemText(dataImport.parseResult)}
        </Alert>
      )}

      {/* It failed and there is no run to say how */}
      {!runHook.run && dataImport.status === 'failed' && (
        <ErrorBanner
          error={`Import failed: ${dataImport.errorMessage || 'none of the tables could be imported.'}`}
          onRetry={canWrite ? () => void handleStartRun() : undefined}
          retryLabel="Try again"
        />
      )}

      {!firstImport && (
        <>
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
                  <Box sx={{ p: { xs: 1.5, md: 0 } }}>
                    <ResponsiveList
                      aria-label="Output tables"
                      items={dataImport.outputTables}
                      columns={OUTPUT_COLUMNS}
                      getKey={(table) => table.s3Key}
                      getLabel={(table) => table.tableName}
                      renderCard={outputCard}
                    />
                  </Box>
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
        </>
      )}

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
