// `/admin/settings/benchmarks/new` (issue #252, docs/specs/BENCHMARKS.md §11.2, §13):
// configure and start a benchmark knowing what it will cost. Name, suite
// (installed suites; the others disabled with the reason), categories with their
// question counts, arms (label, provider, model, mode; up to `benchmarks.maxArms`),
// trials per question, budget and trial timeout. The side panel shows the
// estimate from `POST /api/benchmarks/estimate`, refreshed on change (debounced).
// Start confirms with `useConfirm`, then opens the benchmark's page. Reading the
// page needs `benchmarks:read` (the Benchmarks card's guard); starting needs
// `benchmarks:run`. `?suite=<key>` preselects a suite (the suite page's Run benchmark).
// `?from=<id>` prefills the form from that benchmark (the detail page's Run again, #254).
// BM.28 (#295): the suite list also offers ontology suites (`ontology:<id>`, BM.20),
// and each arm chooses its semantics (gold or the suite's generated variant, BM.19);
// Generated is disabled with the reason until the variant is ready and current.
// BM.29 (#300): a public pack with hints offers "Give every arm the pack's hints"
// (off by default), sent as `hints` in the estimate and the start.
// MDL.9 (#1395): an arm runs on a registered model, or on a provider and a model name.
import LockOutlinedIcon from '@mui/icons-material/LockOutlined';
import {
  Alert,
  Box,
  Button,
  Checkbox,
  FormControl,
  FormControlLabel,
  FormGroup,
  FormHelperText,
  FormLabel,
  Paper,
  Radio,
  RadioGroup,
  Stack,
  Switch,
  TextField,
  Typography,
} from '@mui/material';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link as RouterLink, useNavigate, useSearchParams } from 'react-router-dom';

import { ArmsEditor } from '../../components/benchmarks/new/ArmsEditor';
import { EstimatePanel, unpricedText } from '../../components/benchmarks/new/EstimatePanel';
import {
  FALLBACK_DEFAULTS,
  LIMITS,
  firstArm,
  formFromBenchmark,
  formatSpendRange,
  generatedUnavailableReason,
  isOntologySuiteKey,
  isValid,
  nextArm,
  suiteHasHints,
  toCreateBody,
  toEstimateBody,
  trialsText,
  validateForm,
  type ArmDraft,
  type BenchmarkFormDefaults,
  type BenchmarkFormState,
} from '../../components/benchmarks/new/form';
import { NO_MODELS, loadModels, modelRefusalText, withProviderIds, type ModelCatalogue } from '../../components/benchmarks/new/models';
import { suiteStateChip } from '../../components/benchmarks/format';
import { useBenchmarkEstimate } from '../../hooks/useBenchmarkEstimate';
import { isSuiteInstalled } from '../../hooks/useBenchmarksOverview';
import { usePermissions } from '../../hooks/usePermissions';
import { api, ApiError, getLlmProviders } from '../../services/api';
import {
  createBenchmark,
  getBenchmark,
  getBenchmarkSuite,
  getBenchmarkSuites,
  getBenchmarks,
  getGeneratedSemantics,
  getOntologyBenchmarkSuites,
} from '../../services/benchmarks';
import type { LLMProviderInfo } from '../../types';
import {
  isBenchmarkLive,
  type BenchmarkDetail,
  type BenchmarkGeneratedSemantics,
  type BenchmarkOntologySuite,
  type BenchmarkSuite,
  type BenchmarkSuiteDetail,
} from '../../types/benchmarks';
import { CardSkeleton, EmptyState, ErrorBanner, PageContainer, PageHeader, useBreakpoint, useConfirm } from '../../ui';
import { BENCHMARKS_PATH } from './BenchmarksPage';

const BACK = { to: BENCHMARKS_PATH, label: 'Benchmarks' };

/** The benchmark's page (BM.16, #253). */
export function benchmarkPath(id: string): string {
  return `${BENCHMARKS_PATH}/${encodeURIComponent(id)}`;
}

export function suitePath(key: string): string {
  return `${BENCHMARKS_PATH}/suites/${encodeURIComponent(key)}`;
}

/** A refused start, with where to go to fix it. */
interface StartError {
  message: string;
  link?: { to: string; label: string };
}

type Field = 'name' | 'suite' | 'categories' | 'arms' | 'trials' | 'budget' | 'timeout';

function message(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

/** The `benchmarks` block of the system settings; the API's defaults when it cannot be read. */
async function loadDefaults(): Promise<BenchmarkFormDefaults> {
  try {
    const settings = await api.get<{ benchmarks?: Partial<BenchmarkFormDefaults> }>('/system-settings');
    const b = settings?.benchmarks ?? {};
    const pick = (v: unknown, fallback: number) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
    return {
      defaultTrials: pick(b.defaultTrials, FALLBACK_DEFAULTS.defaultTrials),
      defaultBudgetUsd: pick(b.defaultBudgetUsd, FALLBACK_DEFAULTS.defaultBudgetUsd),
      trialTimeoutSeconds: pick(b.trialTimeoutSeconds, FALLBACK_DEFAULTS.trialTimeoutSeconds),
      maxArms: pick(b.maxArms, FALLBACK_DEFAULTS.maxArms),
    };
  } catch {
    return FALLBACK_DEFAULTS;
  }
}

/** What the "Run again" prefill (`?from=`) carried over, and what it could not. */
interface PrefillNotice {
  sourceName: string;
  notes: string[];
}

/** The benchmark `?from=` names; null (with the reason in `onError`) when it cannot be read. */
async function loadSource(id: string | null, onError: (text: string) => void): Promise<BenchmarkDetail | null> {
  if (!id) return null;
  try {
    return await getBenchmark(id);
  } catch (err) {
    onError(`Could not prefill the form from that benchmark: ${message(err, 'it could not be read')}. Fill it in below.`);
    return null;
  }
}

/** Why a suite cannot be chosen; null when it can. */
function suiteUnavailable(suite: BenchmarkSuite): string | null {
  if (isSuiteInstalled(suite)) return null;
  return suiteStateChip(suite.state).label;
}

/** Why an ontology suite cannot be chosen, in words for its card; null when it can. */
function ontologySuiteUnavailable(suite: BenchmarkOntologySuite): string | null {
  if (suite.available) return null;
  if (suite.state === 'ontology_out_of_date') return 'Ontology out of date: rebuild it before benchmarking it';
  return `Needs at least ${suite.minVerifiedQueries} active verified queries`;
}

/** "1 verified query", "12 verified queries". */
function verifiedQueriesText(n: number): string {
  return `${n} verified ${n === 1 ? 'query' : 'queries'}`;
}

/** The ontology suites, or none when they cannot be read (they are an extra). */
async function loadOntologySuites(): Promise<BenchmarkOntologySuite[]> {
  try {
    return await getOntologyBenchmarkSuites();
  } catch {
    return [];
  }
}

/** The clear message of a refused generated arm (409 `GENERATED_SEMANTICS_*`). */
export const GENERATED_START_MESSAGES: Record<string, string> = {
  GENERATED_SEMANTICS_NOT_READY:
    'An arm uses generated semantics, but this suite has no ready generated model. Generate it on the suite page, or set the arm to Gold.',
  GENERATED_SEMANTICS_STALE:
    'An arm uses generated semantics, but the generated model was made with other settings, suite version or data. Regenerate it on the suite page, or set the arm to Gold.',
};

function Section({ title, aside, children }: { title?: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <Paper variant="outlined" component="section" aria-label={title} sx={{ p: { xs: 2, sm: 3 }, minWidth: 0 }}>
      {(title || aside) && (
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} sx={{ justifyContent: 'space-between', alignItems: { sm: 'baseline' }, mb: 2 }}>
          {title && (
            <Typography variant="h6" component="h2">
              {title}
            </Typography>
          )}
          {aside && (
            <Typography variant="body2" color="text.secondary">
              {aside}
            </Typography>
          )}
        </Stack>
      )}
      {children}
    </Paper>
  );
}

export default function NewBenchmarkPage() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const confirm = useConfirm();
  const { isPhone } = useBreakpoint();
  const { hasPermission } = usePermissions();
  const canRun = hasPermission('benchmarks:run');
  const canManageModels = hasPermission('llm_providers:write');

  const [suites, setSuites] = useState<BenchmarkSuite[] | null>(null);
  const [ontologySuites, setOntologySuites] = useState<BenchmarkOntologySuite[]>([]);
  // The chosen built-in suite's generated variant: undefined while loading, null when unreadable.
  const [generated, setGenerated] = useState<BenchmarkGeneratedSemantics | null | undefined>(undefined);
  const [providers, setProviders] = useState<LLMProviderInfo[] | null>(null);
  const [catalogue, setCatalogue] = useState<ModelCatalogue>(NO_MODELS);
  const [defaults, setDefaults] = useState<BenchmarkFormDefaults | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [detail, setDetail] = useState<BenchmarkSuiteDetail | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);

  const [form, setForm] = useState<BenchmarkFormState | null>(null);
  const [touched, setTouched] = useState<Set<Field>>(new Set());
  const [attempted, setAttempted] = useState(false);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<StartError | null>(null);
  const [prefill, setPrefill] = useState<PrefillNotice | null>(null);
  const [prefillError, setPrefillError] = useState<string | null>(null);
  // Categories of the `?from=` benchmark, ticked once its suite's categories load (then cleared).
  const prefillCategories = useRef<{ suite: string; categories: string[] } | null>(null);
  // The form once built: a reload (Retry) never prefills over what was typed.
  const formRef = useRef<BenchmarkFormState | null>(null);
  formRef.current = form;

  // ─── Load suites, providers and defaults; then build the form ─────────────
  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const modelsLoading = loadModels(canManageModels);
      const [s, own, p, models, d, source] = await Promise.all([
        getBenchmarkSuites(),
        loadOntologySuites(),
        // Registered models are enough: without the right to read the providers, an arm still has its model.
        getLlmProviders().catch(async (err: unknown) => {
          if ((await modelsLoading).models.length === 0) throw err;
          return { providers: [] };
        }),
        modelsLoading,
        loadDefaults(),
        loadSource(params.get('from'), setPrefillError),
      ]);
      const enabled = withProviderIds(p.providers ?? []);
      setSuites(s);
      setOntologySuites(own);
      setProviders(enabled);
      setCatalogue(models);
      setDefaults(d);
      const wanted = source?.suiteKey ?? params.get('suite');
      const selectable = [...s.filter(isSuiteInstalled).map((x) => x.key), ...own.filter((x) => x.available).map((x) => x.key)];
      const suite = selectable.find((k) => k === wanted) ?? selectable[0] ?? '';
      let initial: BenchmarkFormState = {
        name: '',
        suite,
        categories: [],
        arms: [firstArm(enabled, models.models)],
        trials: String(d.defaultTrials),
        budget: String(d.defaultBudgetUsd),
        timeout: String(d.trialTimeoutSeconds),
        hints: false,
      };
      if (source && !formRef.current) {
        const result = formFromBenchmark(source, enabled, d, suite, models);
        const notes: string[] = [];
        if (suite !== source.suiteKey) {
          notes.push(
            isOntologySuiteKey(source.suiteKey)
              ? 'Its ontology suite is not available now, so another suite is selected.'
              : `Its suite ${source.suiteKey} is not installed, so another suite is selected.`,
          );
        }
        if (result.missingProviders.length > 0) {
          const which = result.missingProviders.length === 1 ? 'that arm' : 'those arms';
          notes.push(`No configured provider matches ${result.missingProviders.join(', ')}: choose one for ${which}.`);
        }
        for (const { label, reason } of result.modelProblems) notes.push(`${label}: ${reason}`);
        if (result.modelsNotListed.length > 0) {
          notes.push(`The model of ${result.modelsNotListed.join(', ')} is not in the list of models you can use. It may be off, or no longer registered.`);
        }
        if (result.questionIdsDropped) notes.push('It ran a hand-picked set of questions; this form selects whole categories.');
        prefillCategories.current = result.categories && suite === source.suiteKey ? { suite, categories: result.categories } : null;
        setPrefill({ sourceName: source.name, notes });
        initial = result.state;
      }
      setForm((current) => current ?? initial);
    } catch (err) {
      setLoadError(message(err, 'Could not load the suites and providers'));
    }
  }, [params, canManageModels]);

  useEffect(() => {
    void load();
  }, [load]);

  // ─── The chosen suite: categories and whether it can run ──────────────────
  const suiteKey = form?.suite ?? '';
  const loadDetail = useCallback(async (key: string, keepCategories: boolean) => {
    if (!key) {
      setDetail(null);
      return;
    }
    if (isOntologySuiteKey(key)) {
      // An ontology suite has one category (`verified`) and no detail route.
      setDetail(null);
      setDetailError(null);
      if (!keepCategories) {
        const pending = prefillCategories.current?.suite === key ? prefillCategories.current.categories : null;
        prefillCategories.current = null;
        const all = ['verified'];
        const picked = pending ? all.filter((c) => pending.includes(c)) : all;
        setForm((f) => (f && f.suite === key ? { ...f, categories: picked.length > 0 ? picked : all } : f));
      }
      return;
    }
    setDetailError(null);
    try {
      const d = await getBenchmarkSuite(key);
      setDetail(d);
      if (!keepCategories) {
        const all = Object.keys(d.categories ?? {});
        const pending = prefillCategories.current?.suite === key ? prefillCategories.current.categories : null;
        prefillCategories.current = null;
        const picked = pending ? all.filter((c) => pending.includes(c)) : all;
        setForm((f) => (f && f.suite === key ? { ...f, categories: picked.length > 0 ? picked : all } : f));
      }
    } catch (err) {
      setDetail(null);
      setDetailError(message(err, 'Could not load the suite'));
    }
  }, []);

  useEffect(() => {
    setDetail(null);
    void loadDetail(suiteKey, false);
  }, [suiteKey, loadDetail]);

  // ─── The chosen built-in suite's generated semantics (BM.19) ──────────────
  // The suite chosen now: a late answer for another suite is dropped.
  const suiteKeyRef = useRef(suiteKey);
  suiteKeyRef.current = suiteKey;
  const loadGenerated = useCallback(async (key: string) => {
    if (!key || isOntologySuiteKey(key)) {
      setGenerated(undefined);
      return;
    }
    try {
      const g = await getGeneratedSemantics(key);
      setGenerated((current) => (key === suiteKeyRef.current ? g : current));
    } catch {
      if (key === suiteKeyRef.current) setGenerated(null);
    }
  }, []);

  useEffect(() => {
    setGenerated(undefined);
    void loadGenerated(suiteKey);
  }, [suiteKey, loadGenerated]);

  // ─── Validation and estimate ──────────────────────────────────────────────
  const maxArms = defaults?.maxArms ?? FALLBACK_DEFAULTS.maxArms;
  const generatedReason = generatedUnavailableReason(suiteKey, generated);
  const errors = useMemo(
    () => (form ? validateForm(form, providers ?? [], maxArms, generatedReason, catalogue) : null),
    [form, providers, maxArms, generatedReason, catalogue],
  );
  const ontologySuite = isOntologySuiteKey(suiteKey) ? ontologySuites.find((s) => s.key === suiteKey) ?? null : null;
  const categoryCounts = useMemo<Record<string, number>>(
    () => (ontologySuite ? { [ontologySuite.category]: ontologySuite.verifiedQueries } : detail?.categories ?? {}),
    [ontologySuite, detail],
  );
  const allCategories = useMemo(() => Object.keys(categoryCounts), [categoryCounts]);
  const detailReady = ontologySuite ? true : !!detail && detail.key === suiteKey;
  const suiteTitle = ontologySuite?.title ?? detail?.title ?? '';
  const questionTotal = ontologySuite ? ontologySuite.verifiedQueries : detail?.layers?.questions?.count ?? detail?.counts.questions ?? 0;
  // A public pack with per-question hints offers the hints switch (BM.29, #300).
  const hintsAvailable = !ontologySuite && detailReady && suiteHasHints(detail);
  const estimateBody = useMemo(
    () => (form && errors && detailReady && isValid(errors, true) ? toEstimateBody(form, allCategories, hintsAvailable) : null),
    [form, errors, detailReady, allCategories, hintsAvailable],
  );
  const { estimate, loading: estimating, error: estimateError, cause: estimateCause } = useBenchmarkEstimate(estimateBody);
  // A model deleted while the form is open: read the models again, so its arm says so.
  const modelGone = estimateCause instanceof ApiError && estimateCause.code === 'MODEL_NOT_FOUND';
  const reloadModels = useCallback(async () => {
    const next = await loadModels(canManageModels);
    if (!next.failed) setCatalogue(next);
  }, [canManageModels]);
  useEffect(() => {
    if (modelGone) void reloadModels();
  }, [modelGone, reloadModels]);

  const show = (field: Field) => attempted || touched.has(field);
  const touch = (field: Field) => setTouched((t) => (t.has(field) ? t : new Set(t).add(field)));
  const update = (patch: Partial<BenchmarkFormState>) => setForm((f) => (f ? { ...f, ...patch } : f));

  // The gold ontology must be current only when an arm answers on it (BM.19).
  const usesGold = form?.arms.some((a) => a.mode === 'ontology' && a.semantics === 'gold') ?? true;
  const outOfDate = detailReady && detail && usesGold ? detail.ontology?.outOfDate ?? null : null;
  const versionMismatch = detailReady && detail ? detail.versionMismatch : false;
  const blocked = outOfDate !== null || versionMismatch;

  // ─── Start ────────────────────────────────────────────────────────────────
  const explainStartError = async (err: unknown): Promise<StartError> => {
    const text = message(err, 'Could not start the benchmark');
    if (!(err instanceof ApiError)) return { message: text };
    const aboutModel = modelRefusalText(err, form?.arms ?? [], catalogue.models);
    if (aboutModel) return { message: aboutModel, link: { to: '/admin/settings/llm-providers', label: 'Open LLM providers' } };
    switch (err.code) {
      case 'BENCHMARK_RUNNING': {
        try {
          const list = await getBenchmarks({ page: 1, pageSize: 20 });
          const live = list.items.find((b) => isBenchmarkLive(b.status));
          if (live) return { message: text, link: { to: benchmarkPath(live.id), label: `Open ${live.name}` } };
        } catch {
          // The list is a convenience: fall through to the Benchmarks page.
        }
        return { message: text, link: { to: BENCHMARKS_PATH, label: 'Open Benchmarks' } };
      }
      case 'ONTOLOGY_OUT_OF_DATE':
        return { message: text, link: { to: suitePath(suiteKey), label: 'Rebuild the ontology' } };
      case 'SUITE_NOT_READY':
        return { message: text, link: { to: suitePath(suiteKey), label: 'Open the suite' } };
      case 'SUITE_VERSION_MISMATCH':
        return { message: text, link: { to: suitePath(suiteKey), label: 'Restore the suite' } };
      case 'GENERATED_SEMANTICS_NOT_READY':
        return { message: GENERATED_START_MESSAGES[err.code], link: { to: suitePath(suiteKey), label: 'Generate on the suite page' } };
      case 'GENERATED_SEMANTICS_STALE':
        return { message: GENERATED_START_MESSAGES[err.code], link: { to: suitePath(suiteKey), label: 'Regenerate on the suite page' } };
      case 'PROVIDER_NOT_CONFIGURED':
        return { message: text, link: { to: '/admin/settings/llm-providers', label: 'Open LLM providers' } };
      default:
        return { message: text };
    }
  };

  const start = async () => {
    if (!form || !errors) return;
    setAttempted(true);
    setStartError(null);
    if (!isValid(errors) || !detailReady || blocked) return;
    const budget = Number(form.budget);
    const unpriced = estimate ? unpricedText(estimate) : null;
    const ok = await confirm({
      title: 'Start this benchmark?',
      body: estimate ? (
        <>
          Runs {trialsText(estimate.trials)} on {suiteTitle} with {form.arms.length} {form.arms.length === 1 ? 'arm' : 'arms'}.{' '}
          {estimate.spendUsd && (
            <>
              Estimated spend {estimate.costKnown ? '' : 'at least '}
              {formatSpendRange(estimate.spendUsd.low, estimate.spendUsd.high)}; the run stops before it would pass the ${budget} budget.{' '}
            </>
          )}
          {unpriced && `${unpriced} `}
          It runs in the background and can be cancelled from its page.
        </>
      ) : (
        <>
          Runs on {suiteTitle} with {form.arms.length} {form.arms.length === 1 ? 'arm' : 'arms'} and a ${budget} budget. It runs in the background
          and can be cancelled from its page.
        </>
      ),
      confirmLabel: estimate ? `Start ${trialsText(estimate.trials)}` : 'Start benchmark',
    });
    if (!ok) return;
    setStarting(true);
    try {
      const created = await createBenchmark(toCreateBody(form, allCategories, hintsAvailable));
      navigate(benchmarkPath(created.id));
    } catch (err) {
      setStartError(await explainStartError(err));
      if (err instanceof ApiError && err.code === 'MODEL_NOT_FOUND') void reloadModels();
      if (err instanceof ApiError && ['ONTOLOGY_OUT_OF_DATE', 'SUITE_NOT_READY', 'SUITE_VERSION_MISMATCH'].includes(err.code ?? '')) {
        void loadDetail(suiteKey, true);
      }
      if (err instanceof ApiError && (err.code ?? '').startsWith('GENERATED_SEMANTICS_')) void loadGenerated(suiteKey);
    } finally {
      setStarting(false);
    }
  };

  // ─── Render ───────────────────────────────────────────────────────────────
  const header = (
    <PageHeader
      title="New benchmark"
      subtitle="Each arm answers every selected question; answers are graded by running the SQL and comparing rows."
      back={isPhone ? undefined : BACK}
    />
  );

  if (!canRun) {
    return (
      <PageContainer width="wide">
        {header}
        <EmptyState
          Icon={LockOutlinedIcon}
          title="You cannot start benchmarks"
          body="Starting a benchmark spends LLM budget and needs the benchmarks:run permission."
          action={{ key: 'back', label: 'Back to Benchmarks', to: BENCHMARKS_PATH }}
        />
      </PageContainer>
    );
  }

  if (!form || !suites || !providers || !errors) {
    return (
      <PageContainer width="wide">
        {header}
        {loadError ? (
          <ErrorBanner error={loadError} onRetry={() => void load()} />
        ) : (
          <Stack spacing={2}>
            <CardSkeleton />
            <CardSkeleton />
          </Stack>
        )}
      </PageContainer>
    );
  }

  const noSuite = !suites.some(isSuiteInstalled) && !ontologySuites.some((s) => s.available);
  const selectedCount = allCategories.filter((c) => form.categories.includes(c)).reduce((n, c) => n + (categoryCounts[c] ?? 0), 0);
  const incomplete = !detailReady
    ? noSuite
      ? 'Install a suite to estimate a benchmark.'
      : 'Loading the suite…'
    : isValid(errors, true)
      ? null
      : 'Complete the form to see the estimate.';

  // A provider or a registered model to answer with.
  const canAnswer = providers.length > 0 || catalogue.models.length > 0;

  const setArm = (i: number, patch: Partial<ArmDraft>) => {
    touch('arms');
    update({ arms: form.arms.map((a, j) => (j === i ? { ...a, ...patch } : a)) });
  };
  const addArm = () => {
    if (form.arms.length >= maxArms) return;
    update({ arms: [...form.arms, nextArm(form.arms[form.arms.length - 1], providers, catalogue.models)] });
  };
  const removeArm = (i: number) => update({ arms: form.arms.filter((_, j) => j !== i) });
  const toggleCategory = (c: string, on: boolean) => {
    touch('categories');
    update({ categories: on ? [...form.categories.filter((x) => x !== c), c] : form.categories.filter((x) => x !== c) });
  };

  return (
    <PageContainer width="wide">
      {header}

      {startError && (
        <Alert
          severity="error"
          role="alert"
          sx={{ mb: 2, overflowWrap: 'anywhere' }}
          onClose={() => setStartError(null)}
          action={
            startError.link ? (
              <Button color="inherit" size="small" component={RouterLink} to={startError.link.to}>
                {startError.link.label}
              </Button>
            ) : undefined
          }
        >
          {startError.message}
        </Alert>
      )}

      {prefillError && (
        <Alert severity="warning" sx={{ mb: 2, overflowWrap: 'anywhere' }} onClose={() => setPrefillError(null)}>
          {prefillError}
        </Alert>
      )}
      {prefill && (
        <Alert severity={prefill.notes.length > 0 ? 'warning' : 'info'} sx={{ mb: 2, overflowWrap: 'anywhere' }} onClose={() => setPrefill(null)}>
          Prefilled from {prefill.sourceName}: its suite, categories, arms with their semantics, trials, budget, timeout and hints. Check them, then
          start.
          {prefill.notes.map((note) => (
            <Box component="span" key={note} sx={{ display: 'block', mt: 0.5 }}>
              {note}
            </Box>
          ))}
        </Alert>
      )}

      <Box
        component="form"
        noValidate
        aria-label="New benchmark"
        onSubmit={(e) => {
          e.preventDefault();
          void start();
        }}
        sx={{ display: 'grid', gap: { xs: 2, sm: 3 }, gridTemplateColumns: { xs: '1fr', md: 'minmax(0, 1fr) 320px', lg: 'minmax(0, 1fr) 360px' }, alignItems: 'start' }}
      >
        <Stack spacing={{ xs: 2, sm: 3 }} sx={{ minWidth: 0 }}>
          <Section>
            <TextField
              label="Name"
              value={form.name}
              onChange={(e) => update({ name: e.target.value })}
              onBlur={() => touch('name')}
              error={show('name') && !!errors.name}
              helperText={show('name') ? errors.name : undefined}
              required
              fullWidth
              inputProps={{ maxLength: LIMITS.name }}
              placeholder="Release check, full suite"
            />
          </Section>

          <Section title="Suite">
            {noSuite ? (
              <Alert
                severity="info"
                action={
                  <Button color="inherit" size="small" component={RouterLink} to={BENCHMARKS_PATH}>
                    Open Benchmarks
                  </Button>
                }
              >
                No suite is installed. Install one on the Benchmarks page first, or add verified queries to one of your ontologies.
              </Alert>
            ) : (
              <FormControl component="fieldset" fullWidth error={show('suite') && !!errors.suite}>
                <FormLabel component="legend" sx={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)' }}>
                  Suite
                </FormLabel>
                <RadioGroup
                  value={form.suite}
                  onChange={(e) => {
                    touch('suite');
                    setStartError(null);
                    // Hints are a choice per suite: off again on another suite.
                    update({ suite: e.target.value, categories: [], hints: false });
                  }}
                  sx={{ display: 'grid', gap: 1.5, gridTemplateColumns: { xs: '1fr', sm: 'repeat(2, minmax(0, 1fr))', lg: 'repeat(3, minmax(0, 1fr))' } }}
                >
                  {suites.map((s) => {
                    const reason = suiteUnavailable(s);
                    const selected = form.suite === s.key;
                    return (
                      <Paper
                        key={s.key}
                        variant="outlined"
                        sx={{ px: 1.5, py: 1, borderColor: selected ? 'primary.main' : undefined, opacity: reason ? 0.7 : 1 }}
                      >
                        <FormControlLabel
                          value={s.key}
                          disabled={!!reason}
                          control={<Radio />}
                          sx={{ m: 0, width: '100%', alignItems: 'flex-start', '& .MuiRadio-root': { mt: -0.5 } }}
                          label={
                            <Box sx={{ minWidth: 0 }}>
                              <Typography sx={{ fontWeight: 600 }}>
                                {s.title} v{s.version}
                              </Typography>
                              <Typography variant="body2" color="text.secondary">
                                {reason ? `${reason}: install it on the Benchmarks page` : `${s.counts.questions} questions · built in`}
                              </Typography>
                            </Box>
                          }
                        />
                      </Paper>
                    );
                  })}
                  {ontologySuites.length > 0 && (
                    <Typography variant="subtitle2" component="h3" sx={{ gridColumn: '1 / -1', mt: 1 }}>
                      Your ontologies
                    </Typography>
                  )}
                  {ontologySuites.map((s) => {
                    const reason = ontologySuiteUnavailable(s);
                    const selected = form.suite === s.key;
                    return (
                      <Paper
                        key={s.key}
                        variant="outlined"
                        sx={{ px: 1.5, py: 1, borderColor: selected ? 'primary.main' : undefined, opacity: reason ? 0.7 : 1, minWidth: 0 }}
                      >
                        <FormControlLabel
                          value={s.key}
                          disabled={!!reason}
                          control={<Radio />}
                          sx={{ m: 0, width: '100%', alignItems: 'flex-start', '& .MuiRadio-root': { mt: -0.5 } }}
                          label={
                            <Box sx={{ minWidth: 0 }}>
                              <Typography sx={{ fontWeight: 600, overflowWrap: 'anywhere' }}>{s.title}</Typography>
                              <Typography variant="body2" color="text.secondary">
                                {verifiedQueriesText(s.verifiedQueries)} · your ontology
                                {reason ? ` · ${reason}` : ''}
                              </Typography>
                            </Box>
                          }
                        />
                      </Paper>
                    );
                  })}
                </RadioGroup>
                {show('suite') && errors.suite && <FormHelperText>{errors.suite}</FormHelperText>}
              </FormControl>
            )}

            {detailError && (
              <Box sx={{ mt: 2 }}>
                <ErrorBanner error={detailError} onRetry={() => void loadDetail(suiteKey, false)} />
              </Box>
            )}
            {outOfDate && (
              <Alert
                severity="warning"
                sx={{ mt: 2 }}
                action={
                  <Button color="inherit" size="small" component={RouterLink} to={suitePath(suiteKey)}>
                    Rebuild the ontology
                  </Button>
                }
              >
                {outOfDate === 'model_changed'
                  ? 'The semantic model changed after the ontology was last built. Rebuild the ontology before you start, so the benchmark measures what you see.'
                  : 'The ontology build did not record its semantic model. Rebuild the ontology before you start.'}
              </Alert>
            )}
            {versionMismatch && (
              <Alert
                severity="warning"
                sx={{ mt: 2 }}
                action={
                  <Button color="inherit" size="small" component={RouterLink} to={suitePath(suiteKey)}>
                    Restore the suite
                  </Button>
                }
              >
                The installed suite is version {detail?.install?.suiteVersion}, the pack is version {detail?.version}. Restore factory settings before you
                start.
              </Alert>
            )}

            {ontologySuite && (
              <Typography variant="body2" color="text.secondary" sx={{ mt: 2 }}>
                Each verified query is asked as a question and left out of the examples of its own trial; its SQL is the reference answer. An
                ontology suite is measured with its own semantics, with ontology arms only.
              </Typography>
            )}

            {detailReady && allCategories.length > 0 && (
              <FormControl component="fieldset" fullWidth error={show('categories') && !!errors.categories} sx={{ mt: 3 }}>
                <Stack direction="row" spacing={1} sx={{ alignItems: 'baseline', flexWrap: 'wrap' }} useFlexGap>
                  <FormLabel component="legend" sx={{ float: 'left', fontWeight: 600, color: 'text.primary', mr: 1 }}>
                    Categories
                  </FormLabel>
                  <Typography variant="body2" color="text.secondary">
                    {selectedCount} of {questionTotal} questions
                  </Typography>
                  <Button size="small" onClick={() => update({ categories: [...allCategories] })} disabled={form.categories.length === allCategories.length}>
                    Select all
                  </Button>
                  <Button
                    size="small"
                    onClick={() => {
                      touch('categories');
                      update({ categories: [] });
                    }}
                    disabled={form.categories.length === 0}
                  >
                    Clear
                  </Button>
                </Stack>
                <FormGroup sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: 'repeat(2, minmax(0, 1fr))', lg: 'repeat(4, minmax(0, 1fr))' }, mt: 1 }}>
                  {allCategories.map((c) => (
                    <FormControlLabel
                      key={c}
                      control={<Checkbox checked={form.categories.includes(c)} onChange={(e) => toggleCategory(c, e.target.checked)} />}
                      label={
                        <>
                          {c}{' '}
                          <Typography component="span" variant="body2" color="text.secondary">
                            {categoryCounts[c]}
                          </Typography>
                        </>
                      }
                      sx={{ minHeight: 44, mr: 0, minWidth: 0, '& .MuiFormControlLabel-label': { overflowWrap: 'anywhere' } }}
                    />
                  ))}
                </FormGroup>
                {show('categories') && errors.categories && <FormHelperText>{errors.categories}</FormHelperText>}
              </FormControl>
            )}

            {hintsAvailable && (
              <Box sx={{ mt: 3 }}>
                <FormControlLabel
                  control={<Switch
                      checked={form.hints}
                      onChange={(e) => update({ hints: e.target.checked })}
                      inputProps={{ role: 'switch', 'aria-describedby': 'benchmark-hints-help' }}
                    />}
                  label="Give every arm the pack's hints"
                  sx={{ minHeight: 44, mr: 0 }}
                />
                <FormHelperText id="benchmark-hints-help" sx={{ mt: 0 }}>
                  {form.hints
                    ? 'Every arm, the control included, gets each question followed by its hint.'
                    : 'No arm gets the hints: each question is asked as written.'}{' '}
                  The scorecard records the choice.
                </FormHelperText>
              </Box>
            )}
          </Section>

          <Section title="Arms" aside={`Each arm answers every question. Up to ${maxArms}.`}>
            {!canAnswer ? (
              <Alert
                severity="info"
                action={
                  <Button color="inherit" size="small" component={RouterLink} to="/admin/settings/llm-providers">
                    Open LLM providers
                  </Button>
                }
              >
                No LLM provider is configured. Add one before you start a benchmark.
              </Alert>
            ) : (
              <ArmsEditor
                arms={form.arms}
                providers={providers}
                catalogue={catalogue}
                maxArms={maxArms}
                errors={errors.armErrors}
                showErrors={show('arms')}
                listError={errors.arms}
                disabled={starting}
                generatedReason={generatedReason}
                ontologySuite={!!ontologySuite || isOntologySuiteKey(suiteKey)}
                onChange={setArm}
                onAdd={addArm}
                onRemove={removeArm}
              />
            )}
          </Section>

          <Section>
            <Box sx={{ display: 'grid', gap: 2, gridTemplateColumns: { xs: '1fr', sm: 'repeat(3, minmax(0, 1fr))' } }}>
              <TextField
                label="Trials per question"
                type="number"
                value={form.trials}
                onChange={(e) => update({ trials: e.target.value })}
                onBlur={() => touch('trials')}
                error={show('trials') && !!errors.trials}
                helperText={(show('trials') && errors.trials) || '3 or more gives a consistency score and tighter intervals.'}
                inputProps={{ min: LIMITS.trials.min, max: LIMITS.trials.max, step: 1, inputMode: 'numeric' }}
                fullWidth
              />
              <TextField
                label="Budget (USD)"
                type="number"
                value={form.budget}
                onChange={(e) => update({ budget: e.target.value })}
                onBlur={() => touch('budget')}
                error={show('budget') && !!errors.budget}
                helperText={(show('budget') && errors.budget) || 'The run stops before the trial that would pass it.'}
                inputProps={{ min: LIMITS.budget.min, max: LIMITS.budget.max, step: 0.01, inputMode: 'decimal' }}
                fullWidth
              />
              <TextField
                label="Trial timeout (seconds)"
                type="number"
                value={form.timeout}
                onChange={(e) => update({ timeout: e.target.value })}
                onBlur={() => touch('timeout')}
                error={show('timeout') && !!errors.timeout}
                helperText={(show('timeout') && errors.timeout) || 'A stalled trial counts as an error, not a failure.'}
                inputProps={{ min: LIMITS.timeout.min, max: LIMITS.timeout.max, step: 1, inputMode: 'numeric' }}
                fullWidth
              />
            </Box>
          </Section>
        </Stack>

        <EstimatePanel
          estimate={estimate}
          loading={estimating}
          error={estimateError && (modelRefusalText(estimateCause, form.arms, catalogue.models) ?? estimateError)}
          arms={form.arms.length}
          incomplete={incomplete}
          budgetUsd={Number.isFinite(Number(form.budget)) ? Number(form.budget) : null}
          canStart={!noSuite && detailReady && !blocked && canAnswer}
          starting={starting}
          onStart={() => void start()}
          cancelTo={BENCHMARKS_PATH}
        />
      </Box>
    </PageContainer>
  );
}
