import { useState, useEffect, useRef, Suspense, lazy } from 'react';
import { useParams, useNavigate, useSearchParams } from 'react-router-dom';
import {
  Badge,
  Box,
  Paper,
  Chip,
  Alert,
  Stack,
  Snackbar,
  Tab,
  Tabs,
  Typography,
  useTheme,
} from '@mui/material';
import { AccountTree as AccountTreeIcon, Delete as DeleteIcon, Download as DownloadIcon, Autorenew as RebuildIcon, UploadFileOutlined as ImportIcon } from '@mui/icons-material';
import { getOntology, getOntologyGraph, exportOntologyRdf, deleteOntology, rebuildOntology } from '../services/api';
import type { Ontology, OntologyGraph, GraphNode } from '../types';
import { NodeInspector } from '../components/ontologies/NodeInspector';
import { VerifiedQueriesPanel } from '../components/ontologies/VerifiedQueriesPanel';
import { AnswerFeedbackReviewPanel } from '../components/ontologies/AnswerFeedbackReviewPanel';
import { ValueIndexStatus } from '../components/ontologies/ValueIndexStatus';
import { AVAILABILITY_LABEL, OntologyAvailabilitySwitch } from '../components/ontologies/OntologyAvailabilitySwitch';
import { OntologyBuildCard } from '../components/ontologies/build/OntologyBuildCard';
import { NO_GRAPH, deleteBlockedReason, isBuildRunning, isOntologyBuilding, ontologyDisplayStatus, skippedSearchText } from '../components/ontologies/build/buildText';
import { usePermissions } from '../hooks/usePermissions';
import { useOntologyBuildPolling } from '../hooks/useOntologyBuildPolling';
import { OntologyGraphPanel } from '../components/ontologies/business/OntologyGraphPanel';
import { ImportBusinessDialog } from '../components/ontologies/business/ImportBusinessDialog';
import { DoctorPanel } from '../components/ontologies/doctor/DoctorPanel';
import { plural } from '../components/ontologies/doctor/findingText';
import { useOntologyDoctor } from '../hooks/useOntologyDoctor';
import type { MetricGroupSelection } from '../components/ontologies/OntologyGraph';

// The Glossary tab (BO.12): its own chunk, loaded when opened.
const GlossaryPanel = lazy(() => import('../components/ontologies/business/GlossaryPanel'));

/** Page sections; the URL's `?section=` (the Graph tab when absent). */
type Section = 'graph' | 'glossary' | 'verified' | 'review' | 'doctor';
const SECTIONS: Section[] = ['graph', 'glossary', 'verified', 'review', 'doctor'];
import { APP_BAR_HEIGHT, CardSkeleton, EmptyState, ErrorBanner, PageHeader, StatusChip, useConfirm, type PageAction } from '../ui';

/** The smallest graph canvas worth drawing; below it the page scrolls instead of squashing the graph. */
const GRAPH_MIN_HEIGHT = 360;
/**
 * On a phone the toolbar takes three rows and the legend and "Not connected"
 * shelf sit below the drawing (BO.15): the panel is about one screen high, and
 * the page scrolls to it, so the drawing keeps room.
 */
const PHONE_GRAPH_MIN_HEIGHT = 720;

const BACK = { to: '/ontologies', label: 'Ontologies' };

// No PageContainer: the graph is a canvas and uses every pixel of width the
// shell gives it (the shell's <main> already pads 24 px). The page fills the
// window's height (less the top bar, the phone's bottom bar and <main>'s
// padding) as a flex column, and the graph takes whatever the header leaves,
// with a floor, so its height follows the viewport and the header, not a guess.
export default function OntologyDetailPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const theme = useTheme();
  const confirm = useConfirm();
  const { hasPermission } = usePermissions();
  const canDelete = hasPermission('ontologies:delete');
  const canWrite = hasPermission('ontologies:write');
  const canRead = hasPermission('ontologies:read');

  const [ontology, setOntology] = useState<Ontology | null>(null);
  const [graph, setGraph] = useState<OntologyGraph | null>(null);
  const [loading, setLoading] = useState(true);
  const [graphLoading, setGraphLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedNode, setSelectedNode] = useState<GraphNode | null>(null);
  const [selectedGroup, setSelectedGroup] = useState<MetricGroupSelection | null>(null);
  /** The node selected in the Physical view; the inspector's "Related datasets" moves it. */
  const [physicalSelectedId, setPhysicalSelectedId] = useState<string | null>(null);
  const [rebuilding, setRebuilding] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [searchParams, setSearchParams] = useSearchParams();
  const sectionParam = searchParams.get('section') as Section | null;
  // The Review tab (DA4.18) is for users with ontologies:write only, the Doctor tab (OD.8) needs ontologies:read.
  const tab: Section =
    sectionParam && SECTIONS.includes(sectionParam) && (sectionParam !== 'review' || canWrite) && (sectionParam !== 'doctor' || canRead) ? sectionParam : 'graph';
  // A section starts clean: the other sections' URL state is dropped.
  const setTab = (next: Section) => setSearchParams(next === 'graph' ? {} : { section: next }, { replace: true });
  const [verifiedReloadKey, setVerifiedReloadKey] = useState(0);
  /** The graph covers the window (#467): the header and tabs are hidden. */
  const [graphFullscreen, setGraphFullscreen] = useState(false);
  const [graphNoticeHeight, setGraphNoticeHeight] = useState(0);
  const [importOpen, setImportOpen] = useState(false);
  /** Bumped after an import: the graph panel loads the business model again. */
  const [businessKey, setBusinessKey] = useState(0);
  const [snackbar, setSnackbar] = useState<{
    open: boolean;
    message: string;
    severity: 'success' | 'error';
  }>({ open: false, message: '', severity: 'success' });

  // Read with the page, not with the tab: the tab's badge shows the breaking findings.
  const doctor = useOntologyDoctor(id, canRead && !!ontology && ontology.status !== 'creating');
  const breaking = doctor.overview?.latest?.counts.breaking ?? 0;

  // Fetch ontology details
  useEffect(() => {
    if (!id) return;

    const fetchOntology = async () => {
      setLoading(true);
      setError(null);
      try {
        const result = await getOntology(id);
        setOntology(result);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to load ontology');
      } finally {
        setLoading(false);
      }
    };

    fetchOntology();
  }, [id]);

  // The ontology is built in the background (#535): while it is `creating`, or
  // a build of it runs (#695), ask again silently. Once it is `ready` the effect
  // below loads the graph; a failed or partial build keeps its card. A failed
  // refresh is ignored and tried again.
  useOntologyBuildPolling(Boolean(id) && !!ontology && isOntologyBuilding(ontology), async () => {
    if (!id) return;
    try {
      const result = await getOntology(id);
      // Ignore an answer for an ontology the page has since left.
      setOntology((prev) => (prev && prev.id === result.id ? result : prev));
    } catch {
      // Keep the last state; the next tick asks again.
    }
  });

  // A build that ran behind the open tabs ended: what they show is out of date.
  const buildingBehindTabs = !!ontology && ontology.status !== 'creating' && isBuildRunning(ontology.build);
  const wasBuildingBehindTabs = useRef(false);
  const reloadDoctor = doctor.reload;
  useEffect(() => {
    if (wasBuildingBehindTabs.current && !buildingBehindTabs) {
      setBusinessKey((k) => k + 1);
      setVerifiedReloadKey((k) => k + 1);
      void reloadDoctor();
    }
    wasBuildingBehindTabs.current = buildingBehindTabs;
  }, [buildingBehindTabs, reloadDoctor]);

  // Fetch graph data (only if ontology is ready). Keyed on what changes the
  // graph, so polling a rebuild does not download it again on every tick.
  const graphVersion = ontology?.status === 'ready' ? `${ontology.id} ${ontology.updatedAt} ${ontology.build?.finishedAt ?? ''}` : null;
  useEffect(() => {
    if (!id || !graphVersion) {
      setGraph(null);
      return;
    }

    const fetchGraph = async () => {
      setGraphLoading(true);
      try {
        const result = await getOntologyGraph(id);
        setGraph(result);
      } catch (err) {
        console.error('Failed to load graph:', err);
        setError(err instanceof Error ? err.message : 'Failed to load graph');
      } finally {
        setGraphLoading(false);
      }
    };

    fetchGraph();
  }, [id, graphVersion]);

  const handleNodeClick = (node: GraphNode) => {
    setSelectedGroup(null);
    setSelectedNode(node);
  };

  const handleMetricGroupClick = (group: MetricGroupSelection) => {
    setSelectedNode(null);
    setSelectedGroup(group);
  };

  const handleSelectRelated = (node: GraphNode) => {
    setSelectedGroup(null);
    setSelectedNode(node);
    setPhysicalSelectedId(node.id);
  };

  const closeInspector = () => {
    setSelectedNode(null);
    setSelectedGroup(null);
  };

  const handleExportRdf = async () => {
    if (!ontology) return;

    setExporting(true);
    try {
      const result = await exportOntologyRdf(ontology.id);

      const blob = new Blob([result.rdf], { type: 'text/turtle' });
      const url = window.URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `${ontology.name.replace(/[^a-z0-9]/gi, '_').toLowerCase()}.ttl`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.URL.revokeObjectURL(url);

      setSnackbar({ open: true, message: 'RDF exported successfully', severity: 'success' });
    } catch (err) {
      setSnackbar({
        open: true,
        message: err instanceof Error ? err.message : 'Failed to export RDF',
        severity: 'error',
      });
    } finally {
      setExporting(false);
    }
  };

  const handleDelete = async () => {
    if (!ontology) return;
    const ok = await confirm({
      title: 'Delete ontology?',
      body: `Are you sure you want to delete the ontology "${ontology.name}"? This action cannot be undone.`,
      confirmLabel: 'Delete',
      destructive: true,
    });
    if (!ok) return;
    setDeleting(true);
    try {
      await deleteOntology(ontology.id);
      navigate('/ontologies');
    } catch (err) {
      setDeleting(false);
      setSnackbar({
        open: true,
        message: err instanceof Error ? err.message : 'Failed to delete ontology',
        severity: 'error',
      });
    }
  };

  const handleRebuild = async () => {
    if (!ontology) return;
    const ok = await confirm({
      title: 'Rebuild ontology graph?',
      body: `The graph of "${ontology.name}" is deleted and loaded again from the semantic model "${ontology.semanticModel?.name ?? 'Unknown'}", with its metrics and model context. Chats and preferences are kept. Questions asked while it rebuilds may fail.`,
      confirmLabel: 'Rebuild',
    });
    if (!ok) return;
    setRebuilding(true);
    setSelectedNode(null);
    try {
      const { verifiedQueries, ...result } = await rebuildOntology(ontology.id);
      setOntology(result);
      // A rebuild can start a check-up of its own.
      void doctor.reload();
      const disabled = verifiedQueries?.disabled.length ?? 0;
      if (verifiedQueries) setVerifiedReloadKey((k) => k + 1);
      setSnackbar(
        result.status !== 'ready'
          ? { open: true, message: result.errorMessage || 'Rebuild failed', severity: 'error' }
          : disabled > 0
            ? {
                open: true,
                message: `Ontology graph rebuilt. ${disabled} verified ${disabled === 1 ? 'query no longer runs and was' : 'queries no longer run and were'} disabled: see Verified queries.`,
                severity: 'error',
              }
            : { open: true, message: 'Ontology graph rebuilt', severity: 'success' },
      );
    } catch (err) {
      setSnackbar({
        open: true,
        message: err instanceof Error ? err.message : 'Failed to rebuild ontology',
        severity: 'error',
      });
    } finally {
      setRebuilding(false);
    }
  };

  // The window's height less what sits around the page: the top bar (its toolbar
  // plus a 1 px border on a phone; `APP_BAR_HEIGHT` includes it from `sm` up)
  // and <main>'s padding (its bottom padding on a phone also clears the bottom bar).
  const phoneToolbar = typeof theme.mixins.toolbar.minHeight === 'number' ? theme.mixins.toolbar.minHeight : APP_BAR_HEIGHT;
  // A notice above the graph (#508) adds its height to the page and the panel, so the graph keeps its own.
  const noticeExtra = tab === 'graph' && !graphFullscreen ? graphNoticeHeight : 0;
  const pageMinHeight = {
    xs: `calc(100dvh - ${phoneToolbar + 1}px - ${theme.spacing(3)} - ${theme.spacing(10)} + ${noticeExtra}px)`,
    sm: `calc(100dvh - ${APP_BAR_HEIGHT}px - ${theme.spacing(3)} - ${theme.spacing(3)} + ${noticeExtra}px)`,
  };

  if (loading) {
    return (
      <Box>
        <PageHeader back={BACK} title="Ontology" />
        <CardSkeleton rows={1} />
      </Box>
    );
  }

  if (!ontology) {
    return (
      <Box>
        <PageHeader back={BACK} title="Ontology" />
        <ErrorBanner error={error ?? 'Ontology not found'} />
      </Box>
    );
  }

  const build = ontology.build ?? null;
  const buildRunning = isBuildRunning(build);
  /** Its first build is running: no graph to count or to offer yet. */
  const firstBuild = buildRunning && build.kind === 'create';

  const skippedSearch = ontology.status === 'ready' ? skippedSearchText(build) : null;

  const actions: PageAction[] = [
    {
      key: 'export',
      label: exporting ? 'Exporting...' : 'Export to RDF',
      Icon: DownloadIcon,
      onClick: () => void handleExportRdf(),
      disabled: exporting,
      hidden: ontology.status !== 'ready',
    },
    {
      key: 'import',
      label: 'Import business model',
      Icon: ImportIcon,
      onClick: () => setImportOpen(true),
      hidden: !canWrite || ontology.status !== 'ready',
    },
    {
      key: 'rebuild',
      label: rebuilding || buildRunning ? 'Rebuilding...' : 'Rebuild',
      Icon: RebuildIcon,
      onClick: () => void handleRebuild(),
      disabled: rebuilding || buildRunning,
      hidden: !canWrite || ontology.status === 'creating',
    },
    {
      key: 'delete',
      label: 'Delete',
      Icon: DeleteIcon,
      color: 'error',
      onClick: () => void handleDelete(),
      disabled: deleting || deleteBlockedReason(ontology) !== null,
      hidden: !canDelete,
    },
  ];

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', minHeight: pageMinHeight, minWidth: 0 }}>
      {/* Hidden, not unmounted, while the graph is in full screen. */}
      <Box sx={{ display: graphFullscreen ? 'none' : 'contents' }} data-testid="ontology-page-chrome">
      <PageHeader back={BACK} title={ontology.name} subtitle={ontology.description ?? undefined} actions={actions}>
        <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap', alignItems: 'center' }}>
          <StatusChip status={ontologyDisplayStatus(ontology)} size="medium" />
          {ontology.status === 'ready' && <Chip label={`Nodes: ${ontology.nodeCount}`} variant="outlined" />}
          {ontology.status === 'ready' && <Chip label={`Relationships: ${ontology.relationshipCount}`} variant="outlined" />}
          <Chip label={`Model: ${ontology.semanticModel?.name || 'Unknown'}`} variant="outlined" sx={{ maxWidth: '100%' }} />
          {ontology.status === 'ready' && (
            <ValueIndexStatus
              ontologyId={ontology.id}
              canRefresh={canWrite}
              reloadKey={ontology.updatedAt}
              onError={(message) => setSnackbar({ open: true, message, severity: 'error' })}
            />
          )}
          {!firstBuild && (
            <Box sx={{ display: 'inline-flex', alignItems: 'center', gap: 1 }}>
              <Typography variant="body2" color="text.secondary">
                {AVAILABILITY_LABEL}
              </Typography>
              <OntologyAvailabilitySwitch
                ontology={ontology}
                canWrite={canWrite}
                onChanged={(updated) => setOntology((prev) => (prev ? { ...prev, ...updated } : updated))}
                onError={(message) => setSnackbar({ open: true, message, severity: 'error' })}
              />
            </Box>
          )}
        </Stack>
      </PageHeader>

      {/* A graph that failed to load, with the ontology itself loaded. */}
      <ErrorBanner error={error} onClose={() => setError(null)} />

      {/* The card says why a recorded build failed. */}
      {ontology.status === 'failed' && ontology.errorMessage && build?.status !== 'failed' && <ErrorBanner error={ontology.errorMessage} />}

      {build && build.status !== 'completed' && <OntologyBuildCard build={build} opensWhenDone={ontology.status === 'creating'} />}

      {skippedSearch && (
        <Alert severity="info" sx={{ mb: 2 }}>
          {skippedSearch}
        </Alert>
      )}

      {ontology.status === 'creating' && !buildRunning && (
        <Alert severity="info" sx={{ mb: 2 }}>
          The ontology is being built. This can take a few minutes for a large model. This page updates when it is ready.
        </Alert>
      )}

      {ontology.status !== 'creating' && (
        <Tabs
          value={tab}
          onChange={(_e, value: Section) => setTab(value)}
          variant="scrollable"
          allowScrollButtonsMobile
          aria-label="Ontology sections"
          sx={{ flex: 'none', mb: 1, borderBottom: 1, borderColor: 'divider' }}
        >
          <Tab value="graph" label="Graph" />
          <Tab value="glossary" label="Glossary" />
          <Tab value="verified" label="Verified queries" />
          {canWrite && <Tab value="review" label="Review" />}
          {canRead && (
            <Tab
              value="doctor"
              aria-label={breaking > 0 ? `Doctor, ${plural(breaking, 'breaking finding')}` : undefined}
              label={
                <Badge badgeContent={breaking} color="error" sx={{ pr: breaking > 0 ? 1.5 : 0 }}>
                  Doctor
                </Badge>
              }
            />
          )}
        </Tabs>
      )}
      </Box>

      {tab === 'glossary' && ontology.status !== 'creating' && (
        <Suspense fallback={<CardSkeleton rows={3} />}>
          <GlossaryPanel
            ontologyId={ontology.id}
            ontologyName={ontology.name}
            q={searchParams.get('gq') ?? ''}
            onSearch={(gq) => setSearchParams(gq ? { section: 'glossary', gq } : { section: 'glossary' }, { replace: true })}
            onOpenConcept={(name) => setSearchParams({ concept: name })}
          />
        </Suspense>
      )}

      {tab === 'verified' && ontology.status !== 'creating' && (
        <VerifiedQueriesPanel
          ontologyId={ontology.id}
          canWrite={canWrite}
          reloadKey={verifiedReloadKey}
          linkedId={searchParams.get('query')}
          editLinked={searchParams.get('edit') === '1'}
          onLinkRead={() =>
            setSearchParams(
              (cur) => {
                const next = new URLSearchParams(cur);
                next.delete('edit');
                return next;
              },
              { replace: true },
            )
          }
          onNotify={(message, severity) => setSnackbar({ open: true, message, severity })}
        />
      )}

      {tab === 'review' && ontology.status !== 'creating' && (
        <AnswerFeedbackReviewPanel
          ontologyId={ontology.id}
          onNotify={(message, severity) => setSnackbar({ open: true, message, severity })}
          onVerifiedQuerySaved={() => setVerifiedReloadKey((k) => k + 1)}
        />
      )}

      {tab === 'doctor' && ontology.status !== 'creating' && (
        <DoctorPanel
          ontologyId={ontology.id}
          semanticModelId={ontology.semanticModelId}
          doctor={doctor}
          hasPermission={hasPermission}
          onRebuild={() => void handleRebuild()}
          rebuilding={rebuilding}
          onNotify={(message, severity) => setSnackbar({ open: true, message, severity })}
        />
      )}

      {tab === 'graph' && ontology.status === 'failed' && <EmptyState Icon={AccountTreeIcon} {...NO_GRAPH} />}

      {tab === 'graph' && ontology.status === 'ready' && (
        <>
          {/* Takes the height the header leaves, never less than the floor. */}
          <Paper
            variant="outlined"
            sx={{ position: 'relative', flex: '1 1 auto', minHeight: { xs: PHONE_GRAPH_MIN_HEIGHT + noticeExtra, sm: GRAPH_MIN_HEIGHT + noticeExtra }, overflow: 'hidden', display: 'flex', flexDirection: 'column' }}
          >
            <Box sx={{ flex: '1 1 0', minHeight: 0, position: 'relative' }}>
              <Box sx={{ position: 'absolute', inset: 0 }}>
                <OntologyGraphPanel
                  key={businessKey}
                  ontologyId={ontology.id}
                  semanticModelId={ontology.semanticModelId}
                  canWrite={canWrite}
                  graph={graph}
                  graphLoading={graphLoading}
                  semanticModelName={ontology.semanticModel?.name ?? null}
                  onPhysicalNodeClick={handleNodeClick}
                  onMetricGroupClick={handleMetricGroupClick}
                  physicalSelectedId={physicalSelectedId}
                  onPhysicalSelectionChange={setPhysicalSelectedId}
                  ontologyName={ontology.name}
                  onFullscreenChange={setGraphFullscreen}
                  onNoticeHeightChange={setGraphNoticeHeight}
                />
              </Box>
            </Box>
          </Paper>

          {/* Node Inspector Drawer */}
          <NodeInspector
            node={selectedNode}
            group={selectedGroup}
            graph={graph}
            open={!!selectedNode || !!selectedGroup}
            onClose={closeInspector}
            onSelectNode={handleSelectRelated}
          />
        </>
      )}

      {canWrite && (
        <ImportBusinessDialog
          open={importOpen}
          ontologyId={ontology.id}
          onClose={() => setImportOpen(false)}
          onImported={(result) => {
            setBusinessKey((k) => k + 1);
            setSnackbar({
              open: true,
              message: `Imported: ${result.added.length} added, ${result.changed.length} changed, ${result.removed.length} removed`,
              severity: 'success',
            });
          }}
        />
      )}

      <Snackbar
        open={snackbar.open}
        autoHideDuration={4000}
        onClose={() => setSnackbar((prev) => ({ ...prev, open: false }))}
      >
        <Alert
          onClose={() => setSnackbar((prev) => ({ ...prev, open: false }))}
          severity={snackbar.severity}
          variant="filled"
          sx={{ width: '100%' }}
        >
          {snackbar.message}
        </Alert>
      </Snackbar>
    </Box>
  );
}
