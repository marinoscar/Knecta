import { capSql, type TurnSummary } from '../conversation/turn-summary';
import type { Finding, ResearchReport } from './types';

/**
 * The `turnSummary` of a Deep research message (DA4.15, #348;
 * DATA_AGENT_RESEARCH.md section 1, "Where the mode lives"), built from the
 * report so a Standard follow-up after a research answer keeps its context:
 * the datasets, joins, metrics and filters of the findings' evidence, the SQL
 * of each finding (the primary finding's first), the primary finding's grain,
 * time window and result shape, and the report's assumptions. Names and SQL
 * only, never result rows. Null when no finding ran a statement.
 */
export function buildResearchTurnSummary(question: string, report: Pick<ResearchReport, 'findings' | 'assumptions'>): TurnSummary | null {
  const withData = report.findings.filter((f) => f.status !== 'not_answerable' && (f.evidence?.queries?.length ?? 0) > 0);
  if (withData.length === 0) return null;
  const primary = withData.find((f) => f.primary) ?? withData[withData.length - 1];
  const ordered: Finding[] = [primary, ...withData.filter((f) => f !== primary)];

  const unique = (values: Array<string | null | undefined>): string[] => {
    const out: string[] = [];
    for (const v of values) {
      const t = typeof v === 'string' ? v.trim() : '';
      if (t && !out.includes(t)) out.push(t);
    }
    return out;
  };

  const metricDefinitions: TurnSummary['metricDefinitions'] = [];
  for (const f of ordered) {
    for (const m of f.evidence.metrics ?? []) {
      if (!metricDefinitions.some((d) => d.name === m.name)) metricDefinitions.push({ name: m.name, expression: m.expression });
    }
  }

  return {
    version: 1,
    question,
    route: 'analytical',
    followUpOf: null,
    datasets: unique(ordered.flatMap((f) => f.evidence.datasets ?? [])),
    relationshipsUsed: unique(ordered.flatMap((f) => (f.evidence.joins ?? []).map((j) => j.relationship))),
    metrics: metricDefinitions.map((m) => m.name),
    metricDefinitions,
    filters: unique(
      ordered.flatMap((f) =>
        (f.evidence.filters ?? []).map((x) => (x.column ? `${x.column} ${x.operator} ${x.value}` : x.value)),
      ),
    ),
    timeWindow: primary.evidence.timeWindow ?? null,
    grain: primary.evidence.grain ?? null,
    sql: unique(ordered.flatMap((f) => (f.evidence.queries ?? []).map((q) => q.sql))).map(capSql),
    resultShape: { columns: primary.columns ?? [], rowCount: primary.rowCount ?? null },
    assumptions: unique(report.assumptions ?? []),
  };
}
