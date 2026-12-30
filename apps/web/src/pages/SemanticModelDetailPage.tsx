/**
 * A semantic model (SMQ.11 shell, docs/research/semantic-model-quality.md §6):
 * the header (name, Ossie spec version, schema result, edit version,
 * description; Validate against Ossie, Import, Export, Delete), the review
 * progress card, and tabs that are route segments, so a link opens one:
 * `/semantic-models/:id/<overview|datasets|domains|relationships|metrics|history|run-report|yaml>`.
 *
 * Built here: the shell and the Metrics tab; the Datasets tab is SMQ.12 and
 * the Relationships tab is SMQ.13; the Run report tab is SMQ.14. Write
 * controls need `semantic_models:write`.
 * SMQ.16: "Schema changes" (drift), "Keep the model up to date" on Overview
 * and regeneration of datasets or failed tables (`semantic_models:generate`),
 * also "Retry this table" on the Run report.
 * OD.8: `?regenerate=`, `?addTables=` and `?changes=1` open those dialogs from a
 * link (`regenerationLinks.ts`).
 * #826: a model that is being deleted shows only its deletion card.
 * SMQ.21: the Domains tab (the business domains that group the datasets).
 * #1223: "Instructions for AI" first on Overview (the model's own `ai_context`).
 * #1173: the History tab (who changed the model and what), for every reader.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link as RouterLink, useNavigate, useParams } from 'react-router-dom';
import {
  Alert,
  Box,
  Card,
  CardContent,
  Chip,
  CircularProgress,
  Divider,
  Link,
  Snackbar,
  Tab,
  Tabs,
  Typography,
} from '@mui/material';
import {
  CheckCircleOutline as ValidIcon,
  Delete as DeleteIcon,
  ErrorOutline as InvalidIcon,
  FactCheckOutlined as ValidateIcon,
  FileDownload as DownloadIcon,
  FileUpload as ImportIcon,
  TableChartOutlined as WorkbookIcon,
  Sync as DriftIcon,
  PersonAddAltOutlined as ShareIcon,
} from '@mui/icons-material';
import * as jsYaml from 'js-yaml';
import { getSemanticModel, continueSemanticModelDeletion, exportSemanticModelYaml, type SemanticModelUpdate } from '../services/api';
import { ItemNotFound } from '../components/access/ItemNotFound';
import { hasErrorCode, hasErrorStatus } from '../services/errorCodes';
import { getElementSummary, type ElementSummaryCounts } from '../services/semanticModelElements';
import type { SemanticModel, SemanticModelSource } from '../types';
import { dbTypeLabel } from '../services/catalog';
import { ModelSourcesLine, sourcesOfModel } from '../components/semantic-models/ModelSourcesLine';
import { SemanticModelFlow, tableUseText, useModelOntologies } from '../components/semantic-models/SemanticModelFlow';
import { elementLink, validateSemanticModelDocument, type ImportResult, type ValidateResult } from '../services/semanticModelInterchange';
import { ImportModelDialog } from '../components/semantic-models/interchange/ImportModelDialog';
import { OssieValidationDialog } from '../components/semantic-models/interchange/OssieValidationResult';
import { EXPORT_CHOICES, downloadModelExport, type ExportChoice } from '../components/semantic-models/interchange/modelExport';
import { useExcelPanel } from '../components/excel/useExcelPanel';
import { modelExcelSubject } from '../components/excel/excelSubject';
import { useDeleteSemanticModel } from '../hooks/useDeleteSemanticModel';
import { usePermissions } from '../hooks/usePermissions';
import { AccessChip } from '../components/access/AccessChip';
import { ShareDialog } from '../components/access/ShareDialog';
import { WarehouseAccessProvider, WarehouseBanner, warehouseAccessOf } from '../components/access/WarehouseAccess';
import { useItemAccess } from '../components/access/useItemAccess';
import { POLL_MS, usePolling } from '../hooks/usePolling';
import { YamlEditor } from '../components/semantic-models/YamlEditor';
import { ReviewProgressCard } from '../components/semantic-models/review/ReviewProgressCard';
import { MetricsReviewTab } from '../components/semantic-models/review/MetricsReviewTab';
import { RunReportTab } from '../components/semantic-models/runs/RunReportTab';
import { DatasetsReviewTab } from '../components/semantic-models/review/DatasetsReviewTab';
import { RelationshipsReviewTab } from '../components/semantic-models/review/RelationshipsReviewTab';
import { RestorableHistory, modelHistoryPaths } from '../components/history';
import { DomainsTab } from '../components/semantic-models/domains/DomainsTab';
import { datasetsOf, modelDomainCounts } from '../components/semantic-models/review/datasetDocument';
import { useRegenerationFlow } from '../components/semantic-models/regeneration/useRegenerationFlow';
import { SemanticModelDeletionCard } from '../components/semantic-models/deletion/SemanticModelDeletionCard';
import {
  MODEL_DELETION_TEXT,
  isModelDeleting,
  isModelDeletionRunning,
  isModelDeletionStopped,
  modelDeletionStartedText,
  modelJobStatus,
} from '../components/semantic-models/deletion/deletionText';
import { STOPPED_DELETION_POLL_MS } from '../components/ontologies/deletion/deletionText';
import { ModelContextButton } from '../components/semantic-models/context/ModelContextButton';
import { ModelContextInfoProvider, type ModelContextInfo } from '../components/semantic-models/context/modelContextInfo';
import type { GenerationContext } from '../services/semanticModelSuggestions';
import { AddDatasetFlow, type ModelSource } from '../components/semantic-models/authoring/dataset';
import { failedTableRequest, severalSources, tableId } from '../components/semantic-models/modelSources';
import { editDatasetLink, useRegenerationLink, type ConceptOrigin } from '../components/semantic-models/regeneration/regenerationLinks';
import { BackToConcept, ConceptNeedsTable } from '../components/semantic-models/ConceptOriginNotice';
import { useConceptOrigin } from '../hooks/useConceptOrigin';
import { SchemaDriftDialog } from '../components/semantic-models/regeneration/SchemaDriftDialog';
import { ContextCard } from '../components/semantic-models/context/ContextCard';
import { useContextUpdate } from '../components/semantic-models/context/useContextUpdate';
import type { ContextUpdateOptions } from '../components/semantic-models/context/GenerationContextDialog';
import { AiInstructionsCard } from '../components/semantic-models/overview/AiInstructionsCard';
import { ReviewFirstCard } from '../components/semantic-models/overview/ReviewFirstCard';
import { KeepUpToDateCard } from '../components/semantic-models/regeneration/KeepUpToDateCard';
import type { EntryScope, OutstandingFailedTable } from '../services/semanticModelRegeneration';
import { CardSkeleton, ConnectionNotice, ErrorBanner, PageContainer, PageHeader, StatusChip, DateTime, useDisplayTimeZone } from '../ui';

const BACK = { to: '/semantic-models', label: 'Semantic models' };

/** The tabs, in order. Each is a route segment; Overview is the bare address. */
export const MODEL_TABS = ['overview', 'datasets', 'domains', 'relationships', 'metrics', 'history', 'run-report', 'yaml'] as const;
export type ModelTab = (typeof MODEL_TABS)[number];

const TAB_LABEL: Record<ModelTab, string> = {
  overview: 'Overview',
  datasets: 'Tables',
  domains: 'Domains',
  relationships: 'Relationships',
  metrics: 'Metrics',
  history: 'History',
  'run-report': 'Run report',
  yaml: 'YAML',
};

function asTab(segment: string | undefined): ModelTab {
  return (MODEL_TABS as readonly string[]).includes(segment ?? '') ? (segment as ModelTab) : 'overview';
}

/** The address of a tab of a model. */
/** The connection the model's tables are on; null when it was deleted. */
function modelSource(model: SemanticModel): ModelSource | null {
  return model.connectionId && model.connection
    ? { connectionId: model.connectionId, connectionName: model.connection.name, databaseName: model.databaseName, dbType: model.connection.dbType }
    : null;
}

export function modelTabPath(id: string, tab: ModelTab): string {
  return tab === 'overview' ? `/semantic-models/${id}` : `/semantic-models/${id}/${tab}`;
}

/** The Ossie chips of the header: spec version, schema result, edit version. */
function OssieChips({ model, children }: { model: SemanticModel; children?: React.ReactNode }) {
  const problems = model.specProblems?.length ?? 0;
  return (
    <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, alignItems: 'center' }}>
      <StatusChip status={model.status} />
      {model.specVersion && <Chip size="small" color="info" variant="outlined" label={`Ossie ${model.specVersion}`} />}
      {model.specValid === true && <Chip size="small" color="success" icon={<ValidIcon aria-hidden />} label="Valid against the Ossie schema" />}
      {model.specValid === false && (
        <Chip size="small" color="error" icon={<InvalidIcon aria-hidden />} label={`${problems.toLocaleString('en-US')} schema ${problems === 1 ? 'problem' : 'problems'}`} />
      )}
      {(model.specValid === null || model.specValid === undefined) && model.model && <Chip size="small" label="Not checked against the Ossie schema yet" />}
      <Chip size="small" label={`Version ${model.modelVersion}`} />
      {children}
    </Box>
  );
}

/** Every connection of a model with several, with its type and database (#646). */
function OverviewSources({ sources }: { sources: readonly SemanticModelSource[] }) {
  return (
    <>
      <Typography id="model-sources" variant="subtitle2" color="text.secondary" gutterBottom>
        Connections
      </Typography>
      <Box component="ul" aria-labelledby="model-sources" sx={{ m: 0, mb: 2, p: 0, listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 1.5 }}>
        {sources.map((s) => (
          <Box component="li" key={s.key}>
            <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }}>
              <Typography variant="body1" sx={{ overflowWrap: 'anywhere' }}>
                {s.connectionName}
              </Typography>
              <Chip label={dbTypeLabel(s.dbType)} size="small" />
            </Box>
            <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
              {s.databaseName ? `Database ${s.databaseName}` : 'All databases'}
            </Typography>
          </Box>
        ))}
      </Box>
    </>
  );
}

function OverviewTab({ model }: { model: SemanticModel }) {
  const domains = modelDomainCounts(model.model);
  return (
    <Card variant="outlined">
      <CardContent>
        {severalSources(model.sources) ? (
          <OverviewSources sources={model.sources} />
        ) : (
          <>
            <Typography variant="subtitle2" color="text.secondary" gutterBottom>
              Connection
            </Typography>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 2 }}>
              <Typography variant="body1">{model.connection?.name || 'Unknown'}</Typography>
              <Chip label={model.connection?.dbType || 'N/A'} size="small" />
            </Box>
            <Typography variant="subtitle2" color="text.secondary" gutterBottom>
              Database
            </Typography>
            <Typography variant="body1" sx={{ mb: 2 }}>
              {model.databaseName}
            </Typography>
          </>
        )}
        <Divider sx={{ my: 2 }} />
        <Typography variant="subtitle2" color="text.secondary" gutterBottom>
          Model Statistics
        </Typography>
        <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 2 }}>
          {(
            [
              ['Tables', model.tableCount],
              ['Fields', model.fieldCount],
              ['Relationships', model.relationshipCount],
              ['Metrics', model.metricCount],
            ] as const
          ).map(([label, n]) => (
            <Box key={label}>
              <Typography variant="body2" color="text.secondary">
                {label}
              </Typography>
              <Typography variant="h6">{n}</Typography>
            </Box>
          ))}
          {model.model && (
            <Box>
              <Typography variant="body2" color="text.secondary">
                Domains
              </Typography>
              <Typography variant="h6">{domains.total}</Typography>
              <Link component={RouterLink} to={modelTabPath(model.id, 'domains')} variant="body2" sx={{ display: 'inline-flex', alignItems: 'center', minHeight: 44 }}>
                {domains.suggested > 0 ? `${domains.suggested.toLocaleString('en-US')} to review` : 'Open domains'}
              </Link>
            </Box>
          )}
        </Box>
        <Divider sx={{ my: 2 }} />
        <Typography variant="subtitle2" color="text.secondary" gutterBottom>
          Timestamps
        </Typography>
        <Typography variant="body2">Created: <DateTime value={model.createdAt} /></Typography>
        <Typography variant="body2">Updated: <DateTime value={model.updatedAt} /></Typography>
        <Typography variant="body2">Version: {model.modelVersion}</Typography>
      </CardContent>
    </Card>
  );
}

export default function SemanticModelDetailPage() {
  // The deletion or run lines below hold times in the display zone
  useDisplayTimeZone();
  const { id, tab: tabSegment } = useParams<{ id: string; tab?: string }>();
  const tab = asTab(tabSegment);
  const navigate = useNavigate();
  const [model, setModel] = useState<SemanticModel | null>(null);
  const [summary, setSummary] = useState<ElementSummaryCounts | null>(null);
  const [summaryError, setSummaryError] = useState<string | null>(null);
  const [yaml, setYaml] = useState<string>('');
  const [isLoading, setIsLoading] = useState(true);
  const [isLoadingYaml, setIsLoadingYaml] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** The API answered 404: no such model, or none this person has access to. */
  const [missing, setMissing] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [validating, setValidating] = useState(false);
  const [validation, setValidation] = useState<ValidateResult | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [snackbar, setSnackbar] = useState<{ open: boolean; message: string; severity: 'success' | 'warning' | 'error' }>({
    open: false,
    message: '',
    severity: 'success',
  });
  const { hasPermission } = usePermissions();
  const { canDelete, canEdit: canWrite, canGenerate, canShare } = useItemAccess('semantic_model', model);
  // What asks a connection of the model: off without access to it, whatever the level on the model
  const warehouse = useMemo(() => warehouseAccessOf(model?.access, model?.sources), [model?.access, model?.sources]);
  const [shareOpen, setShareOpen] = useState(false);
  const [driftOpen, setDriftOpen] = useState(false);
  /** #623: "Add dataset"; with a table, straight to its draft. */
  const [addDataset, setAddDataset] = useState<{ table?: string; scope?: EntryScope } | null>(null);
  // OSL.3: the concept "Add dataset" was opened for, by a link; and whether its table was saved
  const [conceptLink, setConceptLink] = useState<{ modelId: string; origin: ConceptOrigin; saved: boolean } | null>(null);
  const conceptOrigin = useConceptOrigin(conceptLink && conceptLink.modelId === id ? conceptLink.origin : null, id ?? '');
  const openAddDataset = useCallback((table?: string, scope?: EntryScope) => {
    setConceptLink(null);
    setAddDataset(table ? { table, scope } : {});
  }, []);
  const openFromLink = useCallback(
    (origin?: ConceptOrigin) => {
      openAddDataset();
      if (origin && id) setConceptLink({ modelId: id, origin, saved: false });
    },
    [openAddDataset, id],
  );

  const loadSummary = useCallback(async (modelId: string) => {
    try {
      setSummary(await getElementSummary(modelId));
      setSummaryError(null);
    } catch (err) {
      setSummaryError(err instanceof Error ? err.message : 'The review counts could not be loaded');
    }
  }, []);

  /** Raised by every read and every change, so an answer that began before a newer one never undoes it. */
  const readSeq = useRef(0);
  const shown = useRef(model);
  shown.current = model;
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  /** The model this page showed is gone: back to the list, which says that it was deleted. */
  const leaveIfDeleted = useCallback(
    (err: unknown): boolean => {
      const gone = shown.current;
      if (!mounted.current || !gone || gone.id !== id || !hasErrorStatus(err, 404)) return false;
      navigate('/semantic-models', { replace: true, state: { deletedSemanticModel: gone.name } });
      return true;
    },
    [id, navigate],
  );

  /** Reads the model again behind what is on screen, and rejects when that failed. */
  const readModel = useCallback(async () => {
    if (!id) return;
    const seq = ++readSeq.current;
    try {
      const next = await getSemanticModel(id);
      if (seq === readSeq.current) setModel(next);
    } catch (err) {
      if (seq === readSeq.current && !leaveIfDeleted(err)) throw err;
    }
  }, [id, leaveIfDeleted]);

  // First load (and Retry): the skeleton shows until the model is here
  useEffect(() => {
    if (!id) return;
    const fetchModel = async () => {
      const seq = ++readSeq.current;
      setIsLoading(true);
      setError(null);
      setMissing(false);
      try {
        const next = await getSemanticModel(id);
        if (seq === readSeq.current) setModel(next);
      } catch (err) {
        if (seq !== readSeq.current) return;
        setMissing(hasErrorStatus(err, 404));
        setError(err instanceof Error ? err.message : 'Failed to load semantic model');
      } finally {
        setIsLoading(false);
      }
    };
    void fetchModel();
    void loadSummary(id);
  }, [id, reloadKey, loadSummary]);

  /** After a change: the model, its version and the counts again, without the skeleton. */
  const refresh = useCallback(async () => {
    if (!id) return;
    setYaml('');
    try {
      await readModel();
    } catch (err) {
      setSnackbar({ open: true, message: err instanceof Error ? err.message : 'Failed to reload the model', severity: 'error' });
    }
    await loadSummary(id);
  }, [id, loadSummary, readModel]);

  // A deletion runs in the background (#826): it is followed until the API no
  // longer has the model; one that stopped slowly, because someone else may continue it.
  const deletingNow = !!model && isModelDeleting(model);
  const deletionRuns = !!model && isModelDeletionRunning(model);
  const { failing, lastSuccessAt } = usePolling(readModel, {
    active: deletingNow,
    intervalMs: deletionRuns ? POLL_MS : STOPPED_DELETION_POLL_MS,
  });
  /** What the API returned after a deletion started or was continued here. */
  const applyDeletion = (next: SemanticModel) => {
    readSeq.current += 1;
    setModel((m) => (m && m.id === next.id ? { ...m, ...next } : m));
  };
  // A deletion that starts or goes on takes away the button that had the focus: its card gets it.
  const deletionCardRef = useRef<HTMLDivElement>(null);
  const ranBefore = useRef<boolean | null>(null);
  useEffect(() => {
    const before = ranBefore.current;
    ranBefore.current = model ? deletionRuns : null;
    if (before === false && deletionRuns && (!document.activeElement || document.activeElement === document.body)) deletionCardRef.current?.focus();
  }, [model, deletionRuns]);

  // SMQ.16: tables no run could generate yet (older APIs: the last run's list)
  // The ontologies on this model, for the path under the header (#1509): read after the page is drawn.
  const { ontologies: modelOntologies, reload: reloadOntologies } = useModelOntologies(model?.id, model?.modelVersion ?? 0);
  const failedTables: OutstandingFailedTable[] = useMemo(
    () => model?.failedTables ?? (model?.lastRun?.failedTables ?? []).map((t) => ({ ...t, runId: model!.lastRun!.id })),
    [model],
  );
  /** SMS.3: a context write raises the version only; the document (and unsaved form edits) stay. */
  const onContextSaved = useCallback((ctx: GenerationContext) => {
    setModel((m) => (m ? { ...m, modelVersion: ctx.modelVersion, hasGenerationContext: ctx.context !== null } : m));
  }, []);
  const contextInfo: ModelContextInfo | null = useMemo(
    () =>
      model
        ? { modelId: model.id, modelName: model.name, modelVersion: model.modelVersion, hasContext: !!model.hasGenerationContext, canWrite, onContextSaved }
        : null,
    [model, canWrite, onContextSaved],
  );

  const regeneration = useRegenerationFlow({
    modelId: model?.id ?? id ?? '',
    modelVersion: model?.modelVersion ?? 0,
    failedTables,
    sources: model?.sources,
    onFinished: () => void refresh(),
    onEndedInBackground: (title, { outcome, message }) => {
      if (outcome === 'completed') setSnackbar({ open: true, message: `${title}: done. The model is up to date.`, severity: 'success' });
      else if (outcome === 'cancelled') setSnackbar({ open: true, message: `${title}: the run was cancelled. The model was not changed.`, severity: 'warning' });
      else setSnackbar({ open: true, message: `${title}: ${message}`, severity: 'error' });
    },
  });

  // #1341: a context saved on this page, what it was before, and the update that was asked for with it
  const [contextBefore, setContextBefore] = useState<{ modelId: string; ctx: GenerationContext | null } | null>(null);
  const contextUpdate = useContextUpdate(model?.modelVersion ?? 0, regeneration.startNow, refresh, model?.sources);
  const contextUpdateOptions: ContextUpdateOptions = useMemo(
    () => ({ datasets: datasetsOf(model?.model).flatMap((d) => (typeof d.name === 'string' ? d.name : [])), canGenerate, onUpdate: contextUpdate.begin }),
    [model?.model, canGenerate, contextUpdate.begin],
  );
  const onContextEdited = (ctx: GenerationContext, before: GenerationContext | null) => {
    onContextSaved(ctx);
    if (ctx.changed !== false) setContextBefore({ modelId: ctx.semanticModelId, ctx: before });
    setSnackbar({ open: true, message: ctx.changed === false ? 'The context was already saved' : 'Context saved', severity: 'success' });
  };

  const openChanges = useCallback(() => setDriftOpen(true), []);
  const onLinkRefused = useCallback((message: string) => setSnackbar({ open: true, message, severity: 'warning' }), []);
  // A link can open the regenerate or the Schema changes dialog (the Ontology Doctor's treatments).
  useRegenerationLink({
    ready: !!model?.model && !deletingNow,
    canGenerate,
    canWrite,
    sources: model?.sources,
    document: model?.model,
    start: regeneration.start,
    openChanges,
    openAddDataset: openFromLink,
    refusal: warehouse.reason || undefined,
    onRefused: onLinkRefused,
  });

  useEffect(() => {
    if (!id || tab !== 'yaml' || yaml || deletingNow) return;
    const fetchYaml = async () => {
      setIsLoadingYaml(true);
      try {
        const result = await exportSemanticModelYaml(id);
        setYaml(result.yaml);
      } catch (err) {
        setSnackbar({ open: true, message: err instanceof Error ? err.message : 'Failed to load the YAML', severity: 'error' });
      } finally {
        setIsLoadingYaml(false);
      }
    };
    void fetchYaml();
  }, [id, tab, yaml, deletingNow]);

  /** What the API stored after a save of the document (the YAML tab, "Instructions for AI"): shown without reading the model again. */
  const handleDocumentSave = useCallback(
    // `validation` and the ontologies out of date are about that one write, not part of the model
    ({ validation: _validation, ontologiesOutOfDate: _ontologiesOutOfDate, ontologiesOutOfDateHidden: _ontologiesOutOfDateHidden, ...stored }: SemanticModelUpdate) => {
      // A read that began before the save must not put the old text back
      readSeq.current += 1;
      setModel((m) => (m ? { ...m, ...stored, access: m.access } : stored));
      if (stored.model) {
        try {
          setYaml(jsYaml.dump(stored.model, { indent: 2, lineWidth: 120, noRefs: true }));
        } catch {
          setYaml('');
        }
      }
      if (id) void loadSummary(id);
    },
    [id, loadSummary],
  );

  const handleExport = async (choice: ExportChoice) => {
    if (!model) return;
    try {
      const { severity, message } = await downloadModelExport(model.id, choice);
      setSnackbar({ open: true, message, severity });
    } catch (err) {
      setSnackbar({ open: true, message: err instanceof Error ? err.message : 'Failed to export the model', severity: 'error' });
    }
  };

  /** "Validate against Ossie": checks the stored model and stores its Ossie result (the header chips). */
  const handleValidate = async () => {
    if (!model?.model) return;
    setValidating(true);
    try {
      setValidation(await validateSemanticModelDocument(model.id));
      void refresh();
    } catch (err) {
      setSnackbar({ open: true, message: err instanceof Error ? err.message : 'Validation failed to run', severity: 'error' });
    } finally {
      setValidating(false);
    }
  };

  const excelSubject = useMemo(() => modelExcelSubject(id ?? '', model?.name ?? ''), [id, model?.name]);
  const excel = useExcelPanel(excelSubject, {
    enabled: !!model && model.id === id && !isModelDeleting(model),
    canImport: canWrite,
    currentVersion: model?.modelVersion,
    onImported: () => void refresh(),
    onYaml: () => setImportOpen(true),
  });

  const handleImported = (result: ImportResult) => {
    const t = result.counts?.total;
    setSnackbar({
      open: true,
      message: t ? `Imported: ${t.added} added, ${t.changed} changed, ${t.removed} removed. Imported elements need review.` : 'Imported.',
      severity: 'success',
    });
    void refresh();
  };

  const { askToDelete, dialog: inUseDialog } = useDeleteSemanticModel({
    canOpenOntologies: hasPermission('ontologies:read'),
    onStarted: applyDeletion,
    onError: (message, outOfDate) => {
      setSnackbar({ open: true, message, severity: 'error' });
      // Refused while a run works on it or someone else deletes it: show that.
      if (outOfDate) void refresh();
    },
  });

  const [continuing, setContinuing] = useState(false);
  const handleContinueDeletion = async () => {
    if (!model || continuing) return;
    setContinuing(true);
    try {
      applyDeletion(await continueSemanticModelDeletion(model.id));
    } catch (err) {
      if (leaveIfDeleted(err)) return;
      const running = hasErrorCode(err, 'DELETION_RUNNING');
      setSnackbar({
        open: true,
        message: running ? 'Someone else already continued it.' : err instanceof Error && err.message ? err.message : 'The deletion could not be continued',
        severity: running ? 'success' : 'error',
      });
      if (running) await readModel().catch(() => undefined);
    } finally {
      setContinuing(false);
    }
  };

  if (isLoading) {
    return (
      <PageContainer width="wide">
        <PageHeader title="Semantic model" back={BACK} />
        <CardSkeleton rows={2} />
      </PageContainer>
    );
  }

  if (missing) return <ItemNotFound list="semanticModels" />;

  if (error || !model) {
    return (
      <PageContainer width="wide">
        <PageHeader title="Semantic model" back={BACK} />
        <ErrorBanner error={error || 'Semantic model not found'} onRetry={error ? () => setReloadKey((k) => k + 1) : undefined} />
      </PageContainer>
    );
  }

  const snackbarElement = (
    <Snackbar
      open={snackbar.open}
      autoHideDuration={6000}
      onClose={() => setSnackbar((s) => ({ ...s, open: false }))}
      anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
    >
      <Alert onClose={() => setSnackbar((s) => ({ ...s, open: false }))} severity={snackbar.severity} sx={{ width: '100%' }}>
        {snackbar.message}
      </Alert>
    </Snackbar>
  );

  // Nothing on it can be used any more: who deletes it, and how far that is.
  if (deletingNow) {
    const { deletion } = model;
    const notice = failing ? (
      <ConnectionNotice>{isModelDeletionStopped(model) ? MODEL_DELETION_TEXT.stoppedConnectionLost : MODEL_DELETION_TEXT.connectionLost}</ConnectionNotice>
    ) : null;
    return (
      <PageContainer width="wide">
        <PageHeader title={model.name} subtitle={`${model.tableCount.toLocaleString('en-US')} tables · ${model.fieldCount.toLocaleString('en-US')} fields`} back={BACK}>
          <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1.5, alignItems: 'center' }}>
            <StatusChip status={modelJobStatus(model).status} size="medium" />
            {deletion && (
              <Typography variant="body2" color="text.secondary">
                {modelDeletionStartedText(deletion)}
              </Typography>
            )}
          </Box>
        </PageHeader>
        <Box ref={deletionCardRef} tabIndex={-1} sx={{ '&:focus': { outline: 'none' } }}>
          {deletion ? (
            <SemanticModelDeletionCard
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
              <Alert severity="info">This semantic model is being deleted. It leaves the list when the deletion ends.</Alert>
            </>
          )}
        </Box>
        {snackbarElement}
      </PageContainer>
    );
  }

  const tabCount = (t: ModelTab): number | null => {
    if (!summary) return null;
    if (t === 'datasets') return summary.byKind.dataset.total;
    if (t === 'domains') return model.model ? modelDomainCounts(model.model).total : null;
    if (t === 'relationships') return summary.byKind.relationship.total;
    if (t === 'metrics') return summary.byKind.metric.total;
    return null;
  };

  return (
    <ModelContextInfoProvider value={contextInfo}>
    <WarehouseAccessProvider value={warehouse}>
    <PageContainer width="wide">
      <PageHeader
        title={model.name}
        subtitle={model.description || undefined}
        back={BACK}
        actions={[
          { key: 'share', label: 'Share', Icon: ShareIcon, onClick: () => setShareOpen(true), hidden: !canShare },
          {
            key: 'validate',
            lesser: true,
            label: validating ? 'Validating…' : 'Validate against Ossie',
            Icon: ValidateIcon,
            onClick: () => void handleValidate(),
            disabled: !model.model || validating,
            hidden: !canWrite,
          },
          {
            key: 'import',
            lesser: true,
            label: 'Import',
            Icon: ImportIcon,
            onClick: excel.openImport,
            hidden: !canWrite,
          },
          { key: 'drift', label: 'Schema changes', Icon: DriftIcon, onClick: () => setDriftOpen(true), disabled: !model.model || warehouse.blocked, tooltip: warehouse.reason || undefined },
          {
            key: 'export',
            label: 'Export',
            Icon: DownloadIcon,
            disabled: !model.model,
            menu: [
              {
                key: 'excel',
                label: 'Excel workbook',
                secondary: 'Edit it in Excel, then import it again',
                Icon: WorkbookIcon,
                iconColor: 'success.main',
                divider: true,
                onClick: excel.exportExcel,
              },
              ...EXPORT_CHOICES.map((c) => ({ key: c.key, label: c.label, onClick: () => void handleExport(c) })),
            ],
          },
          { key: 'delete', lesser: true, label: 'Delete', Icon: DeleteIcon, color: 'error', onClick: () => void askToDelete(model), hidden: !canDelete },
        ]}
      >
        <OssieChips model={model}>
          <AccessChip access={model.access} />
          <ModelContextButton
            modelId={model.id}
            modelName={model.name}
            modelVersion={model.modelVersion}
            canWrite={canWrite}
            update={contextUpdateOptions}
            onSaved={onContextEdited}
            onReload={() => void refresh()}
          />
        </OssieChips>
        <ModelSourcesLine sources={sourcesOfModel(model)} />
      </PageHeader>

      <SemanticModelFlow model={model} ontologies={modelOntologies} onChanged={() => void reloadOntologies()} />

      <WarehouseBanner access={model.access} />
      {contextUpdate.notice}
      {regeneration.status}
      {excel.status}
      {conceptLink?.saved && conceptOrigin && <BackToConcept origin={conceptOrigin} />}
      <ReviewProgressCard summary={summary} lastRun={model.lastRun} error={summaryError} />

      <Tabs
        value={tab}
        variant="scrollable"
        allowScrollButtonsMobile
        aria-label="Semantic model sections"
        sx={{ borderBottom: 1, borderColor: 'divider', mb: 3, '& .MuiTab-root': { minHeight: 48 } }}
      >
        {MODEL_TABS.map((t) => {
          const n = tabCount(t);
          return (
            <Tab
              key={t}
              value={t}
              component={RouterLink}
              to={modelTabPath(model.id, t)}
              label={
                <Box component="span" sx={{ display: 'inline-flex', alignItems: 'center', gap: 1 }}>
                  {TAB_LABEL[t]}
                  {n !== null && <Chip size="small" label={n.toLocaleString('en-US')} sx={{ height: 20, pointerEvents: 'none' }} />}
                </Box>
              }
            />
          );
        })}
      </Tabs>

      <Box role="tabpanel" aria-label={TAB_LABEL[tab]}>
        {tab === 'overview' && (
          <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            <ContextCard
              key={`context-${model.id}`}
              modelId={model.id}
              modelName={model.name}
              modelVersion={model.modelVersion}
              canWrite={canWrite}
              update={contextUpdateOptions}
              before={contextBefore?.modelId === model.id ? contextBefore.ctx : null}
              onSaved={onContextEdited}
              onReload={refresh}
              onMessage={(message) => {
                setSnackbar({ open: true, message, severity: 'success' });
                void refresh();
              }}
              historyPath={modelTabPath(model.id, 'history')}
            />
            {model.model && (
              <AiInstructionsCard
                key={model.id}
                modelId={model.id}
                document={model.model}
                modelVersion={model.modelVersion}
                canWrite={canWrite}
                canWriteOntologies={hasPermission('ontologies:write')}
                onSaved={handleDocumentSave}
                onReload={refresh}
              />
            )}
            {model.model && <ReviewFirstCard key={`review:${model.id}`} modelId={model.id} modelVersion={model.modelVersion} canWrite={canWrite} />}
            <OverviewTab model={model} />
            {model.model && (
              <KeepUpToDateCard
                failedTables={failedTables}
                sources={model.sources}
                canGenerate={canGenerate}
                onRegenerate={regeneration.start}
                onCheckDrift={() => setDriftOpen(true)}
              />
            )}
          </Box>
        )}
        {tab === 'datasets' && (
          <DatasetsReviewTab
            modelId={model.id}
            document={model.model}
            modelVersion={model.modelVersion}
            lastRun={model.lastRun}
            failedTables={failedTables}
            tableUse={(table) => tableUseText(modelOntologies, table)}
            canWrite={canWrite}
            canGenerate={canGenerate}
            onRegenerate={regeneration.start}
            onChanged={() => void refresh()}
            onReload={() => void refresh()}
            source={modelSource(model)}
            sources={model.sources}
            onAddDataset={openAddDataset}
            waitingCount={summary ? summary.byKind.dataset.needs_review + summary.byKind.field.needs_review : null}
          />
        )}
        {tab === 'domains' && (
          <DomainsTab
            modelId={model.id}
            modelVersion={model.modelVersion}
            canWrite={canWrite}
            canGenerate={canGenerate}
            onChanged={() => void refresh()}
            onReload={() => void refresh()}
          />
        )}
        {tab === 'relationships' && (
          <RelationshipsReviewTab
            modelId={model.id}
            document={model.model}
            sources={model.sources}
            modelVersion={model.modelVersion}
            counts={summary?.byKind.relationship ?? null}
            canWrite={canWrite}
            onChanged={() => void refresh()}
            onReload={() => void refresh()}
          />
        )}
        {tab === 'metrics' && (
          <MetricsReviewTab
            modelId={model.id}
            document={model.model}
            modelVersion={model.modelVersion}
            counts={summary?.byKind.metric ?? null}
            canWrite={canWrite}
            onChanged={() => void refresh()}
            onReload={() => void refresh()}
          />
        )}
        {tab === 'history' && (
          <RestorableHistory
            subject={{ layer: 'model', id: model.id }}
            paths={modelHistoryPaths(model.id)}
            currentVersion={model.modelVersion}
            canWrite={canWrite}
            canWriteOntologies={hasPermission('ontologies:write')}
            onRestored={() => void refresh()}
          />
        )}
        {tab === 'run-report' && (
          <RunReportTab
            key={model.modelVersion}
            model={model}
            metricCounts={summary?.byKind.metric ?? null}
            canWrite={canWrite}
            onRetryTable={canGenerate && !warehouse.blocked ? (table, scope) => regeneration.start({ scope: 'failed_tables', tables: [failedTableRequest({ table, ...scope }, model.sources)] }) : undefined}
            retryableTables={failedTables.map(tableId)}
          />
        )}
        {tab === 'yaml' &&
          (isLoadingYaml ? (
            <Box sx={{ display: 'flex', justifyContent: 'center', py: 4 }}>
              <CircularProgress aria-label="Loading the YAML" />
            </Box>
          ) : (
            <YamlEditor
              initialYaml={yaml}
              fileName={`${model.name.replace(/\s+/g, '-')}.yaml`}
              modelId={model.id}
              modelVersion={model.modelVersion}
              readOnly={!canWrite}
              onSaveSuccess={handleDocumentSave}
              onReload={() => void refresh()}
            />
          ))}
      </Box>

      <OssieValidationDialog
        result={validation}
        onClose={() => setValidation(null)}
        linkFor={(p) => (p.element ? elementLink(model.id, p.element) : null)}
      />
      {excel.dialog}
      {canWrite && (
        <ImportModelDialog
          open={importOpen}
          modelId={model.id}
          modelVersion={model.modelVersion}
          sources={model.sources}
          onClose={() => setImportOpen(false)}
          onImported={handleImported}
          onReload={() => void refresh()}
        />
      )}
      <SchemaDriftDialog
        open={driftOpen}
        modelId={model.id}
        sources={model.sources}
        canGenerate={canGenerate}
        onClose={() => setDriftOpen(false)}
        onRegenerate={regeneration.start}
        onAddDataset={canWrite ? openAddDataset : undefined}
        onEditDataset={canWrite ? (dataset) => navigate(editDatasetLink(model.id, dataset)) : undefined}
      />
      {addDataset && canWrite && (
        <AddDatasetFlow
          modelId={model.id}
          modelVersion={model.modelVersion}
          document={model.model}
          modelName={model.name}
          source={modelSource(model)}
          sources={model.sources}
          canReadConnections={hasPermission('connections:read')}
          table={addDataset.table}
          tableScope={addDataset.scope}
          notice={conceptOrigin && <ConceptNeedsTable origin={conceptOrigin} />}
          onSaved={(outcome) => {
            setAddDataset(null);
            setConceptLink((c) => (c && outcome.stored ? { ...c, saved: true } : null));
            setSnackbar({ open: true, message: outcome.message, severity: outcome.complete ? 'success' : 'warning' });
            navigate(`${modelTabPath(model.id, 'datasets')}?dataset=${encodeURIComponent(outcome.element.key)}`);
            void refresh();
          }}
          onClose={() => {
            setAddDataset(null);
            setConceptLink(null);
          }}
          onReload={() => void refresh()}
        />
      )}
      {regeneration.dialogs}

      {inUseDialog}
      {shareOpen && (
        <ShareDialog
          type="semantic_model"
          id={model.id}
          name={model.name}
          onClose={() => setShareOpen(false)}
          onChanged={(shared) => setModel((m) => (m?.access ? { ...m, access: { ...m.access, shared } } : m))}
        />
      )}

      {snackbarElement}
    </PageContainer>
    </WarehouseAccessProvider>
    </ModelContextInfoProvider>
  );
}
