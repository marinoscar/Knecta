import { useState, useEffect, useCallback, type ReactNode } from 'react';
import { Link as RouterLink, useLocation, useNavigate } from 'react-router-dom';
import {
  Typography,
  Box,
  Button,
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
  PersonAddAltOutlined as ShareIcon,
} from '@mui/icons-material';
import { useOntologies } from '../hooks/useOntologies';
import { POLL_MS, usePolling } from '../hooks/usePolling';
import { useDeleteOntology } from '../hooks/useDeleteOntology';
import { useFinishedDeletions } from '../hooks/useFinishedDeletions';
import { usePermissions } from '../hooks/usePermissions';
import { ownedBy } from '../services/ownedItems';
import { AccessChip } from '../components/access/AccessChip';
import { OwnerName } from '../components/access/OwnerName';
import { OwnershipCut, OwnershipFilter, type OwnershipChoice } from '../components/access/OwnershipFilter';
import { ShareDialog } from '../components/access/ShareDialog';
import { useItemRights, useMyId } from '../components/access/useItemAccess';
import { STOPPED_DELETION_POLL_MS, deletedText, isDeletionRunning, isDeletionStopped, isOntologyDeleting } from '../components/ontologies/deletion/deletionText';
import { ontologyJobStatus } from '../components/ontologies/ontologyJobStatus';
import { deleteBlockedReason, formatCount, isBuildRunning, isOntologyBuilding, listLine } from '../components/ontologies/build/buildText';
import { BenchmarkSuiteChip } from '../components/ontologies/BenchmarkSuiteChip';
import { BUSINESS_ONLY, isBusinessOnly, modelNameOf } from '../components/ontologies/businessOnly';
import { CreateOntologyDialog } from '../components/ontologies/CreateOntologyDialog';
import { AVAILABILITY_LABEL, OntologyAvailabilitySwitch } from '../components/ontologies/OntologyAvailabilitySwitch';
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
  type Column,
  RelativeTime,
} from '../ui';
import { getOntology } from '../services/api';
import type { Ontology, OntologyStatus } from '../types';
import { FLOW, flowSubtitle } from '../components/shell/flowText';

const STATUS_OPTIONS: OntologyStatus[] = ['creating', 'ready', 'failed', 'deleting'];

/** Its first build is running: nothing to count or to offer in the Data Agent yet. */
const firstBuild = (o: Ontology) => isBuildRunning(o.build) && o.build.kind === 'create';
/** Its build or deletion has more to show than the status chip. */
const hasProgressLine = (o: Ontology) => (isOntologyDeleting(o) ? Boolean(o.deletion) : Boolean(o.build && listLine(o.build)));
/** Not built yet, or its build failed: no graph to count. */
const noGraphYet = (o: Ontology) => o.status !== 'ready';

const modelText = (o: Ontology) => (isBusinessOnly(o) ? BUSINESS_ONLY : (modelNameOf(o) ?? '-'));

/** A cell that wraps between words, so the build progress fits beside the other columns. */
const wrapped = (text: ReactNode, minWidth: number) => <Box sx={{ minWidth, whiteSpace: 'normal' }}>{text}</Box>;

export default function OntologiesPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const {
    ontologies,
    total,
    page,
    pageSize,
    truncated,
    isLoading,
    error,
    fetchOntologies,
    replaceOntology,
  } = useOntologies();

  const { hasPermission } = usePermissions();
  const canWrite = hasPermission('ontologies:write');
  const myId = useMyId();
  const rightsOn = useItemRights('ontology');

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('');
  const [ownership, setOwnership] = useState<OwnershipChoice>('');
  const [sharing, setSharing] = useState<Ontology | null>(null);
  const [createDialogOpen, setCreateDialogOpen] = useState(false);
  // The skeleton is for the first load only; a later fetch keeps the list and shows a progress bar.
  const [firstLoadDone, setFirstLoadDone] = useState(false);
  const [snackbar, setSnackbar] = useState<{
    open: boolean;
    message: string;
    severity: 'success' | 'error' | 'info';
  }>({ open: false, message: '', severity: 'success' });

  const filters = useCallback(
    () => ({ search: search || undefined, status: statusFilter || undefined, owned: ownedBy(ownership, myId) }),
    [search, statusFilter, ownership, myId],
  );

  useEffect(() => {
    void fetchOntologies({ page, pageSize, ...filters() }).finally(() => setFirstLoadDone(true));
    // `page`/`pageSize` come back from the hook after each fetch; re-running on them is the existing behaviour.
  }, [page, pageSize, filters, fetchOntologies]);

  const refetch = () => fetchOntologies({ page, pageSize, ...filters() });

  // A deletion ended while the list showed it: say so. One that left through a filter or a page did not end.
  const checkingDeletions = useFinishedDeletions(ontologies, getOntology, (names, ended) =>
    setSnackbar({ open: true, message: deletedText(names, !ended.some(isBusinessOnly)), severity: 'success' }),
  );

  // The page of a deleted ontology sends the person here with its name (#751).
  const arrival = location.state as { deletedOntology?: unknown; businessOnly?: boolean } | null;
  const deletedElsewhere = arrival?.deletedOntology;
  const deletedHadModel = !arrival?.businessOnly;
  useEffect(() => {
    if (typeof deletedElsewhere !== 'string') return;
    setSnackbar({ open: true, message: deletedText([deletedElsewhere], deletedHadModel), severity: 'success' });
    // Said once: not again after a reload or on the way back.
    navigate(location.pathname + location.search, { replace: true, state: null });
  }, [deletedElsewhere, deletedHadModel, navigate, location.pathname, location.search]);

  // The last row of the last page was deleted: show the page before it.
  const pastTheEnd = ontologies.length === 0 && page > 1 && total > 0 && !isLoading && !error;
  useEffect(() => {
    if (pastTheEnd) void fetchOntologies({ page: page - 1, pageSize, ...filters() });
  }, [pastTheEnd, page, pageSize, filters, fetchOntologies]);

  // An ontology is built (#535) and deleted (#751) in the background: while one
  // on this page is, the list is refreshed silently (the rows stay on screen).
  // Slowly when all there is is a deletion that stopped: someone else may continue it.
  const somethingRuns = checkingDeletions || ontologies.some((o) => isOntologyBuilding(o) || isDeletionRunning(o));
  const poll = () => fetchOntologies({ page, pageSize, ...filters() }, { silent: true });
  const { failing } = usePolling(poll, {
    active: somethingRuns || ontologies.some(isDeletionStopped),
    intervalMs: somethingRuns ? POLL_MS : STOPPED_DELETION_POLL_MS,
  });
  /** Once, after a change; a failure keeps the list as it is. */
  const refreshQuietly = () => void poll().catch(() => undefined);

  const handlePageChange = (_: unknown, newPage: number) => {
    fetchOntologies({ page: newPage + 1, pageSize, ...filters() });
  };

  const handleRowsPerPageChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    fetchOntologies({ page: 1, pageSize: parseInt(event.target.value, 10), ...filters() });
  };

  const handleView = (id: string) => {
    navigate(`/ontologies/${id}`);
  };

  const handleCreateSuccess = async (created: Ontology, to?: string) => {
    // Nothing is built: it is ready, and its page is where the concepts are added.
    if (isBusinessOnly(created)) {
      navigate(to ?? `/ontologies/${created.id}`);
      return;
    }
    // The API answers as soon as the build has started, not when it ends.
    setSnackbar({
      open: true,
      message: 'Creating the ontology. This can take a few minutes for a large model.',
      severity: 'info',
    });
    await refetch();
  };

  const { askToDelete } = useDeleteOntology({
    canWrite,
    onStarted: (deleting) => {
      replaceOntology(deleting);
      setSnackbar({ open: true, message: `Deleting “${deleting.name}”. You can leave this page.`, severity: 'info' });
      // Newer than a refresh that was on its way and still shows it as it was.
      refreshQuietly();
    },
    onSwitchedOff: (updated) => {
      replaceOntology(updated);
      setSnackbar({ open: true, message: `“${updated.name}” is off for the Data Agent. Nothing was deleted.`, severity: 'success' });
    },
    onError: (message, outOfDate) => {
      setSnackbar({ open: true, message, severity: 'error' });
      if (outOfDate) refreshQuietly();
    },
  });

  const availabilitySwitch = (o: Ontology) => (
    <OntologyAvailabilitySwitch
      ontology={o}
      canWrite={rightsOn(o).canEdit}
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

  /** The Data Agent column: the switch, or why there is none. */
  const availability = (o: Ontology) => {
    const text = isOntologyDeleting(o) ? 'No longer available' : firstBuild(o) ? 'When ready' : null;
    if (!text) return availabilitySwitch(o);
    return (
      <Typography variant="body2" color="text.secondary" sx={{ minHeight: { xs: 44, md: 0 }, maxWidth: { md: 100 }, whiteSpace: 'normal', display: 'flex', alignItems: 'center' }}>
        {text}
      </Typography>
    );
  };

  const rowActions = (ontology: Ontology) => {
    if (isOntologyDeleting(ontology)) {
      return (
        <Button component={RouterLink} to={`/ontologies/${ontology.id}`} size="small" aria-label={`See progress of ${ontology.name}`} sx={{ minHeight: { xs: 44, md: 0 }, minWidth: 0, px: { xs: 0.75, md: 0 }, whiteSpace: 'nowrap' }}>
          See progress
        </Button>
      );
    }
    const blocked = deleteBlockedReason(ontology);
    const { canShare, canDelete } = rightsOn(ontology);
    return (
      <Box sx={{ display: 'flex', gap: 0.5, justifyContent: 'flex-end', '& .MuiIconButton-root': { minWidth: { xs: 44, md: 0 }, minHeight: { xs: 44, md: 0 } } }}>
        <Tooltip title="View details">
          <IconButton size="small" aria-label={`View ${ontology.name}`} onClick={() => handleView(ontology.id)}>
            <VisibilityIcon />
          </IconButton>
        </Tooltip>
        {canShare && (
          <Tooltip title="Share ontology">
            <IconButton size="small" aria-label={`Share ${ontology.name}`} onClick={() => setSharing(ontology)}>
              <ShareIcon />
            </IconButton>
          </Tooltip>
        )}
        {canDelete && (
          // Kept focusable while blocked, so the keyboard and a screen reader reach the reason.
          <Tooltip title={blocked ?? 'Delete ontology'} describeChild>
            <IconButton
              size="small"
              color={blocked ? 'default' : 'error'}
              aria-label={`Delete ${ontology.name}`}
              aria-disabled={blocked ? true : undefined}
              onClick={blocked ? undefined : () => void askToDelete(ontology)}
              sx={blocked ? { color: 'action.disabled', cursor: 'default' } : undefined}
            >
              <DeleteIcon />
            </IconButton>
          </Tooltip>
        )}
      </Box>
    );
  };

  const columns: Column<Ontology>[] = [
    {
      key: 'name',
      header: 'Name',
      render: (o) => (
        <Box sx={{ minWidth: 150 }}>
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
    { key: 'model', header: 'Semantic Model', render: (o) => wrapped(modelText(o), 110) },
    { key: 'status', header: 'Status', render: (o) => <JobStatusCompact {...ontologyJobStatus(o)} /> },
    { key: 'owner', header: 'Owner', render: (o) => <OwnerName access={o.access} /> },
    { key: 'access', header: 'Access', render: (o) => <AccessChip access={o.access} /> },
    { key: 'dataAgent', header: wrapped(AVAILABILITY_LABEL, 110), render: availability },
    { key: 'created', header: 'Created', hideBelow: 'lg', render: (o) => wrapped(<RelativeTime value={o.createdAt} interactive={false} />, 90) },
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
              {!hasProgressLine(o) && <JobStatusCompact {...ontologyJobStatus(o)} />}
            </Stack>
          </Stack>
          {o.description && (
            <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5, overflowWrap: 'anywhere' }}>
              {o.description}
            </Typography>
          )}
          {hasProgressLine(o) && (
            <Box sx={{ mt: 1.5 }}>
              <JobStatusCompact {...ontologyJobStatus(o)} fullWidth />
            </Box>
          )}
          {o.access && (
            <Stack direction="row" spacing={1} sx={{ mt: 1, alignItems: 'center' }}>
              <AccessChip access={o.access} />
              <Typography variant="body2" color="text.secondary" component="span" sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                <OwnerName access={o.access} />
              </Typography>
            </Stack>
          )}
          <Typography variant="caption" color="text.secondary" component="p" sx={{ mt: 1 }}>
            {modelText(o)}
            {!noGraphYet(o) && !isBusinessOnly(o) && ` · ${formatCount(o.nodeCount)} nodes · ${formatCount(o.relationshipCount)} relationships`}
          </Typography>
          <Typography variant="caption" color="text.secondary" component="p">
            <RelativeTime value={o.createdAt} interactive={false} />
          </Typography>
        </CardContent>
      </CardActionArea>
      <CardActions sx={{ justifyContent: 'space-between', pt: 0, flexWrap: 'wrap' }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          <Typography variant="caption" color="text.secondary">
            {AVAILABILITY_LABEL}
          </Typography>
          {availability(o)}
        </Box>
        {rowActions(o)}
      </CardActions>
    </Card>
  );

  const filtered = Boolean(search || statusFilter || ownership);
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
        subtitle={flowSubtitle(FLOW.ontology)}
        primary={newOntology}
      />

      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2} useFlexGap sx={{ mb: 2, flexWrap: 'wrap' }}>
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
        <OwnershipFilter value={ownership} onChange={setOwnership} />
      </Stack>
      <OwnershipCut truncated={truncated} />

      <ErrorBanner error={error} onRetry={() => void refetch()} />
      {failing && <ConnectionNotice>This does not stop what runs. {CATCHES_UP}</ConnectionNotice>}

      {!firstLoadDone ? (
        <ListSkeleton rows={5} />
      ) : ontologies.length === 0 && !isLoading ? (
        <EmptyState
          Icon={AccountTreeIcon}
          title={filtered ? 'No ontologies found matching your filters' : 'No ontologies found'}
          body={filtered ? 'Try another search, status or owner.' : `${flowSubtitle(FLOW.ontology)} ${canWrite ? FLOW.ontology.next : 'An administrator can create one or share one with you.'}`}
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
            isHighlighted={isOntologyDeleting}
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

      {sharing && (
        <ShareDialog
          type="ontology"
          id={sharing.id}
          name={sharing.name}
          onClose={() => setSharing(null)}
          onChanged={(shared) => sharing.access && replaceOntology({ ...sharing, access: { ...sharing.access, shared } })}
        />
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
