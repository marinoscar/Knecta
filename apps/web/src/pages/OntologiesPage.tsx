import { useState, useEffect, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Typography,
  Box,
  Stack,
  Card,
  CardActionArea,
  CardActions,
  CardContent,
  TablePagination,
  TextField,
  IconButton,
  LinearProgress,
  Alert,
  Tooltip,
  FormControl,
  InputLabel,
  Select,
  MenuItem,
  Snackbar,
} from '@mui/material';
import {
  Add as AddIcon,
  Visibility as VisibilityIcon,
  Delete as DeleteIcon,
  AccountTree as AccountTreeIcon,
} from '@mui/icons-material';
import { useOntologies } from '../hooks/useOntologies';
import { useOntologyBuildPolling } from '../hooks/useOntologyBuildPolling';
import { usePermissions } from '../hooks/usePermissions';
import { BenchmarkSuiteChip } from '../components/ontologies/BenchmarkSuiteChip';
import { CreateOntologyDialog } from '../components/ontologies/CreateOntologyDialog';
import { AVAILABILITY_LABEL, OntologyAvailabilitySwitch } from '../components/ontologies/OntologyAvailabilitySwitch';
import {
  EmptyState,
  ErrorBanner,
  ListSkeleton,
  PageContainer,
  PageHeader,
  ResponsiveList,
  StatusChip,
  statusLabel,
  useConfirm,
  type Column,
} from '../ui';
import type { Ontology, OntologyStatus } from '../types';

const STATUS_OPTIONS: OntologyStatus[] = ['creating', 'ready', 'failed'];

const formatDate = (dateString: string) => new Date(dateString).toLocaleString();

export default function OntologiesPage() {
  const navigate = useNavigate();
  const confirm = useConfirm();
  const {
    ontologies,
    total,
    page,
    pageSize,
    isLoading,
    error,
    fetchOntologies,
    deleteOntology,
    replaceOntology,
  } = useOntologies();

  const { hasPermission } = usePermissions();
  const canWrite = hasPermission('ontologies:write');
  const canDelete = hasPermission('ontologies:delete');

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('');
  const [createDialogOpen, setCreateDialogOpen] = useState(false);
  // The skeleton is for the first load only; a later fetch keeps the list and shows a progress bar.
  const [firstLoadDone, setFirstLoadDone] = useState(false);
  const [snackbar, setSnackbar] = useState<{
    open: boolean;
    message: string;
    severity: 'success' | 'error' | 'info';
  }>({ open: false, message: '', severity: 'success' });

  const filters = useCallback(
    () => ({ search: search || undefined, status: statusFilter || undefined }),
    [search, statusFilter],
  );

  useEffect(() => {
    void fetchOntologies({ page, pageSize, ...filters() }).finally(() => setFirstLoadDone(true));
    // `page`/`pageSize` come back from the hook after each fetch; re-running on them is the existing behaviour.
  }, [page, pageSize, filters, fetchOntologies]);

  const refetch = () => fetchOntologies({ page, pageSize, ...filters() });

  // An ontology is built in the background (#535): while one on this page is
  // `creating`, the list is refreshed silently (the rows stay on screen).
  const anyCreating = ontologies.some((o) => o.status === 'creating');
  useOntologyBuildPolling(anyCreating, () =>
    fetchOntologies({ page, pageSize, ...filters() }, { silent: true }),
  );

  const handlePageChange = (_: unknown, newPage: number) => {
    fetchOntologies({ page: newPage + 1, pageSize, ...filters() });
  };

  const handleRowsPerPageChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    fetchOntologies({ page: 1, pageSize: parseInt(event.target.value, 10), ...filters() });
  };

  const handleView = (id: string) => {
    navigate(`/ontologies/${id}`);
  };

  const handleCreateSuccess = async () => {
    // The API answers as soon as the build has started, not when it ends.
    setSnackbar({
      open: true,
      message: 'Creating the ontology. This can take a few minutes for a large model.',
      severity: 'info',
    });
    await refetch();
  };

  const handleDeleteClick = async (ontology: Ontology) => {
    const ok = await confirm({
      title: 'Delete ontology?',
      body: `Are you sure you want to delete the ontology "${ontology.name}"? This action cannot be undone.`,
      confirmLabel: 'Delete',
      destructive: true,
    });
    if (!ok) return;
    try {
      await deleteOntology(ontology.id);
      setSnackbar({ open: true, message: 'Ontology deleted successfully', severity: 'success' });
    } catch (err) {
      setSnackbar({
        open: true,
        message: err instanceof Error ? err.message : 'Failed to delete ontology',
        severity: 'error',
      });
    }
  };

  const availabilitySwitch = (o: Ontology) => (
    <OntologyAvailabilitySwitch
      ontology={o}
      canWrite={canWrite}
      onChanged={(updated) => {
        replaceOntology(updated);
        setSnackbar({
          open: true,
          message: updated.dataAgentEnabled === false
            ? `"${o.name}" is off for the Data Agent`
            : `"${o.name}" is available in the Data Agent`,
          severity: 'success',
        });
      }}
      onError={(message) => setSnackbar({ open: true, message, severity: 'error' })}
    />
  );

  const rowActions = (ontology: Ontology) => (
    <Box sx={{ display: 'flex', gap: 0.5, justifyContent: 'flex-end' }}>
      <Tooltip title="View details">
        <IconButton size="small" aria-label={`View ${ontology.name}`} onClick={() => handleView(ontology.id)}>
          <VisibilityIcon />
        </IconButton>
      </Tooltip>
      {canDelete && (
        <Tooltip title="Delete ontology">
          <IconButton
            size="small"
            color="error"
            aria-label={`Delete ${ontology.name}`}
            onClick={() => void handleDeleteClick(ontology)}
          >
            <DeleteIcon />
          </IconButton>
        </Tooltip>
      )}
    </Box>
  );

  const columns: Column<Ontology>[] = [
    {
      key: 'name',
      header: 'Name',
      render: (o) => (
        <Box>
          <Stack direction="row" spacing={1} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
            <Typography variant="body2" sx={{ fontWeight: 500 }}>
              {o.name}
            </Typography>
            <BenchmarkSuiteChip ontology={o} />
          </Stack>
          {o.description && (
            <Typography variant="caption" color="text.secondary">
              {o.description}
            </Typography>
          )}
        </Box>
      ),
    },
    { key: 'model', header: 'Semantic Model', render: (o) => (o.semanticModel ? o.semanticModel.name : '-') },
    { key: 'status', header: 'Status', render: (o) => <StatusChip status={o.status} /> },
    { key: 'nodes', header: 'Nodes', align: 'right', render: (o) => o.nodeCount },
    { key: 'relationships', header: 'Relationships', align: 'right', render: (o) => o.relationshipCount },
    { key: 'dataAgent', header: AVAILABILITY_LABEL, render: availabilitySwitch },
    { key: 'created', header: 'Created', hideBelow: 'lg', render: (o) => formatDate(o.createdAt) },
    { key: 'actions', header: 'Actions', align: 'right', render: rowActions },
  ];

  const renderCard = (o: Ontology) => (
    <Card variant="outlined">
      <CardActionArea onClick={() => handleView(o.id)}>
        <CardContent sx={{ pb: 1 }}>
          <Stack direction="row" spacing={1} sx={{ alignItems: 'flex-start', justifyContent: 'space-between' }}>
            <Typography variant="subtitle1" component="h2" sx={{ fontWeight: 600, minWidth: 0, overflowWrap: 'anywhere' }}>
              {o.name}
            </Typography>
            <Stack direction="row" spacing={0.5} useFlexGap sx={{ flexWrap: 'wrap', justifyContent: 'flex-end' }}>
              <BenchmarkSuiteChip ontology={o} />
              <StatusChip status={o.status} />
            </Stack>
          </Stack>
          {o.description && (
            <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5, overflowWrap: 'anywhere' }}>
              {o.description}
            </Typography>
          )}
          <Typography variant="caption" color="text.secondary" component="p" sx={{ mt: 1 }}>
            {o.semanticModel ? o.semanticModel.name : '-'} · {o.nodeCount} nodes · {o.relationshipCount} relationships
          </Typography>
          <Typography variant="caption" color="text.secondary" component="p">
            {formatDate(o.createdAt)}
          </Typography>
        </CardContent>
      </CardActionArea>
      <CardActions sx={{ justifyContent: 'space-between', pt: 0, flexWrap: 'wrap' }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          <Typography variant="caption" color="text.secondary">
            {AVAILABILITY_LABEL}
          </Typography>
          {availabilitySwitch(o)}
        </Box>
        {rowActions(o)}
      </CardActions>
    </Card>
  );

  const filtered = Boolean(search || statusFilter);
  const newOntology = {
    key: 'new',
    label: 'New ontology',
    Icon: AddIcon,
    onClick: () => setCreateDialogOpen(true),
    hidden: !canWrite,
  };

  return (
    <PageContainer width="wide">
      <PageHeader
        title="Ontologies"
        subtitle="Browse and manage knowledge graph ontologies"
        primary={newOntology}
      />

      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2} sx={{ mb: 2 }}>
        <TextField
          label="Search"
          variant="outlined"
          size="small"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search by name or description"
          sx={{ minWidth: { sm: 250 } }}
        />
        <FormControl size="small" sx={{ minWidth: { sm: 150 } }}>
          <InputLabel id="ontology-status-filter-label">Status</InputLabel>
          <Select
            labelId="ontology-status-filter-label"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            label="Status"
          >
            <MenuItem value="">All</MenuItem>
            {STATUS_OPTIONS.map((status) => (
              <MenuItem key={status} value={status}>
                {statusLabel(status)}
              </MenuItem>
            ))}
          </Select>
        </FormControl>
      </Stack>

      <ErrorBanner error={error} onRetry={() => void refetch()} />

      {!firstLoadDone ? (
        <ListSkeleton rows={5} />
      ) : ontologies.length === 0 && !isLoading ? (
        <EmptyState
          Icon={AccountTreeIcon}
          title={filtered ? 'No ontologies found matching your filters' : 'No ontologies found'}
          body={filtered ? 'Try another search or status.' : canWrite ? 'Create one from a semantic model.' : undefined}
          action={filtered ? undefined : newOntology}
        />
      ) : (
        <Box sx={{ position: 'relative' }}>
          {isLoading && <LinearProgress sx={{ position: 'absolute', top: 0, left: 0, right: 0, zIndex: 1 }} />}
          <ResponsiveList
            aria-label="Ontologies"
            items={ontologies}
            columns={columns}
            renderCard={renderCard}
            getKey={(o) => o.id}
            getLabel={(o) => o.name}
            onRowClick={(o) => handleView(o.id)}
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

      <CreateOntologyDialog
        open={createDialogOpen}
        onClose={() => setCreateDialogOpen(false)}
        onCreated={handleCreateSuccess}
      />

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
