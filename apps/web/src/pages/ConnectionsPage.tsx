import { useState, useEffect, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Box,
  Card,
  CardContent,
  Chip,
  CircularProgress,
  FormControl,
  IconButton,
  InputLabel,
  MenuItem,
  Select,
  Snackbar,
  Alert,
  Stack,
  TablePagination,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material';
import {
  Edit as EditIcon,
  Delete as DeleteIcon,
  PlayArrow as PlayArrowIcon,
  Add as AddIcon,
  Storage as StorageIcon,
  PersonAddAltOutlined as ShareIcon,
} from '@mui/icons-material';
import { getConnection } from '../services/api';
import { useConnections } from '../hooks/useConnections';
import { usePermissions } from '../hooks/usePermissions';
import type { ConnectionInUseDetails, DataConnection, DatabaseType } from '../types';
import { AccessChip } from '../components/access/AccessChip';
import { OwnerName } from '../components/access/OwnerName';
import { OwnershipCut, OwnershipFilter, type OwnershipChoice } from '../components/access/OwnershipFilter';
import { ShareDialog } from '../components/access/ShareDialog';
import { useItemRights, useMayCreateConnections, useMyId } from '../components/access/useItemAccess';
import { ownedBy } from '../services/ownedItems';
import { ConnectionDialog } from '../components/connections/ConnectionDialog';
import { ConnectionInUseDialog, connectionInUseDetails } from '../components/connections/ConnectionInUseDialog';
import {
  EmptyState,
  ErrorBanner,
  ListSkeleton,
  PageContainer,
  PageHeader,
  ResponsiveList,
  useConfirm,
  type Column,
  RelativeTime,
} from '../ui';
import { FLOW, flowSubtitle } from '../components/shell/flowText';

const DB_TYPE_CONFIG: Record<
  DatabaseType,
  { label: string; color: 'primary' | 'secondary' | 'error' | 'warning' | 'info' | 'success' | 'default' }
> = {
  postgresql: { label: 'PostgreSQL', color: 'primary' },
  mysql: { label: 'MySQL', color: 'warning' },
  sqlserver: { label: 'SQL Server', color: 'error' },
  databricks: { label: 'Databricks', color: 'secondary' },
  snowflake: { label: 'Snowflake', color: 'info' },
  s3: { label: 'Amazon S3', color: 'warning' },
  azure_blob: { label: 'Azure Blob', color: 'info' },
};

/** `host:port · database`; the database alone when the API leaves the address out. */
const addressOf = ({ host, port, databaseName }: DataConnection): string =>
  [host && (port ? `${host}:${port}` : host), databaseName].filter(Boolean).join(' · ');

const DB_TYPE_OPTIONS: DatabaseType[] = ['postgresql', 'mysql', 'sqlserver', 'databricks', 'snowflake', 's3', 'azure_blob'];

export default function ConnectionsPage() {
  const {
    connections,
    total,
    page,
    pageSize,
    isLoading,
    error,
    truncated,
    canCreate: said,
    fetchConnections,
    replaceConnection,
    updateConnection,
    deleteConnection,
    testConnection,
    testNewConnection,
  } = useConnections();

  const { hasPermission } = usePermissions();
  const myId = useMyId();
  const rightsOn = useItemRights('connection');
  const mayCreate = useMayCreateConnections(said);
  const confirm = useConfirm();

  const [search, setSearch] = useState('');
  const [dbTypeFilter, setDbTypeFilter] = useState<string>('');
  const [ownership, setOwnership] = useState<OwnershipChoice>('');
  const [sharing, setSharing] = useState<DataConnection | null>(null);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingConnection, setEditingConnection] = useState<DataConnection | null>(null);
  // Kept after closing, so the dialog's text does not blank mid-transition.
  const [inUse, setInUse] = useState<{ open: boolean; name: string } & ConnectionInUseDetails>({
    open: false,
    name: '',
    semanticModels: [],
    activeRuns: 0,
  });
  const [snackbar, setSnackbar] = useState<{
    open: boolean;
    message: string;
    severity: 'success' | 'error';
  }>({ open: false, message: '', severity: 'success' });

  // `?connection=<id>` (a link from the Ontology Doctor, #648): that connection comes first, marked, on whatever page it is.
  const linkedId = useSearchParams()[0].get('connection');
  const [linked, setLinked] = useState<DataConnection | null>(null);
  useEffect(() => {
    if (!linkedId) {
      setLinked(null);
      return undefined;
    }
    let live = true;
    // Read again with the list, so that its last test stays right
    getConnection(linkedId)
      .then((c) => live && setLinked(c))
      .catch(() => live && setLinked(null));
    return () => {
      live = false;
    };
  }, [linkedId, connections]);
  const shown = linked && !search && !dbTypeFilter && !ownership ? [linked, ...connections.filter((c) => c.id !== linked.id)] : connections;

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
    dbType: dbTypeFilter || undefined,
    owned: ownedBy(ownership, myId),
  });

  useEffect(() => {
    fetchConnections({
      page,
      pageSize,
      search: search || undefined,
      dbType: dbTypeFilter || undefined,
      owned: ownedBy(ownership, myId),
    });
  }, [page, pageSize, search, dbTypeFilter, ownership, myId, fetchConnections]);

  const handlePageChange = (_: unknown, newPage: number) => {
    fetchConnections({ ...currentParams(), page: newPage + 1 });
  };

  const handleRowsPerPageChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    fetchConnections({ ...currentParams(), page: 1, pageSize: parseInt(event.target.value, 10) });
  };

  const openEdit = (connection: DataConnection) => {
    setEditingConnection(connection);
    setDialogOpen(true);
  };

  const handleDelete = async (id: string, name: string) => {
    const ok = await confirm({
      title: 'Delete this connection?',
      body: `“${name}” will be deleted. A connection that a semantic model uses cannot be deleted.`,
      confirmLabel: 'Delete',
      destructive: true,
    });
    if (!ok) return;
    try {
      await deleteConnection(id);
      setSnackbar({ open: true, message: 'Connection deleted successfully', severity: 'success' });
    } catch (err) {
      const use = connectionInUseDetails(err);
      if (use) {
        setInUse({ open: true, name, ...use });
        return;
      }
      setSnackbar({
        open: true,
        message: err instanceof Error ? err.message : 'Failed to delete connection',
        severity: 'error',
      });
    }
  };

  const handleTest = async (id: string, name: string) => {
    setTestingId(id);
    try {
      const result = await testConnection(id);
      setSnackbar({
        open: true,
        message: result.success
          ? `Connection "${name}" successful (${result.latencyMs}ms)`
          : `Connection "${name}" failed: ${result.message}`,
        severity: result.success ? 'success' : 'error',
      });
      // Refresh the list to update test results
      await fetchConnections(currentParams());
    } catch (err) {
      setSnackbar({
        open: true,
        message: err instanceof Error ? err.message : 'Failed to test connection',
        severity: 'error',
      });
    } finally {
      setTestingId(null);
    }
  };

  const getStatusChip = (connection: DataConnection) => {
    if (connection.lastTestResult == null) {
      // Who may only use it is not told how the last test went
      return <Chip label="Not tested" size="small" variant="outlined" />;
    }
    if (connection.lastTestResult) {
      return <Chip label="Connected" color="success" size="small" />;
    }
    return (
      <Tooltip title={connection.lastTestMessage || 'Connection failed'}>
        <Chip label="Failed" color="error" size="small" />
      </Tooltip>
    );
  };

  const typeChip = (connection: DataConnection) => (
    <Chip
      label={DB_TYPE_CONFIG[connection.dbType].label}
      color={DB_TYPE_CONFIG[connection.dbType].color}
      size="small"
    />
  );

  const formatLastTested = (lastTestedAt: string | null | undefined) => (lastTestedAt ? <RelativeTime value={lastTestedAt} /> : '-');

  const rowActions = (connection: DataConnection) => {
    const { canTest, canShare, canEdit, canDelete } = rightsOn(connection);
    return (
      <Box sx={{ display: 'flex', gap: 0.5, justifyContent: 'flex-end', '& .MuiIconButton-root': { minWidth: { xs: 44, md: 0 }, minHeight: { xs: 44, md: 0 } } }}>
        {canTest && (
          <Tooltip title="Test connection">
            <span>
              <IconButton
                size="small"
                aria-label={`Test connection ${connection.name}`}
                onClick={() => handleTest(connection.id, connection.name)}
                disabled={testingId === connection.id}
              >
                {testingId === connection.id ? <CircularProgress size={20} /> : <PlayArrowIcon />}
              </IconButton>
            </span>
          </Tooltip>
        )}
        {canShare && (
          <Tooltip title="Share connection">
            <IconButton size="small" aria-label={`Share connection ${connection.name}`} onClick={() => setSharing(connection)}>
              <ShareIcon />
            </IconButton>
          </Tooltip>
        )}
        {canEdit && (
          <Tooltip title="Edit connection">
            <IconButton size="small" aria-label={`Edit connection ${connection.name}`} onClick={() => openEdit(connection)}>
              <EditIcon />
            </IconButton>
          </Tooltip>
        )}
        {canDelete && (
          <Tooltip title="Delete connection">
            <IconButton
              size="small"
              aria-label={`Delete connection ${connection.name}`}
              onClick={() => handleDelete(connection.id, connection.name)}
              color="error"
            >
              <DeleteIcon />
            </IconButton>
          </Tooltip>
        )}
      </Box>
    );
  };

  const nameCell = (connection: DataConnection) => (
    <Box sx={{ minWidth: { md: 200 }, ...(connection.id === linkedId ? { borderLeft: 3, borderColor: 'primary.main', pl: 1.5 } : {}) }}>
      <Typography variant="body2" sx={{ fontWeight: 500, overflowWrap: 'anywhere' }}>
        {connection.name}
      </Typography>
      {connection.description && (
        <Typography variant="caption" color="text.secondary" component="p" sx={{ overflowWrap: 'anywhere' }}>
          {connection.description}
        </Typography>
      )}
      {addressOf(connection) && (
        <Typography variant="caption" color="text.secondary" component="p" sx={{ overflowWrap: 'anywhere' }}>
          {addressOf(connection)}
        </Typography>
      )}
    </Box>
  );

  const columns: Column<DataConnection>[] = [
    { key: 'name', header: 'Name', render: nameCell },
    { key: 'type', header: 'Type', render: typeChip },
    { key: 'status', header: 'Status', render: getStatusChip },
    { key: 'owner', header: 'Owner', render: (c) => <OwnerName access={c.access} /> },
    { key: 'access', header: 'Access', render: (c) => <AccessChip access={c.access} /> },
    { key: 'lastTested', header: 'Last Tested', hideBelow: 'lg', render: (c) => formatLastTested(c.lastTestedAt) },
    { key: 'actions', header: 'Actions', align: 'right', render: rowActions },
  ];

  const renderCard = (connection: DataConnection) => (
    <Card variant="outlined">
      <CardContent sx={{ p: 2, '&:last-child': { pb: 2 } }}>
        <Stack direction="row" spacing={1} sx={{ alignItems: 'flex-start' }}>
          <Box sx={{ flexGrow: 1, minWidth: 0 }}>{nameCell(connection)}</Box>
          {getStatusChip(connection)}
        </Stack>
        <Stack direction="row" spacing={1} useFlexGap sx={{ mt: 1, flexWrap: 'wrap', alignItems: 'center' }}>
          {typeChip(connection)}
          <AccessChip access={connection.access} />
          <Typography variant="body2" color="text.secondary" component="div" sx={{ overflowWrap: 'anywhere' }}>
            <OwnerName access={connection.access} />
          </Typography>
        </Stack>
        <Stack direction="row" spacing={1} sx={{ mt: 1, alignItems: 'center' }}>
          <Typography variant="caption" color="text.secondary" sx={{ flexGrow: 1 }}>
            Last tested: {formatLastTested(connection.lastTestedAt)}
          </Typography>
          {rowActions(connection)}
        </Stack>
      </CardContent>
    </Card>
  );

  const filtered = Boolean(search || dbTypeFilter || ownership);
  const showSkeleton = !firstLoadDone && !error;
  const isEmpty = firstLoadDone && !isLoading && connections.length === 0;

  return (
    <PageContainer width="wide">
      <PageHeader
        title="Database Connections"
        subtitle={flowSubtitle(FLOW.connection)}
        primary={{ key: 'new', label: 'New connection', Icon: AddIcon, to: '/connections/new', hidden: !mayCreate }}
      />

      <Stack
        direction={{ xs: 'column', sm: 'row' }}
        spacing={1.5}
        useFlexGap
        sx={{ mb: 2, alignItems: { sm: 'center' }, flexWrap: 'wrap' }}
        role="search"
        aria-label="Find connections"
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
          <InputLabel>Database Type</InputLabel>
          <Select value={dbTypeFilter} onChange={(e) => setDbTypeFilter(e.target.value)} label="Database Type">
            <MenuItem value="">All</MenuItem>
            {DB_TYPE_OPTIONS.map((type) => (
              <MenuItem key={type} value={type}>
                {DB_TYPE_CONFIG[type].label}
              </MenuItem>
            ))}
          </Select>
        </FormControl>
        <OwnershipFilter value={ownership} onChange={setOwnership} />
      </Stack>
      <OwnershipCut truncated={truncated} />

      <ErrorBanner
        error={error}
        onRetry={() => fetchConnections(currentParams())}
      />

      {showSkeleton && <ListSkeleton rows={5} />}

      {isEmpty && !filtered && (
        <EmptyState
          Icon={StorageIcon}
          title="No connections found"
          body={`${flowSubtitle(FLOW.connection)} ${mayCreate ? FLOW.connection.next : 'An administrator can add one or share one with you.'}`}
          action={{ key: 'new', label: 'New connection', Icon: AddIcon, to: '/connections/new', hidden: !mayCreate }}
        />
      )}

      {isEmpty && filtered && (
        <EmptyState
          title="No connections found matching your filters"
          body="Try another search, database type or owner."
          action={{
            key: 'clear',
            label: 'Clear filters',
            onClick: () => {
              setSearch('');
              setDbTypeFilter('');
              setOwnership('');
            },
          }}
        />
      )}

      {connections.length > 0 && (
        <Box sx={{ opacity: isLoading ? 0.6 : 1, transition: 'opacity 120ms' }} aria-busy={isLoading}>
          <ResponsiveList
            aria-label="Connections"
            items={shown}
            columns={columns}
            getKey={(c) => c.id}
            getLabel={(c) => c.name}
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

      {sharing && (
        <ShareDialog
          type="connection"
          id={sharing.id}
          name={sharing.name}
          onClose={() => setSharing(null)}
          onChanged={(shared) => sharing.access && replaceConnection({ id: sharing.id, access: { ...sharing.access, shared } })}
        />
      )}

      <ConnectionInUseDialog
        open={inUse.open}
        connectionName={inUse.name}
        semanticModels={inUse.semanticModels}
        hidden={inUse.hidden}
        activeRuns={inUse.activeRuns}
        canOpenModels={hasPermission('semantic_models:read')}
        onClose={() => setInUse((s) => ({ ...s, open: false }))}
      />

      <ConnectionDialog
        open={dialogOpen}
        onClose={() => {
          setDialogOpen(false);
          setEditingConnection(null);
        }}
        onSave={async (data) => {
          if (!editingConnection) return;
          await updateConnection(editingConnection.id, data);
          setSnackbar({ open: true, message: 'Connection updated successfully', severity: 'success' });
        }}
        onTestNew={testNewConnection}
        connection={editingConnection}
        settingsReadOnly={!mayCreate}
      />
    </PageContainer>
  );
}
