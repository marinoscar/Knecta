import {
  BenchmarkReport,
  CATEGORIES,
  Category,
  CategoryStats,
  Distribution,
  QuestionResult,
  ReportSettings,
  RunResult,
} from './types';

// ─── statistics ───

export function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/** Nearest-rank percentile, p in (0, 100]. */
export function percentile(values: number[], p: number): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const rank = Math.max(1, Math.ceil((p / 100) * s.length));
  return s[Math.min(rank, s.length) - 1];
}

function distribution(values: number[]): Distribution {
  return { median: median(values), p90: percentile(values, 90) };
}

function mean(values: number[]): number {
  return values.length === 0 ? 0 : values.reduce((a, b) => a + b, 0) / values.length;
}

export function aggregate(questions: QuestionResult[]): CategoryStats {
  const runs: RunResult[] = questions.flatMap((q) => q.runs);
  const correctRuns = runs.filter((r) => r.correct).length;
  const ttft = runs.map((r) => r.metrics.timeToFirstTextMs).filter((v): v is number => v !== null);

  const phaseValues: Record<string, number[]> = {};
  for (const r of runs) {
    for (const [phase, ms] of Object.entries(r.metrics.phaseDurationsMs)) {
      (phaseValues[phase] ??= []).push(ms);
    }
  }
  const phaseMedianMs: Record<string, number> = {};
  for (const [phase, values] of Object.entries(phaseValues)) phaseMedianMs[phase] = median(values) ?? 0;

  return {
    questions: questions.length,
    runs: runs.length,
    correctRuns,
    accuracy: runs.length === 0 ? 0 : correctRuns / runs.length,
    durationMs: distribution(runs.map((r) => r.metrics.durationMs)),
    timeToFirstTextMs: distribution(ttft),
    llmCalls: distribution(runs.map((r) => r.metrics.llmCalls)),
    totalTokens: distribution(runs.map((r) => r.metrics.totalTokens)),
    meanRevisions: mean(runs.map((r) => r.metrics.revisionsUsed)),
    fallbackRate: runs.length === 0 ? 0 : runs.filter((r) => r.metrics.fallbackOccurred).length / runs.length,
    verifierBypassRate: runs.length === 0 ? 0 : runs.filter((r) => r.metrics.verifierBypass).length / runs.length,
    phaseMedianMs,
    retrievalRecall: meanOrNull(
      runs.map((r) => r.metrics.retrievalRecall).filter((v): v is number => typeof v === 'number'),
    ),
  };
}

function meanOrNull(values: number[]): number | null {
  return values.length === 0 ? null : mean(values);
}

export function buildQuestionResult(
  base: Pick<QuestionResult, 'id' | 'category' | 'question' | 'expect'>,
  runs: RunResult[],
): QuestionResult {
  return {
    ...base,
    accuracy: runs.length === 0 ? 0 : runs.filter((r) => r.correct).length / runs.length,
    runs,
  };
}

export function buildReport(settings: ReportSettings, questions: QuestionResult[], now: Date = new Date()): BenchmarkReport {
  const categories: Partial<Record<Category, CategoryStats>> = {};
  for (const category of CATEGORIES) {
    const subset = questions.filter((q) => q.category === category);
    if (subset.length > 0) categories[category] = aggregate(subset);
  }
  return {
    schemaVersion: 1,
    generatedAt: now.toISOString(),
    settings,
    overall: aggregate(questions),
    categories,
    questions,
  };
}

// ─── Markdown ───

const pct = (v: number): string => `${(v * 100).toFixed(1)}%`;
const secs = (ms: number | null): string => (ms === null ? '-' : `${(ms / 1000).toFixed(1)}s`);
const num = (v: number | null, digits = 1): string => (v === null ? '-' : Number.isInteger(v) ? String(v) : v.toFixed(digits));

function statsRow(label: string, s: CategoryStats): string {
  return [
    label,
    String(s.questions),
    String(s.runs),
    pct(s.accuracy),
    secs(s.durationMs.median),
    secs(s.durationMs.p90),
    secs(s.timeToFirstTextMs.median),
    secs(s.timeToFirstTextMs.p90),
    num(s.llmCalls.median),
    num(s.llmCalls.p90),
  ].join(' | ');
}

export function renderMarkdown(report: BenchmarkReport): string {
  const s = report.settings;
  const lines: string[] = [];
  lines.push('# Data Agent benchmark');
  lines.push('');
  lines.push(`- Generated: ${report.generatedAt}`);
  lines.push(`- Provider / model: ${s.provider} / ${s.model || '(default)'}`);
  lines.push(`- Temperature: ${s.temperature ?? '(default)'}`);
  lines.push(`- Runs per question: ${s.runsPerQuestion}`);
  lines.push(`- Questions: ${s.questionCount}${s.filter ? ` (filter: ${s.filter})` : ''}`);
  lines.push(`- Fixture fingerprint: ${s.fixtureFingerprint}`);
  lines.push(`- Verified queries: ${s.verifiedQueries ? s.verifiedQueries : 'none'}`);
  if (s.gitSha) lines.push(`- Git commit: ${s.gitSha}`);
  lines.push('');
  lines.push('## Accuracy and latency per category');
  lines.push('');
  lines.push('| Category | Questions | Runs | Accuracy | Duration p50 | Duration p90 | First text p50 | First text p90 | LLM calls p50 | LLM calls p90 |');
  lines.push('|---|---|---|---|---|---|---|---|---|---|');
  for (const category of CATEGORIES) {
    const stats = report.categories[category];
    if (stats) lines.push(`| ${statsRow(category, stats)} |`);
  }
  lines.push(`| ${statsRow('**overall**', report.overall)} |`);
  lines.push('');
  lines.push('## Cost and reliability');
  lines.push('');
  lines.push('| Category | Tokens p50 | Tokens p90 | Mean revisions | Fallback rate | Verifier bypass rate | Retrieval recall |');
  lines.push('|---|---|---|---|---|---|---|');
  const rel = (label: string, st: CategoryStats): string =>
    `| ${label} | ${num(st.totalTokens.median, 0)} | ${num(st.totalTokens.p90, 0)} | ${st.meanRevisions.toFixed(2)} | ${pct(st.fallbackRate)} | ${pct(st.verifierBypassRate)} | ${st.retrievalRecall == null ? '-' : pct(st.retrievalRecall)} |`;
  for (const category of CATEGORIES) {
    const stats = report.categories[category];
    if (stats) lines.push(rel(category, stats));
  }
  lines.push(rel('**overall**', report.overall));
  lines.push('');
  const phases = Object.entries(report.overall.phaseMedianMs).sort((a, b) => b[1] - a[1]);
  if (phases.length > 0) {
    lines.push('## Median time per phase (all questions)');
    lines.push('');
    lines.push('| Phase | Median |');
    lines.push('|---|---|');
    for (const [phase, ms] of phases) lines.push(`| ${phase} | ${secs(ms)} |`);
    lines.push('');
  }
  const failing = report.questions.filter((q) => q.accuracy < 1);
  lines.push(`## Questions not always correct (${failing.length})`);
  lines.push('');
  if (failing.length === 0) {
    lines.push('None.');
  } else {
    lines.push('| Question | Category | Accuracy | Most common failure |');
    lines.push('|---|---|---|---|');
    for (const q of failing) {
      const reasons = q.runs.map((r) => r.failureReason).filter((r): r is string => !!r);
      const top = mostCommon(reasons) ?? '-';
      lines.push(`| ${q.id} | ${q.category} | ${pct(q.accuracy)} | ${top.replace(/\|/g, '/').slice(0, 120)} |`);
    }
  }
  lines.push('');
  return lines.join('\n');
}

function mostCommon(values: string[]): string | null {
  const counts = new Map<string, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  let best: string | null = null;
  let bestCount = 0;
  for (const [v, c] of counts) {
    if (c > bestCount) {
      best = v;
      bestCount = c;
    }
  }
  return best;
}

// ─── comparison ───

export interface MetricDelta {
  before: number | null;
  after: number | null;
  delta: number | null;
}

export interface CategoryDelta {
  category: Category | 'overall';
  accuracy: MetricDelta;
  durationMedianMs: MetricDelta;
  durationP90Ms: MetricDelta;
  firstTextMedianMs: MetricDelta;
  llmCallsMedian: MetricDelta;
  retrievalRecall: MetricDelta;
}

export interface ReportComparison {
  categories: CategoryDelta[];
  improved: string[];
  regressed: string[];
  onlyInBase: string[];
  onlyInCurrent: string[];
}

function delta(before: number | null | undefined, after: number | null | undefined): MetricDelta {
  const b = before ?? null;
  const a = after ?? null;
  return { before: b, after: a, delta: b !== null && a !== null ? a - b : null };
}

function categoryDelta(category: Category | 'overall', base?: CategoryStats, cur?: CategoryStats): CategoryDelta {
  return {
    category,
    accuracy: delta(base?.accuracy, cur?.accuracy),
    durationMedianMs: delta(base?.durationMs.median, cur?.durationMs.median),
    durationP90Ms: delta(base?.durationMs.p90, cur?.durationMs.p90),
    firstTextMedianMs: delta(base?.timeToFirstTextMs.median, cur?.timeToFirstTextMs.median),
    llmCallsMedian: delta(base?.llmCalls.median, cur?.llmCalls.median),
    retrievalRecall: delta(base?.retrievalRecall, cur?.retrievalRecall),
  };
}

export function compareReports(base: BenchmarkReport, current: BenchmarkReport): ReportComparison {
  const categories: CategoryDelta[] = [];
  for (const category of CATEGORIES) {
    const b = base.categories[category];
    const c = current.categories[category];
    if (b || c) categories.push(categoryDelta(category, b, c));
  }
  categories.push(categoryDelta('overall', base.overall, current.overall));

  const baseQ = new Map(base.questions.map((q) => [q.id, q]));
  const curQ = new Map(current.questions.map((q) => [q.id, q]));
  const improved: string[] = [];
  const regressed: string[] = [];
  for (const [id, q] of curQ) {
    const b = baseQ.get(id);
    if (!b) continue;
    if (q.accuracy > b.accuracy + 1e-9) improved.push(id);
    else if (q.accuracy < b.accuracy - 1e-9) regressed.push(id);
  }
  return {
    categories,
    improved,
    regressed,
    onlyInBase: [...baseQ.keys()].filter((id) => !curQ.has(id)),
    onlyInCurrent: [...curQ.keys()].filter((id) => !baseQ.has(id)),
  };
}

const signed = (v: number | null, fmt: (n: number) => string): string => {
  if (v === null) return '-';
  const text = fmt(Math.abs(v));
  return v === 0 ? fmt(0) : `${v > 0 ? '+' : '-'}${text}`;
};

function cell(d: MetricDelta, fmt: (n: number) => string): string {
  if (d.before === null || d.after === null) return d.after === null ? '-' : `${fmt(d.after)} (new)`;
  return `${fmt(d.before)} -> ${fmt(d.after)} (${signed(d.delta, fmt)})`;
}

export function renderComparison(base: BenchmarkReport, current: BenchmarkReport): string {
  const cmp = compareReports(base, current);
  const lines: string[] = [];
  lines.push('# Benchmark comparison');
  lines.push('');
  lines.push(`- Base: ${base.generatedAt} (${base.settings.provider} / ${base.settings.model || 'default'})`);
  lines.push(`- Current: ${current.generatedAt} (${current.settings.provider} / ${current.settings.model || 'default'})`);
  lines.push('');
  lines.push('| Category | Accuracy | Duration p50 | Duration p90 | First text p50 | LLM calls p50 | Retrieval recall |');
  lines.push('|---|---|---|---|---|---|---|');
  const pp = (n: number) => `${(n * 100).toFixed(1)}%`;
  const sec = (n: number) => `${(n / 1000).toFixed(1)}s`;
  const cnt = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));
  for (const d of cmp.categories) {
    lines.push(
      `| ${d.category} | ${cell(d.accuracy, pp)} | ${cell(d.durationMedianMs, sec)} | ${cell(d.durationP90Ms, sec)} | ${cell(d.firstTextMedianMs, sec)} | ${cell(d.llmCallsMedian, cnt)} | ${cell(d.retrievalRecall, pp)} |`,
    );
  }
  lines.push('');
  lines.push(`Improved questions (${cmp.improved.length}): ${cmp.improved.join(', ') || 'none'}`);
  lines.push(`Regressed questions (${cmp.regressed.length}): ${cmp.regressed.join(', ') || 'none'}`);
  if (cmp.onlyInBase.length) lines.push(`Only in base: ${cmp.onlyInBase.join(', ')}`);
  if (cmp.onlyInCurrent.length) lines.push(`Only in current: ${cmp.onlyInCurrent.join(', ')}`);
  lines.push('');
  return lines.join('\n');
}
