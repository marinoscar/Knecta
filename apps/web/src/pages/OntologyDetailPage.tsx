import { useState, useCallback, useEffect, useMemo, useRef, Suspense, lazy, useContext } from 'react';
import { Link as RouterLink, useLocation, useParams, useNavigate, useSearchParams } from 'react-router-dom';
import {
  Badge,
  Box,
  Button,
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
import { AccountTree as AccountTreeIcon, PersonAddAltOutlined as ShareIcon, Delete as DeleteIcon, Download as DownloadIcon, Autorenew as RebuildIcon, LinkOutlined as ConnectIcon, UploadFileOutlined as ImportIcon } from '@mui/icons-material';
import { ontologyExcelSubject, ontologyFileSubject } from '../components/excel/excelSubject';
import { useExcelPanel } from '../components/excel/useExcelPanel';
import { ExportOntologyDialog, type ExportScope } from '../components/ontologies/package/ExportOntologyDialog';
import { usePackageExport } from '../components/ontologies/package/usePackageExport';
import { getOntology, continueOntologyDeletion, exportOntologyRdf, rebuildOntology, retryOntologyBuild } from '../services/api';
import { ItemNotFound } from '../components/access/ItemNotFound';
import { hasErrorCode, hasErrorStatus } from '../services/errorCodes';
import type { Ontology } from '../types';
import { VerifiedQueriesPanel } from '../components/ontologies/VerifiedQueriesPanel';
import { AnswerFeedbackReviewPanel } from '../components/ontologies/AnswerFeedbackReviewPanel';
import { ValueIndexStatus } from '../components/ontologies/ValueIndexStatus';
import { AVAILABILITY_LABEL, OntologyAvailabilitySwitch } from '../components/ontologies/OntologyAvailabilitySwitch';
import { BudgetRetryButton } from '../components/ai-usage/BudgetRetryButton';
import { OntologyBuildCard } from '../components/ontologies/build/OntologyBuildCard';
import { BuildReportAlert } from '../components/ontologies/build/BuildReportAlert';
import { BUILD_CONNECTION_LOST, NO_GRAPH, buildStartError, deleteBlockedReason, formatCount, isBuildRunning, isOntologyBuilding, ontologyDisplayStatus, rebuildLabel, retryStepNumber, skippedSearchText, stoppedAtBudget } from '../components/ontologies/build/buildText';
import { OntologyDeletionCard } from '../components/ontologies/deletion/OntologyDeletionCard';
import { DELETION_TEXT, STOPPED_DELETION_POLL_MS, deletionDisplayStatus, isDeletionRunning, isDeletionStopped, isOntologyDeleting, startedText } from '../components/ontologies/deletion/deletionText';
import { useDeleteOntology } from '../hooks/useDeleteOntology';
import { usePermissions } from '../hooks/usePermissions';
import { AccessChip } from '../components/access/AccessChip';
import { ShareDialog } from '../components/access/ShareDialog';
import { useItemAccess } from '../components/access/useItemAccess';
import { POLL_MS, usePolling } from '../hooks/usePolling';
import { OntologyGraphPanel } from '../components/ontologies/business/OntologyGraphPanel';
import { BUSINESS_ONLY, BusinessIcon, NO_DATA_CONNECTED, STARTS_WITH_DATA, WaitsForData, isBusinessOnly } from '../components/ontologies/businessOnly';
import { OntologyCounts } from '../components/ontologies/OntologyCounts';
import { OntologyDataFlow } from '../components/ontologies/OntologyDataFlow';
import { ConnectDataDialog } from '../components/ontologies/connect/ConnectDataDialog';
import { ConnectedBanner, connectedResultOf } from '../components/ontologies/connect/ConnectedBanner';
import { CONNECT_DATA } from '../components/ontologies/connect/connectText';
import { CHOOSE_MODEL } from '../components/ontologies/DataSteps';
import { AuthContext } from '../contexts/AuthContext';
import { download as downloadBusiness } from '../components/ontologies/business/downloads';
import { rememberFileModel } from '../components/ontologies/fileModelName';
import { linksLeftOut } from '../components/excel/DataLinks';
import type { ExcelJob } from '../services/excelWorkbooks';
import { takePendingImport } from '../components/ontologies/pendingImport';
import { DoctorPanel } from '../components/ontologies/doctor/DoctorPanel';
import { doctorJobStatus } from '../components/ontologies/doctor/doctorProgressText';
import { plural } from '../components/ontologies/doctor/findingText';
import { gapDrawerParams } from '../components/ontologies/data-gaps/dataGapPaths';
import { useBusinessCounts } from '../hooks/useBusinessCounts';
import { useOntologyDoctor } from '../hooks/useOntologyDoctor';
import { useDatasetConnections } from '../hooks/useDatasetConnections';

// The Glossary tab (BO.12): its own chunk, loaded when opened.
const GlossaryPanel = lazy(() => import('../components/ontologies/business/GlossaryPanel'));
// The Data gaps tab (#1235) and the History tab (#1176), the same.
const DataGapsPanel = lazy(() => import('../components/ontologies/data-gaps/DataGapsPanel'));
const BusinessHistoryPanel = lazy(() => import('../components/ontologies/business/BusinessHistoryPanel'));

/** Page sections; the URL's `?section=` (the Graph tab when absent). */
type Section = 'graph' | 'glossary' | 'gaps' | 'verified' | 'review' | 'history' | 'doctor';
const SECTIONS: Section[] = ['graph', 'glossary', 'gaps', 'verified', 'review', 'history', 'doctor'];
import { APP_BAR_HEIGHT, CardSkeleton, ConnectionNotice, EmptyState, ErrorBanner, JobStatusCompact, PageHeader, StatusChip, useConfirm, type PageAction, useDisplayTimeZone } from '../ui';

/**
 * The lowest graph panel; below it the page scrolls instead of squashing the
 * drawing. The toolbar (up to three rows) and the legend take their height
 * from it, and under `md` the "Not connected" shelf too, so the drawing keeps
 * about 250 px or more. On a phone the panel is about one screen high (BO.15).
 */
const GRAPH_MIN_HEIGHT = { xs: 720, sm: 620, md: 500 };

/** How long the page shows what a rebuild reported, also to a person who left while it ran. */
const REPORT_SHOWN_MS = 24 * 60 * 60 * 1000;

const BACK = { to: '/ontologies', label: 'Ontologies' };

/** Beside the name of a tab whose work runs; the tab's accessible name says it in words. */
function RunningMark() {
  return (
    <RebuildIcon
      aria-hidden
      data-testid="tab-running-mark"
      color="primary"
      sx={{
        ml: 0.75,
        fontSize: 18,
        animation: 'tab-running-spin 2s linear infinite',
        '@keyframes tab-running-spin': { to: { transform: 'rotate(360deg)' } },
        '@media (prefers-reduced-motion: reduce)': { animation: 'none' },
      }}
    />
  );
}

// No PageContainer: the graph is a canvas and uses every pixel of width the
// shell gives it (the shell's <main> already pads 24 px). The page fills the
// window's height (less the top bar, the phone's bottom bar and <main>'s
// padding) as a flex column, and the graph takes whatever the header leaves,
// with a floor, so its height follows the viewport and the header, not a guess.
export default function OntologyDetailPage() {
  // The deletion or run lines below hold times in the display zone
  useDisplayTimeZone();
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const theme = useTheme();
  const confirm = useConfirm();
  const { hasPermission } = usePermissions();
  const [ontology, setOntology] = useState<Ontology | null>(null);
  const { canDelete, canEdit: canWrite, canShare, can } = useItemAccess('ontology', ontology);
  const canRead = hasPermission('ontologies:read');
  const canConnect = canWrite && hasPermission('semantic_models:read');
  const [shareOpen, setShareOpen] = useState(false);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  /** The API answered 404: no such ontology, or none this person has access to. */
  const [missing, setMissing] = useState(false);
  const [startingBuild, setStartingBuild] = useState<'rebuild' | 'retry' | null>(null);
  const rebuilding = startingBuild !== null;
  const [exportOpen, setExportOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [searchParams, setSearchParams] = useSearchParams();
  const sectionParam = searchParams.get('section') as Section | null;
  // The Review tab (DA4.18) is for users with ontologies:write only, the Data gaps (#1235), History (#1176) and Doctor (OD.8) tabs need ontologies:read.
  const tab: Section =
    sectionParam && SECTIONS.includes(sectionParam) && (sectionParam !== 'review' || canWrite) && (!['gaps', 'history', 'doctor'].includes(sectionParam) || canRead) ? sectionParam : 'graph';
  // A section starts clean: the other sections' URL state is dropped.
  const setTab = (next: Section) => setSearchParams(next === 'graph' ? {} : { section: next }, { replace: true });
  const [verifiedReloadKey, setVerifiedReloadKey] = useState(0);
  /** The graph covers the window (#467): the header and tabs are hidden. */
  const [graphFullscreen, setGraphFullscreen] = useState(false);
  const [graphNoticeHeight, setGraphNoticeHeight] = useState(0);
  const [connectOpen, setConnectOpen] = useState(false);
  // "Connect data" asked for by a link of this page, from a concept (#1509).
  useEffect(() => {
    if (searchParams.get('connect') !== 'data') return;
    setConnectOpen(true);
    setSearchParams((params) => { params.delete('connect'); return params; }, { replace: true });
  }, [searchParams, setSearchParams]);
  /** The ontology whose steps to data the person closed on a phone: until the next visit (#1507). */
  const [stepsClosedFor, setStepsClosedFor] = useState<string | null>(null);
  const [graphContentHeight, setGraphContentHeight] = useState(0);
  /** The YAML or JSON file "New ontology" left for this ontology (#1295): its import opens by itself. */
  const [pendingFile, setPendingFile] = useState<{ id: string; file: File } | null>(null);
  useEffect(() => {
    if (!id) return;
    const file = takePendingImport(id);
    if (file) setPendingFile({ id, file });
  }, [id]);
  /** The ontology whose build was started here by "Connect data": when it ends well, the matches come next. */
  const matchNext = useRef<string | null>(null);
  /** What "Connect concepts to data" just wrote. Taken once: a tab of the page changes the address. */
  const location = useLocation();
  const [connectedData, setConnectedData] = useState(() => ({ id, result: connectedResultOf(location.state) }));
  // The browser keeps the state of a visit over a reload: a closed banner must not come back.
  const closeConnected = () => {
    setConnectedData({ id, result: null });
    navigate({ search: location.search }, { replace: true, state: null });
  };
  /** Bumped after an import, a restore and when a build ends: the graph panel and the history load everything again. */
  const [businessKey, setBusinessKey] = useState(0);
  /** End time of the build whose report the person closed. */
  const [closedReport, setClosedReport] = useState<string | null>(null);
  const [snackbar, setSnackbar] = useState<{
    open: boolean;
    message: string;
    severity: 'success' | 'warning' | 'error';
  }>({ open: false, message: '', severity: 'success' });

  // Several connections (#648): named where one could not be read.
  const connections = useDatasetConnections(ontology);

  // Started from the business (#1229): concepts and no data, so nothing about data is asked.
  const businessOnly = isBusinessOnly(ontology);
  /** Bumped after a write in the graph panel that can change the counts of the header. */
  const [conceptsKey, setConceptsKey] = useState(0);
  const businessCounts = useBusinessCounts(id, ontology?.status === 'ready', `${businessKey}:${conceptsKey}`);

  // Read with the page, not with the tab: the tab's badge shows the breaking findings.
  const excelSubject = useMemo(() => ontologyExcelSubject(id ?? '', ontology?.name ?? ''), [id, ontology?.name]);
  const fileSubject = useMemo(() => ontologyFileSubject(id ?? '', ontology?.name ?? ''), [id, ontology?.name]);
  const importable = canWrite && ontology?.status === 'ready' && ontology.id === id && !isBuildRunning(ontology.build ?? null);
  const userId = useContext(AuthContext)?.user?.id;
  /** The data links an import left out are said on its card, with the way to connect. */
  const importNote = (job: ExcelJob) => {
    const left = linksLeftOut(job.jobId, job.report);
    if (!left) return null;
    return {
      text: `${plural(left, 'data link was', 'data links were')} not imported. ${businessOnly ? 'Choose a semantic model to connect your concepts.' : 'You can connect your concepts to data in Knecta.'}`,
      action: businessOnly ? (
        <Button variant="outlined" onClick={() => setConnectOpen(true)}>
          {CHOOSE_MODEL}
        </Button>
      ) : (
        <Button variant="outlined" component={RouterLink} to={`/ontologies/${id}/connect`}>
          {CONNECT_DATA}
        </Button>
      ),
    };
  };
  const onImportSeen = useCallback(
    (job: ExcelJob) => {
      if (userId && id && job.report?.dataLinks) rememberFileModel(userId, id, job.report.dataLinks.file?.name ?? null, job.progress.startedAt);
    },
    [userId, id],
  );
  const panel = {
    enabled: canRead && !!ontology && ontology.id === id && ontology.status !== 'deleting',
    canImport: importable,
    // Everything that shows the layer reads it again
    onImported: () => {
      setBusinessKey((k) => k + 1);
      setConceptsKey((k) => k + 1);
    },
    importNote,
    onImportSeen,
  };
  const exportFile = (scope: ExportScope, format: 'yaml' | 'json') =>
    void downloadBusiness({ scope, format }, { ontologyId: id ?? '', semanticModelId: ontology?.semanticModelId }).catch(() =>
      setSnackbar({
        open: true,
        message: `The ${scope === 'ontology' ? 'ontology' : scope === 'mapping' ? 'data links' : 'semantic model'} could not be exported`,
        severity: 'error',
      }),
    );
  /** The model behind the ontology, as the export sees it. */
  const exportModel = !ontology || businessOnly
    ? null
    : (ontology.semanticModel && 'hidden' in ontology.semanticModel) || !ontology.semanticModelId
      ? ('hidden' as const)
      : { id: ontology.semanticModelId, name: ontology.semanticModel?.name ?? 'Semantic model' };
  const packageExport = usePackageExport(id ?? '', ontology?.name ?? '', {
    enabled: canRead && !!ontology && ontology.id === id && ontology.status !== 'deleting' && hasPermission('semantic_models:read'),
    modelName: exportModel && exportModel !== 'hidden' ? exportModel.name : null,
    withoutLinks: businessCounts?.withData === 0,
  });
  const closeExport = useCallback(() => setExportOpen(false), []);
  const excel = useExcelPanel(excelSubject, { ...panel, onYaml: () => yaml.openImport() });
  const yaml = useExcelPanel(fileSubject, {
    ...panel,
    onExcel: () => excel.openImport(),
    onExport: () => exportFile('ontology', 'yaml'),
  });
  // "New ontology" with a YAML or JSON file: it is checked as soon as the page can import
  const { openWithFile } = yaml;
  useEffect(() => {
    if (!importable || pendingFile?.id !== id) return;
    openWithFile(pendingFile!.file);
    setPendingFile(null);
  }, [importable, pendingFile, id, openWithFile]);
  const doctor = useOntologyDoctor(id, canRead && !!ontology && !businessOnly && ontology.status !== 'creating' && ontology.status !== 'deleting');
  const breaking = doctor.overview?.latest?.counts.breaking ?? 0;
  const checkUp = doctor.overview?.live ?? null;
  const doctorMarks = [checkUp && 'check-up running', breaking > 0 && plural(breaking, 'breaking finding')].filter(Boolean);

  /** Raised by every read and every change, and when the page goes, so a late answer never undoes a newer one. */
  const readSeq = useRef(0);
  /** The ontology the page has shown as `deleting`: a 404 on it is the end of the deletion (#751). */
  const seenDeleting = useRef<{ id: string; name: string; businessOnly: boolean } | null>(null);
  /** Put what the API returned after a change in place. */
  const applyChange = (next: Ontology) => {
    readSeq.current += 1;
    setOntology((prev) => (prev && prev.id === next.id ? next : prev));
  };
  const deletingNow = ontology !== null && isOntologyDeleting(ontology);
  useEffect(() => {
    if (ontology && deletingNow) seenDeleting.current = { id: ontology.id, name: ontology.name, businessOnly };
  }, [ontology, deletingNow, businessOnly]);
  /** The ontology is gone after the page showed its deletion: back to the list, which says so. Once only. */
  const leaveIfDeleted = useCallback(
    (err: unknown): boolean => {
      const seen = seenDeleting.current;
      if (!seen || seen.id !== id || !hasErrorStatus(err, 404)) return false;
      seenDeleting.current = null;
      navigate('/ontologies', { replace: true, state: { deletedOntology: seen.name, ...(seen.businessOnly && { businessOnly: true }) } });
      return true;
    },
    [id, navigate],
  );

  // Fetch ontology details
  useEffect(() => {
    if (!id) return;

    const fetchOntology = async () => {
      const seq = ++readSeq.current;
      setLoading(true);
      setError(null);
      setMissing(false);
      try {
        const result = await getOntology(id);
        if (seq !== readSeq.current) return;
        setOntology(result);
      } catch (err) {
        if (seq !== readSeq.current || leaveIfDeleted(err)) return;
        setMissing(hasErrorStatus(err, 404));
        setError(err instanceof Error ? err.message : 'Failed to load ontology');
      }
      setLoading(false);
    };

    void fetchOntology();
    return () => {
      readSeq.current += 1;
    };
    // `leaveIfDeleted` changes only with `id`; a new `navigate` must not load the page again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  /** Reads the ontology again behind what is on screen, and rejects when that failed. */
  const poll = async () => {
    if (!id) return;
    const seq = ++readSeq.current;
    try {
      const result = await getOntology(id);
      if (seq !== readSeq.current) return;
      // Someone else continued the deletion: the focused button of the card goes, so the card takes the focus.
      if (ontology && isDeletionStopped(ontology) && isDeletionRunning(result) && buildCardRef.current?.contains(document.activeElement)) {
        setBuildsStarted((n) => n + 1);
      }
      // Ignore an answer for an ontology the page has since left.
      setOntology((prev) => (prev && prev.id === result.id ? result : prev));
    } catch (err) {
      if (leaveIfDeleted(err) || seq !== readSeq.current) return;
      if (!hasErrorStatus(err, 404)) throw err;
      // Deleted while nobody looked, for example in a hidden tab: there is nothing left to follow.
      setOntology(null);
      setMissing(true);
    }
  };
  /** Once, after a change; a failure keeps the last state. */
  const refresh = () => poll().catch(() => undefined);

  // The ontology is built in the background (#535): while it is `creating`, or
  // a build of it runs (#695), ask again silently. Once it is `ready` the graph
  // panel loads its data; a failed or partial build keeps its card. A failed
  // poll keeps the last state and is tried again. A deletion that runs is followed the
  // same way (#751), until the API no longer has the ontology; one that stopped
  // slowly, because someone else may continue it.
  const somethingRuns = !!ontology && (isOntologyBuilding(ontology) || isDeletionRunning(ontology));
  const { failing, lastSuccessAt } = usePolling(poll, {
    active: Boolean(id) && !!ontology && (somethingRuns || isDeletionStopped(ontology)),
    intervalMs: somethingRuns ? POLL_MS : STOPPED_DELETION_POLL_MS,
  });

  // A build ended behind the open tabs (seen running, or found with a new end
  // time): what they show is out of date. Not `updatedAt`: the Data Agent
  // switch changes it too, and the graph would lose its centre and selection.
  const shownId = ontology && ontology.status !== 'creating' && !deletingNow ? ontology.id : null;
  const buildingBehindTabs = isBuildRunning(ontology?.build);
  const buildEndedAt = ontology?.build?.finishedAt ?? null;
  /** The build the tabs show; `endedAt` is undefined while a newer one runs. */
  const shownBuild = useRef<{ id: string; endedAt: string | null | undefined } | null>(null);
  const reloadDoctor = doctor.reload;
  useEffect(() => {
    const before = shownBuild.current;
    shownBuild.current = shownId ? { id: shownId, endedAt: buildingBehindTabs ? undefined : buildEndedAt } : null;
    if (!shownId || buildingBehindTabs || before?.id !== shownId || before.endedAt === buildEndedAt) return;
    // A new key mounts the graph panel again, which loads the data graph too.
    setBusinessKey((k) => k + 1);
    setVerifiedReloadKey((k) => k + 1);
    void reloadDoctor();
  }, [shownId, buildingBehindTabs, buildEndedAt, reloadDoctor]);

  // A rebuild or a retry this page followed ended well: say so. One that failed or lost a part says it on its card.
  const followedBuild = useRef<string | null>(null);
  useEffect(() => {
    if (!ontology) return;
    if (isOntologyBuilding(ontology)) {
      followedBuild.current = ontology.id;
      return;
    }
    const followed = followedBuild.current === ontology.id;
    followedBuild.current = null;
    // A build that lost a part keeps the person here, where its card names the step and offers another try.
    const toMatches = matchNext.current === ontology.id && ontology.status === 'ready' && ontology.build?.status !== 'partial';
    if (toMatches) {
      matchNext.current = null;
      navigate(`/ontologies/${ontology.id}/connect`);
      return;
    }
    if (!followed || ontology.status !== 'ready' || ontology.build?.status !== 'completed' || ontology.build.kind === 'create') return;
    setSnackbar({ open: true, message: ontology.build.kind === 'rebuild' ? 'Ontology graph rebuilt' : 'The build is complete', severity: 'success' });
    // A new `navigate` must not say it again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ontology]);

  // A build started here: show its card, also from far down a tab.
  const buildCardRef = useRef<HTMLDivElement>(null);
  const [buildsStarted, setBuildsStarted] = useState(0);
  /** Raised when the Doctor starts a refresh of the stored values. */
  const [valuesReloadKey, setValuesReloadKey] = useState(0);
  useEffect(() => {
    if (buildsStarted > 0) buildCardRef.current?.focus();
  }, [buildsStarted]);

  /** The person asked for the graph while another tab was open: shown once it is mounted. */
  const wantGraph = useRef(false);
  const graphRef = useRef<HTMLDivElement>(null);
  const showGraph = () => {
    if (!wantGraph.current || !graphRef.current) return;
    wantGraph.current = false;
    graphRef.current.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
    graphRef.current.focus({ preventScroll: true });
  };
  useEffect(() => {
    if (tab === 'graph') showGraph();
  }, [tab]);

  /** Starts a rebuild or a retry; it runs in the background and the page follows it. */
  const starting = useRef(false);
  const startBuild = async (kind: 'rebuild' | 'retry') => {
    // A second click before the button is disabled.
    if (!ontology || starting.current) return;
    starting.current = true;
    setStartingBuild(kind);
    try {
      const result = await (kind === 'retry' ? retryOntologyBuild : rebuildOntology)(ontology.id);
      applyChange(result);
      setBuildsStarted((n) => n + 1);
    } catch (err) {
      const { message, conflict } = buildStartError(err);
      setSnackbar({ open: true, message, severity: 'error' });
      // Someone else started or repaired it: show what there is now.
      if (conflict) await refresh();
    } finally {
      starting.current = false;
      setStartingBuild(null);
    }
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

  /** A deletion started or continued here: its card takes the page and the focus. */
  const followDeletion = (next: Ontology) => {
    applyChange(next);
    setBuildsStarted((n) => n + 1);
  };
  const { askToDelete, starting: deleting } = useDeleteOntology({
    canWrite,
    onStarted: followDeletion,
    onSwitchedOff: (updated) => {
      readSeq.current += 1;
      setOntology((prev) => (prev ? { ...prev, ...updated } : updated));
      setSnackbar({ open: true, message: `“${updated.name}” is off for the Data Agent. Nothing was deleted.`, severity: 'success' });
    },
    onError: (message, outOfDate) => {
      setSnackbar({ open: true, message, severity: 'error' });
      // Refused while someone else builds or deletes it: show that.
      if (outOfDate) void refresh();
    },
  });

  const [continuing, setContinuing] = useState(false);
  const handleContinueDeletion = async () => {
    if (!ontology || continuing) return;
    setContinuing(true);
    try {
      followDeletion(await continueOntologyDeletion(ontology.id));
    } catch (err) {
      if (leaveIfDeleted(err)) return;
      const running = hasErrorCode(err, 'DELETION_RUNNING');
      setSnackbar({
        open: true,
        message: running ? 'Someone else already continued it.' : err instanceof Error && err.message ? err.message : 'The deletion could not be continued',
        severity: running ? 'success' : 'error',
      });
      if (running) await refresh();
    } finally {
      setContinuing(false);
    }
  };

  const handleRebuild = async () => {
    if (!ontology) return;
    const ok = await confirm({
      title: 'Rebuild ontology graph?',
      body: `The graph of "${ontology.name}" is deleted and loaded again from ${ontology.semanticModel?.name ? `the semantic model "${ontology.semanticModel.name}"` : 'its semantic model'}, with its metrics and model context. Chats and preferences are kept. Questions asked while it rebuilds may fail.`,
      confirmLabel: 'Rebuild',
    });
    if (!ok) return;
    await startBuild('rebuild');
  };

  /** "Open the graph": the Graph tab when another is open, and the panel in view. */
  const openGraph = () => {
    wantGraph.current = true;
    if (tab === 'graph') showGraph();
    else setTab('graph');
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

  if (missing) return <ItemNotFound list="ontologies" />;

  if (!ontology) {
    return (
      <Box>
        <PageHeader back={BACK} title="Ontology" />
        <ErrorBanner error={error ?? 'Failed to load ontology'} />
      </Box>
    );
  }

  const snackbarElement = (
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
  );

  // Nothing on it can be used any more: who deletes it, and how far that is.
  if (deletingNow) {
    const { deletion } = ontology;
    const notice = failing ? <ConnectionNotice>{isDeletionStopped(ontology) ? DELETION_TEXT.stoppedConnectionLost : DELETION_TEXT.connectionLost}</ConnectionNotice> : null;
    return (
      <Box>
        <PageHeader back={BACK} title={ontology.name} subtitle={ontology.description ?? undefined}>
          <Stack direction="row" spacing={1.5} useFlexGap sx={{ flexWrap: 'wrap', alignItems: 'center' }}>
            <StatusChip status={deletionDisplayStatus(ontology)} size="medium" />
            {deletion && (
              <Typography variant="body2" color="text.secondary">
                {startedText(deletion)}
              </Typography>
            )}
          </Stack>
        </PageHeader>
        {canRead && (
          <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
            Nothing can be imported or exported while it is being deleted.
          </Typography>
        )}
        <Box ref={buildCardRef} tabIndex={-1} sx={{ '&:focus': { outline: 'none' } }}>
          {deletion ? (
            <OntologyDeletionCard
              deletion={deletion}
              canDelete={canDelete}
              continuing={continuing}
              onContinue={() => void handleContinueDeletion()}
              notice={notice}
              lastUpdateAt={lastSuccessAt}
            />
          ) : (
            <>
              {notice}
              <Alert severity="info">This ontology is being deleted. It leaves the list when the deletion ends.</Alert>
            </>
          )}
        </Box>
        {snackbarElement}
      </Box>
    );
  }

  const build = ontology.build ?? null;
  const buildRunning = isBuildRunning(build);
  const buildNotice = failing ? <ConnectionNotice>{BUILD_CONNECTION_LOST}</ConnectionNotice> : null;
  /** Its first build is running: no graph to count or to offer yet. */
  const firstBuild = buildRunning && build.kind === 'create';

  /** Its card offers "Try again" and "Delete", so the header does not. */
  const stopped = ontology.status === 'failed' && build?.status === 'failed';
  const retryStep = retryStepNumber(build);
  const buildActions = stopped ? (
    <>
      {canWrite && (
        <BudgetRetryButton budgetStop={stoppedAtBudget(build)} startIcon={<RebuildIcon />} disabled={rebuilding} onClick={() => void startBuild('retry')}>
          Try again
        </BudgetRetryButton>
      )}
      {canDelete && (
        <Button variant="outlined" color="error" startIcon={<DeleteIcon />} disabled={deleting || rebuilding} onClick={() => void askToDelete(ontology)}>
          Delete
        </Button>
      )}
    </>
  ) : ontology.status === 'ready' && build?.status === 'partial' ? (
    <>
      {canWrite && retryStep !== null && (
        <BudgetRetryButton budgetStop={stoppedAtBudget(build)} startIcon={<RebuildIcon />} disabled={rebuilding} onClick={() => void startBuild('retry')}>
          {`Retry from step ${retryStep}`}
        </BudgetRetryButton>
      )}
      <Button variant="outlined" onClick={openGraph}>
        Open the graph
      </Button>
    </>
  ) : undefined;
  const showReport = build !== null && build.finishedAt !== closedReport && Date.now() - Date.parse(build.finishedAt ?? '') < REPORT_SHOWN_MS;

  const skippedSearch = ontology.status === 'ready' ? skippedSearchText(build) : null;

  const offerConnect = canConnect && ontology.status === 'ready';
  const canImport = canWrite && ontology.status === 'ready' && !buildRunning;
  const rdfOffered = ontology.status === 'ready' && !businessOnly;
  const connectPath = `/ontologies/${ontology.id}/connect`;
  const actions: PageAction[] = [
    { key: 'share', label: 'Share', Icon: ShareIcon, onClick: () => setShareOpen(true), hidden: !canShare },
    {
      key: 'connect',
      label: CONNECT_DATA,
      Icon: ConnectIcon,
      ...(businessOnly ? { onClick: () => setConnectOpen(true) } : { to: connectPath }),
      hidden: !offerConnect,
    },
    {
      key: 'import',
      lesser: true,
      label: 'Import business model',
      Icon: ImportIcon,
      onClick: excel.openImport,
      hidden: !canImport,
    },
    { key: 'export', label: 'Export', Icon: DownloadIcon, onClick: () => setExportOpen(true), hidden: !canRead },
    {
      key: 'rebuild',
      lesser: true,
      label: rebuildLabel(build, startingBuild),
      Icon: RebuildIcon,
      onClick: () => void handleRebuild(),
      disabled: rebuilding || buildRunning,
      hidden: !canWrite || businessOnly || ontology.status === 'creating' || stopped,
    },
    {
      key: 'delete',
      lesser: true,
      label: 'Delete',
      Icon: DeleteIcon,
      color: 'error',
      onClick: () => void askToDelete(ontology),
      disabled: deleting || deleteBlockedReason(ontology) !== null,
      hidden: !canDelete || stopped,
    },
  ];

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', minHeight: pageMinHeight, minWidth: 0 }}>
      {/* Hidden, not unmounted, while the graph is in full screen. */}
      <Box sx={{ display: graphFullscreen ? 'none' : 'contents' }} data-testid="ontology-page-chrome">
      <PageHeader back={BACK} title={ontology.name} subtitle={ontology.description ?? undefined} actions={actions}>
        <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap', alignItems: 'center' }}>
          <StatusChip status={ontologyDisplayStatus(ontology)} size="medium" />
          {checkUp && <JobStatusCompact {...doctorJobStatus(checkUp, tab === 'doctor')} />}
          <AccessChip access={ontology.access} size="medium" />
          {businessOnly ? (
            <>
              <Chip icon={<BusinessIcon />} label={BUSINESS_ONLY} color="primary" variant="outlined" />
              {businessCounts && <Chip label={`Concepts: ${formatCount(businessCounts.concepts)}`} variant="outlined" />}
              {businessCounts && <Chip label={`Relationships: ${formatCount(businessCounts.relationships)}`} variant="outlined" />}
              {businessCounts && <Chip label={`Domains: ${formatCount(businessCounts.domains)}`} variant="outlined" />}
              <Chip label={NO_DATA_CONNECTED} variant="outlined" />
              <Typography variant="body2" color="text.secondary">
                Value index: {STARTS_WITH_DATA.toLowerCase()}
              </Typography>
            </>
          ) : (
            <OntologyCounts ontology={ontology} counts={ontology.status === 'ready' ? businessCounts : null} canReadModels={hasPermission('semantic_models:read')} />
          )}
          {ontology.status === 'ready' && !businessOnly && (
            <ValueIndexStatus
              ontologyId={ontology.id}
              canRefresh={canWrite}
              reloadKey={`${ontology.updatedAt}:${valuesReloadKey}`}
              connectionOf={connections.connectionOf}
              onConnectionsNeeded={connections.load}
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

      {/* The card says why a recorded build failed. */}
      {ontology.status === 'failed' && ontology.errorMessage && build?.status !== 'failed' && <ErrorBanner error={ontology.errorMessage} />}

      {build && build.status !== 'completed' && (
        // Takes the focus when a build starts here: the button that started it is gone.
        <Box ref={buildCardRef} tabIndex={-1} sx={{ flex: 'none', '&:focus': { outline: 'none' } }}>
          <OntologyBuildCard build={build} opensWhenDone={ontology.status === 'creating'} actions={buildActions} notice={buildNotice} lastUpdateAt={lastSuccessAt} />
        </Box>
      )}

      {canWrite && (ontology.status === 'creating' || buildRunning) && (
        <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
          You can import when the build has ended.
        </Typography>
      )}

      {excel.status}
      {yaml.status}
      {packageExport.status}

      {connectedData.result && connectedData.id === ontology.id && <ConnectedBanner ontologyId={ontology.id} result={connectedData.result} onClose={closeConnected} />}

      {showReport && <BuildReportAlert build={build} semanticModelId={ontology.semanticModelId} onClose={() => setClosedReport(build.finishedAt)} />}

      {skippedSearch && (
        <Alert severity="info" sx={{ mb: 2 }}>
          {skippedSearch}
        </Alert>
      )}

      {!buildRunning && buildNotice}
      {ontology.status === 'creating' && !buildRunning && (
        <Alert severity="info" sx={{ mb: 2 }}>
          The ontology is being built. This can take a few minutes for a large model. This page updates when it is ready.
        </Alert>
      )}

      {ontology.status !== 'creating' && (
        <OntologyDataFlow
          key={ontology.id}
          ontology={ontology}
          counts={businessCounts}
          canWrite={canWrite}
          canConnect={canConnect}
          reloadKey={`${businessKey}:${conceptsKey}`}
          onConnectData={() => setConnectOpen(true)}
          onEditDefinition={(concept) => setSearchParams(concept ? { concept } : { section: 'glossary' })}
        />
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
          {canRead && <Tab value="gaps" label="Data gaps" />}
          <Tab value="verified" label="Verified queries" />
          {canWrite && <Tab value="review" label="Review" />}
          {canRead && <Tab value="history" label="History" />}
          {canRead && (
            <Tab
              value="doctor"
              aria-label={doctorMarks.length > 0 ? ['Doctor', ...doctorMarks].join(', ') : undefined}
              label={
                <Badge badgeContent={breaking} color="error" sx={{ pr: breaking > 0 ? 1.5 : 0 }}>
                  Doctor
                  {checkUp && <RunningMark />}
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
            key={businessKey}
            ontologyName={ontology.name}
            q={searchParams.get('gq') ?? ''}
            onSearch={(gq) => setSearchParams(gq ? { section: 'glossary', gq } : { section: 'glossary' }, { replace: true })}
            onOpenConcept={(name) => setSearchParams({ concept: name })}
          />
        </Suspense>
      )}

      {tab === 'gaps' && ontology.status !== 'creating' && (
        <Suspense fallback={<CardSkeleton rows={3} />}>
          <DataGapsPanel
            ontologyId={ontology.id}
            reloadKey={businessKey}
            onOpen={(gap) => setSearchParams(gapDrawerParams(gap.concept, gap.kind))}
            // The matching screen lists concepts: with only attributes left it would have nothing.
            connectData={
              offerConnect && businessCounts !== null && businessCounts.withoutData > 0 ? (
                <Button
                  variant="outlined"
                  startIcon={<ConnectIcon />}
                  sx={{ minHeight: { xs: 44, md: 40 }, flex: { xs: '1 1 100%', md: 'none' }, whiteSpace: 'nowrap' }}
                  {...(businessOnly ? { onClick: () => setConnectOpen(true) } : { component: RouterLink, to: connectPath })}
                >
                  {CONNECT_DATA}
                </Button>
              ) : undefined
            }
          />
        </Suspense>
      )}

      {businessOnly && ontology.status !== 'creating' && (tab === 'verified' || tab === 'doctor') && <WaitsForData area={tab} />}

      {tab === 'verified' && ontology.status !== 'creating' && !businessOnly && (
        <VerifiedQueriesPanel
          ontologyId={ontology.id}
          semanticModelId={ontology.semanticModelId}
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
          semanticModelId={ontology.semanticModelId}
          onNotify={(message, severity) => setSnackbar({ open: true, message, severity })}
          onVerifiedQuerySaved={() => setVerifiedReloadKey((k) => k + 1)}
        />
      )}

      {tab === 'history' && ontology.status !== 'creating' && (
        <Suspense fallback={<CardSkeleton rows={6} />}>
          <BusinessHistoryPanel ontologyId={ontology.id} canWrite={canWrite} reloadKey={businessKey} onRestored={() => setBusinessKey((k) => k + 1)} />
        </Suspense>
      )}

      {tab === 'doctor' && ontology.status !== 'creating' && ontology.semanticModelId !== null && (
        <DoctorPanel
          ontologyId={ontology.id}
          semanticModelId={ontology.semanticModelId}
          doctor={doctor}
          hasPermission={can}
          onRebuild={() => void handleRebuild()}
          rebuilding={rebuilding || buildRunning}
          onValuesRefreshing={() => setValuesReloadKey((k) => k + 1)}
          onNotify={(message, severity) => setSnackbar({ open: true, message, severity })}
        />
      )}

      {tab === 'graph' && ontology.status === 'failed' && (
        <EmptyState
          Icon={AccountTreeIcon}
          {...NO_GRAPH}
          // No card to try again from: it failed before builds were recorded. There is no graph to lose, so no question.
          action={{ key: 'try-again', label: 'Try again', Icon: RebuildIcon, onClick: () => void startBuild('rebuild'), disabled: rebuilding, hidden: !canWrite || stopped || buildRunning }}
        />
      )}

      {tab === 'graph' && ontology.status === 'ready' && (
        <>
          {/* Takes the height the header leaves, never less than the floor. */}
          <Paper
            ref={graphRef}
            tabIndex={-1}
            role="region"
            aria-label="Ontology graph"
            variant="outlined"
            sx={{ position: 'relative', flex: '1 1 auto', minHeight: { xs: Math.max(GRAPH_MIN_HEIGHT.xs + noticeExtra, graphContentHeight), sm: Math.max(GRAPH_MIN_HEIGHT.sm + noticeExtra, graphContentHeight), md: Math.max(GRAPH_MIN_HEIGHT.md + noticeExtra, graphContentHeight) }, overflow: 'hidden', display: 'flex', flexDirection: 'column', scrollMarginTop: APP_BAR_HEIGHT + 8, '&:focus': { outline: 'none' } }}
          >
            <Box sx={{ flex: '1 1 0', minHeight: 0, position: 'relative' }}>
              <Box sx={{ position: 'absolute', inset: 0 }}>
                <OntologyGraphPanel
                  key={businessKey}
                  ontologyId={ontology.id}
                  semanticModelId={ontology.semanticModelId}
                  canWrite={canWrite}
                  canConnect={canConnect}
                  semanticModelName={ontology.semanticModel?.name ?? null}
                  ontologyName={ontology.name}
                  graphCounts={ontology.status === 'ready' ? { nodes: ontology.nodeCount, relationships: ontology.relationshipCount } : undefined}
                  onStartFromExcel={canImport ? excel.openImport : undefined}
                  onConceptsChanged={() => setConceptsKey((k) => k + 1)}
                  onDatasetOverview={connections.keep}
                  onFullscreenChange={setGraphFullscreen}
                  onNoticeHeightChange={setGraphNoticeHeight}
                  onChooseModel={offerConnect ? () => setConnectOpen(true) : undefined}
                  ownerName={ontology.access?.owner?.displayName}
                  stepsClosed={stepsClosedFor === ontology.id}
                  onCloseSteps={() => setStepsClosedFor(ontology.id)}
                  onContentHeightChange={setGraphContentHeight}
                />
              </Box>
            </Box>
          </Paper>
        </>
      )}

      {businessOnly && canWrite && (
        <ConnectDataDialog
          open={connectOpen}
          ontologyId={ontology.id}
          concepts={businessCounts?.concepts ?? null}
          onClose={() => setConnectOpen(false)}
          onConnected={(next) => {
            setConnectOpen(false);
            // Without concepts there is nothing to match: they are drafted with their data.
            matchNext.current = businessCounts?.concepts === 0 ? null : next.id;
            applyChange(next);
            setBuildsStarted((n) => n + 1);
          }}
          onOutOfDate={(message) => {
            setConnectOpen(false);
            setSnackbar({ open: true, message, severity: 'error' });
            void refresh();
          }}
        />
      )}

      {shareOpen && (
        <ShareDialog
          type="ontology"
          id={ontology.id}
          name={ontology.name}
          onClose={() => setShareOpen(false)}
          onChanged={(shared) => setOntology((prev) => (prev?.access ? { ...prev, access: { ...prev.access, shared } } : prev))}
        />
      )}

      {excel.dialog}
      {yaml.dialog}
      {exportOpen && canRead && (
        <ExportOntologyDialog
          ontologyId={ontology.id}
          name={ontology.name}
          model={exportModel}
          canReadModels={hasPermission('semantic_models:read')}
          rdfOffered={rdfOffered}
          rdfBusy={exporting}
          counts={businessCounts}
          job={packageExport.job}
          onPrepare={packageExport.prepare}
          onWorkbook={() => {
            closeExport();
            excel.exportExcel();
          }}
          onRdf={() => {
            closeExport();
            void handleExportRdf();
          }}
          onFile={exportFile}
          onClose={closeExport}
        />
      )}
      {snackbarElement}
    </Box>
  );
}
