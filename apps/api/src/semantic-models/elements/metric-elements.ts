/**
 * SMQ.8 (#316): the element rows of the metrics a generation run checked.
 * A kept metric's row (already built from the document) takes its check
 * status (`passed`, or `inconclusive` with the reason) and evidence; a
 * rejected metric gets a row of its own: `in_model: false`, review status
 * `rejected`, check `failed`, the reason code, evidence and its Ossie
 * fragment as `proposal` so that accepting restores it. Evidence holds check
 * outcomes, names, counts and timings only.
 */
import type { MetricOutcome } from '../agent/metrics/metric-checks';
import type { GenerationElementRow } from './generation-elements';
import { metricKey } from './element-document';

export function withMetricOutcomes(rows: GenerationElementRow[], outcomes: MetricOutcome[] = []): GenerationElementRow[] {
  if (outcomes.length === 0) return rows;
  const out = [...rows];
  let keptBefore = 0;
  for (const o of outcomes) {
    const key = metricKey(o.name);
    const evidence = JSON.parse(JSON.stringify(o.evidence)) as Record<string, unknown>;
    if (o.kept) {
      keptBefore += 1;
      const i = out.findIndex((r) => r.kind === 'metric' && r.key === key);
      if (i < 0) continue;
      out[i] = {
        ...out[i],
        checkStatus: o.checkStatus,
        reasonCode: o.reasonCode ?? null,
        evidence: { ...out[i].evidence, ...evidence },
      };
      continue;
    }
    if (out.some((r) => r.kind === 'metric' && r.key === key)) continue;
    out.push({
      kind: 'metric',
      key,
      origin: 'generated',
      evidence,
      checkStatus: 'failed',
      reasonCode: o.reasonCode ?? null,
      inModel: false,
      reviewStatus: 'rejected',
      proposal: { kind: 'metric', key, index: keptBefore, fragment: o.metric as unknown as Record<string, unknown> },
    });
  }
  return out;
}
