/**
 * A semantic model (SMQ.11 shell, docs/research/semantic-model-quality.md §6):
 * the header (name, Ossie spec version, schema result, edit version,
 * description; Validate against Ossie, Import, Export, Delete), the review
 * progress card, and tabs that are route segments, so a link opens one:
 * `/semantic-models/:id/<overview|datasets|relationships|metrics|run-report|yaml>`.
 *
 * Built here: the shell and the Metrics tab; the Datasets tab is SMQ.12 and
 * the Relationships tab is SMQ.13; the Run report shows the last run's
 * outcome until SMQ.14. Write controls need `semantic_models:write`.
 * SMQ.16: "Schema changes" (drift), "Keep the model up to date" on Overview
 * and regeneration of datasets or failed tables (`semantic_models:generate`).
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link as RouterLink, useNavigate, useParams } from 'react-router-dom';
import {
  Alert,
  AlertTitle,
  Box,
  Button,
  Card,
  CardContent,
  Chip,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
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
  Sync as DriftIcon,
} from '@mui/icons-material';
import * as jsYaml from 'js-yaml';
import { getSemanticModel, exportSemanticModelYaml, deleteSemanticModel, validateSemanticModel } from '../services/api';
import { getElementSummary, type ElementSummaryCounts } from '../services/semanticModelElements';
import type { SemanticModel, SemanticModelValidation } from '../types';
import { usePermissions } from '../hooks/usePermissions';
import { YamlEditor } from '../components/semantic-models/YamlEditor';
import { ReviewProgressCard } from '../components/semantic-models/review/ReviewProgressCard';
import { MetricsReviewTab } from '../components/semantic-models/review/MetricsReviewTab';
import { DatasetsReviewTab } from '../components/semantic-models/review/DatasetsReviewTab';
import { RelationshipsReviewTab } from '../components/semantic-models/review/RelationshipsReviewTab';
import { RunReportSummary } from '../components/semantic-models/review/RunReportSummary';
import { useRegenerationFlow } from '../components/semantic-models/regeneration/useRegenerationFlow';
import { SchemaDriftDialog } from '../components/semantic-models/regeneration/SchemaDriftDialog';
import { KeepUpToDateCard } from '../components/semantic-models/regeneration/KeepUpToDateCard';
import type { OutstandingFailedTable } from '../services/semanticModelRegeneration';
import { CardSkeleton, ErrorBanner, PageContainer, PageHeader, StatusChip, useConfirm } from '../ui';

const BACK = { to: '/semantic-models', label: 'Semantic models' };

/** The tabs, in order. Each is a route segment; Overview is the bare address. */
export const MODEL_TABS = ['overview', 'datasets', 'relationships', 'metrics', 'run-report', 'yaml'] as const;
export type ModelTab = (typeof MODEL_TABS)[number];

const TAB_LABEL: Record<ModelTab, string> = {
  overview: 'Overview',
  datasets: 'Datasets',
  relationships: 'Relationships',
  metrics: 'Metrics',
  'run-report': 'Run report',
  yaml: 'YAML',
};

function asTab(segment: string | undefined): ModelTab {
  return (MODEL_TABS as readonly string[]).includes(segment ?? '') ? (segment as ModelTab) : 'overview';
}

/** The address of a tab of a model. */
export function modelTabPath(id: string, tab: ModelTab): string {
  return tab === 'overview' ? `/semantic-models/${id}` : `/semantic-models/${id}/${tab}`;
}

/** Saves text as a file through a temporary object URL. */
function downloadText(text: string, fileName: string) {
  const blob = new Blob([text], { type: 'text/yaml' });
  const url = window.URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.URL.revokeObjectURL(url);
}

/** The Ossie chips of the header: spec version, schema result, edit version. */
function OssieChips({ model }: { model: SemanticModel }) {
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
    </Box>
  );
}

function OverviewTab({ model }: { model: SemanticModel }) {
  return (
    <Card variant="outlined">
      <CardContent>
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
        </Box>
        <Divider sx={{ my: 2 }} />
        <Typography variant="subtitle2" color="text.secondary" gutterBottom>
          Timestamps
        </Typography>
        <Typography variant="body2">Created: {new Date(model.createdAt).toLocaleString()}</Typography>
        <Typography variant="body2">Updated: {new Date(model.updatedAt).toLocaleString()}</Typography>
        <Typography variant="body2">Version: {model.modelVersion}</Typography>
      </CardContent>
    </Card>
  );
}

/** The result of "Validate against Ossie". */
function ValidationDialog({ result, onClose }: { result: SemanticModelValidation | null; onClose: () => void }) {
  const problems = result?.problems ?? [];
  const fatal = result?.fatalIssues ?? [];
  return (
    <Dialog open={result !== null} onClose={onClose} fullWidth maxWidth="sm" aria-labelledby="ossie-validation-title">
      <DialogTitle id="ossie-validation-title">Validate against Ossie</DialogTitle>
      <DialogContent sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
        {result?.isValid ? (
          <Alert severity="success">{result.specVersion ? `The model is valid against the Ossie ${result.specVersion} schema.` : 'The model is valid against the Ossie schema.'}</Alert>
        ) : (
          <Alert severity="error">
            <AlertTitle>{`${(problems.length + fatal.length).toLocaleString('en-US')} ${problems.length + fatal.length === 1 ? 'problem' : 'problems'}`}</AlertTitle>
            <Box component="ul" sx={{ m: 0, pl: 2 }}>
              {fatal.map((f) => (
                <li key={f}>{f}</li>
              ))}
              {problems.map((p) => (
                <li key={`${p.pointer}:${p.message}`}>
                  <Box component="code" sx={{ fontFamily: 'monospace' }}>{p.pointer || '/'}</Box>: {p.message}
                </li>
              ))}
            </Box>
            {result?.truncated && <Typography variant="body2" sx={{ mt: 1 }}>Only the first problems are listed.</Typography>}
          </Alert>
        )}
        {(result?.warnings.length ?? 0) > 0 && (
          <Alert severity="warning">
            <AlertTitle>Warnings</AlertTitle>
            <Box component="ul" sx={{ m: 0, pl: 2 }}>
              {result!.warnings.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </Box>
          </Alert>
        )}
        <Typography variant="body2" color="text.secondary">
          Nothing was saved. The check ran on the stored model.
        </Typography>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} sx={{ minHeight: 44 }}>
          Close
        </Button>
      </DialogActions>
    </Dialog>
  );
}

export default function SemanticModelDetailPage() {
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
  const [reloadKey, setReloadKey] = useState(0);
  const [validating, setValidating] = useState(false);
  const [validation, setValidation] = useState<SemanticModelValidation | null>(null);
  const [snackbar, setSnackbar] = useState<{ open: boolean; message: string; severity: 'success' | 'error' }>({
    open: false,
    message: '',
    severity: 'success',
  });
  const confirm = useConfirm();
  const { hasPermission } = usePermissions();
  const canDelete = hasPermission('semantic_models:delete');
  const canWrite = hasPermission('semantic_models:write');
  const canGenerate = hasPermission('semantic_models:generate');
  const [driftOpen, setDriftOpen] = useState(false);

  const loadSummary = useCallback(async (modelId: string) => {
    try {
      setSummary(await getElementSummary(modelId));
      setSummaryError(null);
    } catch (err) {
      setSummaryError(err instanceof Error ? err.message : 'The review counts could not be loaded');
    }
  }, []);

  // First load (and Retry): the skeleton shows until the model is here
  useEffect(() => {
    if (!id) return;
    const fetchModel = async () => {
      setIsLoading(true);
      setError(null);
      try {
        setModel(await getSemanticModel(id));
      } catch (err) {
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
      setModel(await getSemanticModel(id));
    } catch (err) {
      setSnackbar({ open: true, message: err instanceof Error ? err.message : 'Failed to reload the model', severity: 'error' });
    }
    await loadSummary(id);
  }, [id, loadSummary]);

  // SMQ.16: tables no run could generate yet (older APIs: the last run's list)
  const failedTables: OutstandingFailedTable[] = useMemo(
    () => model?.failedTables ?? (model?.lastRun?.failedTables ?? []).map((t) => ({ ...t, runId: model!.lastRun!.id })),
    [model],
  );
  const regeneration = useRegenerationFlow({
    modelId: model?.id ?? id ?? '',
    modelVersion: model?.modelVersion ?? 0,
    failedTables,
    onFinished: () => void refresh(),
  });

  useEffect(() => {
    if (!id || tab !== 'yaml' || yaml) return;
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
  }, [id, tab, yaml]);

  const handleYamlSave = useCallback(
    (updatedModel: any) => {
      setModel((m) => (m ? { ...m, ...updatedModel } : updatedModel));
      if (updatedModel.model) {
        try {
          setYaml(jsYaml.dump(updatedModel.model, { indent: 2, lineWidth: 120, noRefs: true }));
        } catch {
          setYaml('');
        }
      }
      if (id) void loadSummary(id);
    },
    [id, loadSummary],
  );

  const handleExport = async () => {
    if (!model) return;
    try {
      const result = yaml ? { yaml } : await exportSemanticModelYaml(model.id);
      downloadText(result.yaml, `${model.name.replace(/[^a-z0-9]/gi, '_').toLowerCase()}.yaml`);
      setSnackbar({ open: true, message: 'YAML exported successfully', severity: 'success' });
    } catch (err) {
      setSnackbar({ open: true, message: err instanceof Error ? err.message : 'Failed to export YAML', severity: 'error' });
    }
  };

  const handleValidate = async () => {
    if (!model?.model) return;
    setValidating(true);
    try {
      setValidation(await validateSemanticModel(model.model));
    } catch (err) {
      setSnackbar({ open: true, message: err instanceof Error ? err.message : 'Validation failed to run', severity: 'error' });
    } finally {
      setValidating(false);
    }
  };

  const handleDelete = async () => {
    if (!model) return;
    const ok = await confirm({
      title: 'Delete semantic model',
      body: `Delete "${model.name}"? Ontologies built from it stop working. This cannot be undone.`,
      confirmLabel: 'Delete',
      destructive: true,
    });
    if (!ok) return;
    try {
      await deleteSemanticModel(model.id);
      navigate('/semantic-models');
    } catch (err) {
      setSnackbar({ open: true, message: err instanceof Error ? err.message : 'Failed to delete semantic model', severity: 'error' });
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

  if (error || !model) {
    return (
      <PageContainer width="wide">
        <PageHeader title="Semantic model" back={BACK} />
        <ErrorBanner error={error || 'Semantic model not found'} onRetry={error ? () => setReloadKey((k) => k + 1) : undefined} />
      </PageContainer>
    );
  }

  const tabCount = (t: ModelTab): number | null => {
    if (!summary) return null;
    if (t === 'datasets') return summary.byKind.dataset.total;
    if (t === 'relationships') return summary.byKind.relationship.total;
    if (t === 'metrics') return summary.byKind.metric.total;
    return null;
  };

  return (
    <PageContainer width="wide">
      <PageHeader
        title={model.name}
        subtitle={model.description || undefined}
        back={BACK}
        actions={[
          {
            key: 'validate',
            label: validating ? 'Validating…' : 'Validate against Ossie',
            Icon: ValidateIcon,
            onClick: () => void handleValidate(),
            disabled: !model.model || validating,
            hidden: !canWrite,
          },
          {
            key: 'import',
            label: 'Import',
            Icon: ImportIcon,
            disabled: true,
            hidden: !canWrite,
            tooltip: 'Importing an Ossie document is coming soon',
          },
          { key: 'drift', label: 'Schema changes', Icon: DriftIcon, onClick: () => setDriftOpen(true), disabled: !model.model },
          { key: 'export', label: 'Export YAML', Icon: DownloadIcon, onClick: () => void handleExport(), disabled: !model.model },
          { key: 'delete', label: 'Delete', Icon: DeleteIcon, color: 'error', onClick: () => void handleDelete(), hidden: !canDelete },
        ]}
      >
        <OssieChips model={model} />
      </PageHeader>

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
            <OverviewTab model={model} />
            {model.model && (
              <KeepUpToDateCard failedTables={failedTables} canGenerate={canGenerate} onRegenerate={regeneration.start} onCheckDrift={() => setDriftOpen(true)} />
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
            canWrite={canWrite}
            canGenerate={canGenerate}
            onRegenerate={regeneration.start}
            onChanged={() => void refresh()}
            onReload={() => void refresh()}
          />
        )}
        {tab === 'relationships' && (
          <RelationshipsReviewTab
            modelId={model.id}
            document={model.model}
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
        {tab === 'run-report' && <RunReportSummary lastRun={model.lastRun} />}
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
              onSaveSuccess={handleYamlSave}
              onReload={() => void refresh()}
            />
          ))}
      </Box>

      <ValidationDialog result={validation} onClose={() => setValidation(null)} />
      <SchemaDriftDialog open={driftOpen} modelId={model.id} canGenerate={canGenerate} onClose={() => setDriftOpen(false)} onRegenerate={regeneration.start} />
      {regeneration.dialogs}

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
    </PageContainer>
  );
}
