import { useState, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Alert,
  Box,
  Card,
  CardContent,
  Chip,
  FormControl,
  IconButton,
  InputLabel,
  MenuItem,
  Select,
  Snackbar,
  Stack,
  TablePagination,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material';
import {
  Add as AddIcon,
  Visibility as ViewIcon,
  Delete as DeleteIcon,
  UploadFile as UploadFileIcon,
} from '@mui/icons-material';
import { useDataImports } from '../hooks/useDataImports';
import { usePermissions } from '../hooks/usePermissions';
import { usePolling } from '../hooks/usePolling';
import { importJobStatus } from '../components/data-imports/importText';
import type { DataImport, DataImportStatus } from '../types';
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
} from '../ui';

const STATUS_OPTIONS: DataImportStatus[] = [
  'draft', 'pending', 'importing', 'ready', 'partial', 'failed',
];

function formatBytes(bytes: number | null): string {
  if (bytes == null) return '-';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export default function DataImportsPage() {
  const navigate = useNavigate();
  const confirm = useConfirm();
  const {
    imports,
    total,
    page,
    pageSize,
    isLoading,
    error,
    fetchImports,
    deleteImport,
  } = useDataImports();

  const { hasPermission } = usePermissions();
  const canWrite = hasPermission('data_imports:write');
  const canDelete = hasPermission('data_imports:delete');

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('');
  const [snackbar, setSnackbar] = useState<{
    open: boolean;
    message: string;
    severity: 'success' | 'error';
  }>({ open: false, message: '', severity: 'success' });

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
    fetchImports({
      page,
      pageSize,
      search: search || undefined,
      status: statusFilter || undefined,
    });
  }, [page, pageSize, search, statusFilter, fetchImports]);

  // "Importing" with no live run: one is about to appear, or its end is being written
  const { failing } = usePolling(() => fetchImports(currentParams(), { silent: true }), {
    active: imports.some((imp) => imp.liveRun || imp.status === 'importing'),
  });

  const handlePageChange = (_: unknown, newPage: number) => {
    fetchImports({ ...currentParams(), page: newPage + 1 });
  };

  const handleRowsPerPageChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    fetchImports({ ...currentParams(), page: 1, pageSize: parseInt(event.target.value, 10) });
  };

  const handleDelete = async (dataImport: DataImport) => {
    const ok = await confirm({
      title: 'Delete this import?',
      body: `Are you sure you want to delete "${dataImport.name}"? This will remove all associated data and runs. This action cannot be undone.`,
      confirmLabel: 'Delete',
      destructive: true,
    });
    if (!ok) return;
    try {
      await deleteImport(dataImport.id);
      setSnackbar({ open: true, message: 'Import deleted successfully', severity: 'success' });
    } catch (err) {
      setSnackbar({
        open: true,
        message: err instanceof Error ? err.message : 'Failed to delete import',
        severity: 'error',
      });
    }
  };

  const formatDate = (dateString: string) => new Date(dateString).toLocaleString();
  const formatRows = (imp: DataImport) => (imp.totalRowCount != null ? imp.totalRowCount.toLocaleString() : '-');
  const typeChip = (imp: DataImport) => <Chip label={imp.sourceFileType.toUpperCase()} size="small" variant="outlined" />;

  const rowActions = (imp: DataImport) => (
    <Box sx={{ display: 'flex', gap: 0.5, justifyContent: 'flex-end' }}>
      <Tooltip title="View import">
        <IconButton size="small" aria-label={`View import ${imp.name}`} onClick={() => navigate(`/data-imports/${imp.id}`)}>
          <ViewIcon />
        </IconButton>
      </Tooltip>
      {canDelete && (
        <Tooltip title="Delete import">
          <IconButton size="small" color="error" aria-label={`Delete import ${imp.name}`} onClick={() => handleDelete(imp)}>
            <DeleteIcon />
          </IconButton>
        </Tooltip>
      )}
    </Box>
  );

  const columns: Column<DataImport>[] = [
    {
      key: 'name',
      header: 'Name',
      render: (imp) => (
        <Typography variant="body2" fontWeight="medium" sx={{ overflowWrap: 'anywhere' }}>
          {imp.name}
        </Typography>
      ),
    },
    {
      key: 'source',
      header: 'Source File',
      render: (imp) => (
        <Typography variant="body2" color="text.secondary" noWrap sx={{ maxWidth: 200 }}>
          {imp.sourceFileName}
        </Typography>
      ),
    },
    { key: 'type', header: 'Type', render: typeChip },
    { key: 'status', header: 'Status', render: (imp) => <JobStatusCompact {...importJobStatus(imp)} /> },
    { key: 'rows', header: 'Rows', align: 'right', render: formatRows },
    { key: 'size', header: 'Size', align: 'right', render: (imp) => formatBytes(imp.totalSizeBytes) },
    { key: 'created', header: 'Created', hideBelow: 'lg', render: (imp) => formatDate(imp.createdAt) },
    { key: 'actions', header: 'Actions', align: 'right', render: rowActions },
  ];

  const renderCard = (imp: DataImport) => (
    <Card variant="outlined">
      <CardContent sx={{ p: 2, '&:last-child': { pb: 2 } }}>
        <Stack direction="row" spacing={1} sx={{ alignItems: 'flex-start' }}>
          <Box sx={{ flexGrow: 1, minWidth: 0 }}>
            <Typography variant="body2" fontWeight="medium" sx={{ overflowWrap: 'anywhere' }}>
              {imp.name}
            </Typography>
            <Typography variant="caption" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
              {imp.sourceFileName}
            </Typography>
          </Box>
          {!imp.liveRun && <JobStatusCompact {...importJobStatus(imp)} />}
        </Stack>
        {imp.liveRun && (
          <Box sx={{ mt: 1.5 }}>
            <JobStatusCompact {...importJobStatus(imp)} fullWidth />
          </Box>
        )}
        <Stack direction="row" spacing={1} useFlexGap sx={{ mt: 1, flexWrap: 'wrap', alignItems: 'center' }}>
          {typeChip(imp)}
          <Typography variant="body2" color="text.secondary">
            {formatRows(imp)} rows · {formatBytes(imp.totalSizeBytes)}
          </Typography>
        </Stack>
        <Stack direction="row" spacing={1} sx={{ mt: 1, alignItems: 'center' }}>
          <Typography variant="caption" color="text.secondary" sx={{ flexGrow: 1 }}>
            {formatDate(imp.createdAt)}
          </Typography>
          {rowActions(imp)}
        </Stack>
      </CardContent>
    </Card>
  );

  const filtered = Boolean(search || statusFilter);
  const showSkeleton = !firstLoadDone && !error;
  const isEmpty = firstLoadDone && !isLoading && imports.length === 0;

  return (
    <PageContainer width="wide">
      <PageHeader
        title="Data Import"
        subtitle="Upload CSV or Excel files, configure parsing, and import clean Parquet tables"
        primary={{ key: 'new', label: 'New Import', Icon: AddIcon, onClick: () => navigate('/data-imports/new'), hidden: !canWrite }}
      />

      <Stack
        direction={{ xs: 'column', sm: 'row' }}
        spacing={1.5}
        sx={{ mb: 2, alignItems: { sm: 'center' } }}
        role="search"
        aria-label="Find imports"
      >
        <TextField
          label="Search"
          variant="outlined"
          size="small"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search by name or file"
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

      <ErrorBanner error={error} onRetry={() => fetchImports(currentParams())} />
      {failing && <ConnectionNotice>This does not stop an import. {CATCHES_UP}</ConnectionNotice>}

      {showSkeleton && <ListSkeleton rows={5} />}

      {isEmpty && !filtered && (
        <EmptyState
          Icon={UploadFileIcon}
          title="No imports yet"
          body="Upload a CSV or Excel file to turn it into clean, queryable tables."
          action={{ key: 'new', label: 'New Import', Icon: AddIcon, onClick: () => navigate('/data-imports/new'), hidden: !canWrite }}
        />
      )}

      {isEmpty && filtered && (
        <EmptyState
          title="No imports found matching your filters"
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

      {imports.length > 0 && (
        <Box sx={{ opacity: isLoading ? 0.6 : 1, transition: 'opacity 120ms' }} aria-busy={isLoading}>
          <ResponsiveList
            aria-label="Data imports"
            items={imports}
            columns={columns}
            getKey={(imp) => imp.id}
            getLabel={(imp) => imp.name}
            renderCard={renderCard}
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
