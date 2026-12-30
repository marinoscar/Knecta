// "Generated semantics" on the suite page (BM.28, #295; docs/specs/BENCHMARKS.md §4.3):
// the suite's second, generated variant: the semantic model Knecta's own agent
// wrote for the suite database and the ontology built from it. Shows its state
// (not generated, generating, ready, stale, failed), the model it was made with,
// what it cost and its score against gold, with Generate / Regenerate (needs
// `benchmarks:run` and `ontologies:write`; the cost estimate is shown in the
// confirm dialog first) and Delete (`benchmarks:run`; confirmed with `useConfirm`).
// Polls every 5 s while a generation or a deletion runs, and shows its steps
// (#829); one that failed too, also when the variant before it is still in use.
// Never a warehouse value.
import AutoAwesomeOutlinedIcon from '@mui/icons-material/AutoAwesomeOutlined';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutline';
import RefreshIcon from '@mui/icons-material/Refresh';
import { Alert, Box, Button, CircularProgress, Link, Paper, Stack, Typography } from '@mui/material';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link as RouterLink } from 'react-router-dom';

import { BENCHMARKS_POLL_MS } from '../../../hooks/useBenchmarksOverview';
import { usePolling } from '../../../hooks/usePolling';
import { estimateGeneratedSemantics, generateSemantics, getGeneratedSemantics, removeGeneratedSemantics } from '../../../services/benchmarks';
import type { BenchmarkGeneratedElementScore, BenchmarkGeneratedSemantics, BenchmarkGenerationEstimate } from '../../../types/benchmarks';
import { CATCHES_UP, ConnectionNotice, ErrorBanner, JobStatusCompact, ListSkeleton, StatusChip, statusLabel, useConfirm, RelativeTime, toValidDate } from '../../../ui';
import { UNKNOWN_COST, formatShare, formatUsdSmall, knownCostText } from '../format';
import { BenchmarkJobCard } from '../jobs/BenchmarkJobCard';
import { isJobRunning } from '../jobs/benchmarkJobText';

/** The variant's state as one word: `stale` is a ready variant made with other settings. */
export type GeneratedVariantState = 'none' | 'generating' | 'uninstalling' | 'ready' | 'stale' | 'failed';

export function generatedVariantState(g: Pick<BenchmarkGeneratedSemantics, 'status' | 'stale'>): GeneratedVariantState {
  if (g.status === 'ready') return g.stale ? 'stale' : 'ready';
  return g.status;
}

const CHIP: Record<GeneratedVariantState, { status: string; label: string }> = {
  none: { status: 'draft', label: 'Not generated' },
  generating: { status: 'generating', label: 'Generating' },
  uninstalling: { status: 'running', label: 'Deleting' },
  ready: { status: 'ready', label: 'Ready' },
  stale: { status: 'partial', label: 'Stale' },
  failed: { status: 'failed', label: 'Failed' },
};

/** "OpenAI · gpt-5.5": the provider and model the variant was generated with; null when not recorded. */
function modelText(g: BenchmarkGeneratedSemantics): string | null {
  const provider = g.settings?.provider ?? g.run?.llmProvider ?? null;
  const model = g.settings?.model ?? g.run?.llmModel ?? null;
  if (!provider && !model) return null;
  return [provider, model].filter(Boolean).join(' · ');
}

/** "$0.412", "at least $0.412", "Unknown" when its model has no price, or null when not recorded. */
function costText(g: BenchmarkGeneratedSemantics): string | null {
  if (g.cost) return knownCostText(g.cost.usd, g.cost.known);
  // Tokens were counted, so a missing cost is a missing price.
  return g.usage ? UNKNOWN_COST : null;
}

/** "15 model calls · 48,210 tokens", or null. */
function usageText(g: BenchmarkGeneratedSemantics): string | null {
  const calls = g.usage?.llmCalls ?? g.run?.llmCalls ?? null;
  const tokens = g.usage?.totalTokens ?? g.run?.totalTokens ?? null;
  const parts: string[] = [];
  if (calls !== null) parts.push(`${calls.toLocaleString('en-US')} model ${calls === 1 ? 'call' : 'calls'}`);
  if (tokens !== null) parts.push(`${tokens.toLocaleString('en-US')} tokens`);
  return parts.length > 0 ? parts.join(' · ') : null;
}

/** "F1 92.3% (12 of 13 matched)", or "Not scored". */
function scoreText(s: BenchmarkGeneratedElementScore | undefined, inconclusive = false): string {
  if (!s) return 'Not scored';
  if (inconclusive) return 'Inconclusive';
  const f1 = formatShare(s.f1);
  return f1 ? `F1 ${f1} (${s.matched} of ${s.gold} matched)` : `${s.matched} of ${s.gold} matched`;
}

/** What generating would cost, in a sentence for the confirm dialog. */
export function generationEstimateText(estimate: BenchmarkGenerationEstimate | null, regenerate: boolean): string {
  if (!estimate) return 'The cost could not be estimated.';
  if (estimate.cached && regenerate) {
    const last = estimate.lastCost ? knownCostText(estimate.lastCost.usd, estimate.lastCost.known) : null;
    if (last === UNKNOWN_COST) {
      return 'The current generated model is up to date; regenerating runs the agent again. The cost of the last generation is unknown: its model has no price.';
    }
    return last
      ? `The current generated model is up to date; regenerating runs the agent again. The last generation cost ${last}.`
      : 'The current generated model is up to date; regenerating runs the agent again.';
  }
  if (estimate.cached) return 'A current generated model exists: it is reused and nothing is spent.';
  if (estimate.usd === null && estimate.basis !== 'none') return 'Estimated cost unknown: no price is known for the model of the last generation.';
  if (estimate.usd === null) return 'No generation has run on this suite yet, so there is no cost estimate: one model call per table plus a few more.';
  const cost = formatUsdSmall(estimate.usd, !estimate.known);
  return `Estimated cost ${estimate.known ? 'about ' : ''}${cost}, from the last generation at today's prices.`;
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <Typography variant="body2" color="text.secondary">
        {label}
      </Typography>
      <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>
        {children}
      </Typography>
    </>
  );
}

export interface GeneratedSemanticsSectionProps {
  suiteKey: string;
  /** `benchmarks:run`: Delete, and Generate with `canWriteOntology`. Without it the section is read-only. */
  canRun: boolean;
  /** `ontologies:write`: generating builds an ontology as the signed-in user. */
  canWriteOntology: boolean;
  /** `ontologies:read`: the ontology id links to its page. */
  canOpenOntology?: boolean;
  /** Why the suite cannot be changed now (busy, or a benchmark on it is live); null when it can. */
  blocked: string | null;
  /** Called after a generation starts or the variant is deleted. */
  onChanged?: () => void;
}

export function GeneratedSemanticsSection({ suiteKey, canRun, canWriteOntology, canOpenOntology, blocked, onChanged }: GeneratedSemanticsSectionProps) {
  const confirm = useConfirm();
  const [data, setData] = useState<BenchmarkGeneratedSemantics | undefined>(undefined);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [working, setWorking] = useState<'estimate' | 'generate' | 'delete' | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  /** With `silent`, a failure keeps what is on screen and rejects. */
  const load = useCallback(async (silent = false) => {
    try {
      const g = await getGeneratedSemantics(suiteKey);
      if (!mounted.current) return;
      setData(g);
      setLoadError(null);
    } catch (err) {
      if (silent) throw err;
      if (mounted.current) setLoadError(err instanceof Error && err.message ? err.message : 'Could not load the generated semantics');
    }
  }, [suiteKey]);

  useEffect(() => {
    setData(undefined);
    void load();
  }, [load]);

  const state = data ? generatedVariantState(data) : null;

  const { failing, lastSuccessAt } = usePolling(() => load(true), { active: state === 'generating' || state === 'uninstalling', intervalMs: BENCHMARKS_POLL_MS });

  const errorText = (err: unknown, fallback: string) => (err instanceof Error && err.message ? err.message : fallback);

  const generate = async () => {
    if (!state) return;
    const regenerate = state !== 'none';
    setActionError(null);
    setNotice(null);
    setWorking('estimate');
    let estimate: BenchmarkGenerationEstimate | null = null;
    let estimateError: string | null = null;
    try {
      estimate = await estimateGeneratedSemantics(suiteKey);
    } catch (err) {
      estimateError = errorText(err, 'it could not be read');
    }
    setWorking(null);
    const ok = await confirm({
      title: regenerate ? 'Regenerate the semantic model?' : 'Generate the semantic model?',
      body: (
        <>
          <Box component="span" sx={{ display: 'block', mb: 1, fontWeight: 600 }}>
            {estimateError ? `The cost could not be estimated: ${estimateError}.` : generationEstimateText(estimate, regenerate)}
          </Box>
          Knecta&apos;s semantic-model agent writes a model for the suite database and builds an ontology from it, switched off in the Data Agent. It
          runs in the background and spends tokens on the configured LLM provider.
          {regenerate ? ' The current generated model stays until the new one is ready.' : ''}
        </>
      ),
      confirmLabel: regenerate ? 'Regenerate' : 'Generate',
    });
    if (!ok) return;
    setWorking('generate');
    try {
      const result = await generateSemantics(suiteKey, { regenerate });
      if (!mounted.current) return;
      setData(result);
      setNotice(result.reused ? 'A current generated model already existed: it was reused and nothing was spent.' : 'Generation started.');
      onChanged?.();
    } catch (err) {
      if (mounted.current) setActionError(errorText(err, 'Could not start the generation'));
    } finally {
      if (mounted.current) setWorking(null);
      await load();
    }
  };

  const remove = async () => {
    const ok = await confirm({
      title: 'Delete the generated semantics?',
      body: 'Deletes the generated semantic model and its ontology (graph included). Benchmarks that ran on it keep their results. Generating it again spends tokens.',
      confirmLabel: 'Delete generated semantics',
      destructive: true,
    });
    if (ok) await startRemoval();
  };

  const startRemoval = async () => {
    setActionError(null);
    setNotice(null);
    setWorking('delete');
    try {
      await removeGeneratedSemantics(suiteKey);
      if (mounted.current) setNotice('Deleting the generated semantics.');
      onChanged?.();
    } catch (err) {
      if (mounted.current) setActionError(errorText(err, 'Could not delete the generated semantics'));
    } finally {
      if (mounted.current) setWorking(null);
      await load();
    }
  };

  // ─── Actions ──────────────────────────────────────────────────────────────
  const generating = state === 'generating';
  const deleting = state === 'uninstalling';
  const generateLabel = state === 'none' ? 'Generate' : 'Regenerate';
  /** Why Generate cannot run now; null when it can. */
  const generateBlocked = !canWriteOntology
    ? 'Generating builds an ontology as you: it needs the ontologies:write permission.'
    : generating
      ? 'A generation is under way.'
      : deleting
        ? 'Wait for the deletion to end.'
        : blocked;
  const deleteBlocked = generating ? 'Wait for the generation to end.' : deleting ? 'The deletion is under way.' : blocked;
  const showDelete = canRun && !!state && state !== 'none';

  const chip = state ? CHIP[state] : null;

  // ─── Progress ─────────────────────────────────────────────────────────────
  const busy = generating || deleting;
  const progress = data?.progress ?? null;
  /** What the state speaks of: a stored job that does not run is not the one of a busy variant. */
  const job = progress && (busy ? isJobRunning(progress) : progress.status === 'failed') ? progress : null;
  const removalFailed = job?.kind === 'remove_generated' && !busy;
  const generationFailed = job?.kind === 'generate' && !busy;
  /** It failed, and the variant is still in place. */
  const kept = !busy && (state === 'ready' || state === 'stale');
  const retry = !job?.canRetry || !canRun
    ? undefined
    : removalFailed
      ? deleteBlocked === null ? () => void startRemoval() : undefined
      : generateBlocked === null ? () => void generate() : undefined;
  /** Of the generation that runs over a ready variant. */
  const replaces = generating && data?.ontology ? 'You can leave this page: it goes on in the background. The current generated model stays until the new one is ready.' : null;
  const lost = failing ? (
    <ConnectionNotice>
      This does not stop the {deleting ? 'deletion' : 'generation'}. {CATCHES_UP}
    </ConnectionNotice>
  ) : null;

  return (
    <Paper variant="outlined" component="section" aria-label="Generated semantics" sx={{ p: { xs: 2, sm: 3 }, minWidth: 0 }}>
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} sx={{ justifyContent: 'space-between', alignItems: { sm: 'center' }, mb: 1 }}>
        <Stack direction="row" spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap' }} useFlexGap>
          <Typography variant="h6" component="h2">
            Generated semantics
          </Typography>
          {chip && <StatusChip status={chip.status} label={chip.label} />}
        </Stack>
        {canRun && state && (
          <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }}>
            <Button
              variant={!retry && (state === 'none' || state === 'stale' || state === 'failed') ? 'contained' : 'outlined'}
              startIcon={
                working === 'estimate' || working === 'generate' ? (
                  <CircularProgress size={18} color="inherit" />
                ) : state === 'none' ? (
                  <AutoAwesomeOutlinedIcon />
                ) : (
                  <RefreshIcon />
                )
              }
              onClick={() => void generate()}
              disabled={generateBlocked !== null || working !== null}
              sx={{ minHeight: 44 }}
            >
              {generateLabel}
            </Button>
            {showDelete && (
              <Button
                variant="outlined"
                color="error"
                startIcon={working === 'delete' ? <CircularProgress size={18} color="inherit" /> : <DeleteOutlineIcon />}
                onClick={() => void remove()}
                disabled={deleteBlocked !== null || working !== null}
                sx={{ minHeight: 44 }}
              >
                Delete
              </Button>
            )}
          </Stack>
        )}
      </Stack>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
        A second semantic model of this suite, written by Knecta&apos;s own agent, with an ontology built from it (switched off in the Data Agent). An
        arm with Generated semantics answers on it, so the benchmark measures the whole pipeline.
      </Typography>

      {canRun && state && generateBlocked && !generating && (
        <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
          {generateLabel} is unavailable: {generateBlocked}
        </Typography>
      )}

      <ErrorBanner error={actionError} onClose={() => setActionError(null)} />
      {notice && (
        <Alert severity="success" sx={{ mb: 2 }} onClose={() => setNotice(null)}>
          {notice}
        </Alert>
      )}

      {!data ? (
        loadError ? (
          <ErrorBanner error={loadError} onRetry={() => void load()} />
        ) : (
          <ListSkeleton rows={2} />
        )
      ) : (
        <Stack spacing={2}>
          {!job && lost}
          {job && (
            <BenchmarkJobCard
              progress={job}
              notice={lost}
              lastUpdateAt={lastSuccessAt}
              message={data.errorMessage}
              failedTone={kept ? 'warning' : 'error'}
              onRetry={retry}
              retrying={working !== null}
              footer={kept ? (generationFailed ? 'The generated model from before is still in place.' : 'The generated model is still in place.') : replaces}
            />
          )}
          {busy && !job && (
            // A version before #829 started it
            <JobStatusCompact
              status={deleting ? 'deleting' : 'generating'}
              statusLabel={deleting ? 'Deleting…' : 'Generating…'}
              line="Its steps were not recorded"
              percent={null}
              percentLabel={deleting ? 'Deleting the generated semantics' : 'Generating the semantic model'}
              fullWidth
            />
          )}
          {state === 'none' && (
            <Typography variant="body2">Not generated yet. Generate it to add Generated semantics arms to a benchmark on this suite.</Typography>
          )}
          {state === 'stale' && (
            <Alert severity="warning">
              Made with other settings, suite version or data. Benchmarks refuse it until you regenerate it.
            </Alert>
          )}
          {state === 'failed' && !job && (
            <Alert severity="error" sx={{ overflowWrap: 'anywhere' }}>
              The last generation failed{data.errorMessage ? `: ${data.errorMessage}` : '.'} Generate it again; benchmarks cannot use it until it is ready.
            </Alert>
          )}
          {state !== 'none' && (
            <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'auto minmax(0, 1fr)', md: 'auto minmax(0, 1fr) auto minmax(0, 1fr)' }, columnGap: 2, rowGap: 0.5 }}>
              <Fact label="Model">{modelText(data) ?? 'Not recorded'}</Fact>
              <Fact label="Cost">{costText(data) ?? 'Not recorded'}</Fact>
              <Fact label="Usage">{usageText(data) ?? 'Not recorded'}</Fact>
              <Fact label="Generated">{toValidDate(data.generatedAt) ? <RelativeTime value={data.generatedAt} /> : generating ? 'In progress' : 'Not recorded'}</Fact>
              {data.score && (
                <>
                  <Fact label="Relationships">{scoreText(data.score.relationships)}</Fact>
                  <Fact label="Metrics">{scoreText(data.score.metrics, data.score.metrics?.status === 'inconclusive')}</Fact>
                  <Fact label="Primary keys">{scoreText(data.score.primaryKeys)}</Fact>
                </>
              )}
              {data.ontology && (
                <Fact label="Ontology">
                  {canOpenOntology ? (
                    <Link component={RouterLink} to={`/ontologies/${encodeURIComponent(data.ontology.id)}`} underline="hover">
                      Open generated ontology
                    </Link>
                  ) : (
                    statusLabel(data.ontology.status)
                  )}
                </Fact>
              )}
            </Box>
          )}
        </Stack>
      )}
    </Paper>
  );
}
