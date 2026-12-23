/**
 * SMQ.9 (#317): the findings of `verify_model` and the single repair pass on
 * the element rows a generation run writes. Each element with a finding gets
 * `evidence.review` (source, kind, short message, status, pass); an element
 * with an open finding (not an informational one) is `needs_review`, and
 * takes a `review_<kind>` reason code when it has none. A repair is recorded
 * as `evidence.repair` (applied or not, the property names and the reason),
 * never with a value. Pure.
 */
import type { VerifyFinding } from '../agent/verify/verify-findings';
import type { RunRepairsReport } from '../agent/report/run-report';
import type { GenerationElementRow } from './generation-elements';

export function withReviewFindings(
  rows: GenerationElementRow[],
  findings: VerifyFinding[] = [],
  repairs: RunRepairsReport | null = null,
): GenerationElementRow[] {
  if (findings.length === 0 && !repairs?.items.length) return rows;
  const id = (kind: string, key: string) => `${kind}:${key}`;
  const byElement = new Map<string, VerifyFinding[]>();
  for (const f of findings) {
    const k = id(f.elementKind, f.elementKey);
    byElement.set(k, [...(byElement.get(k) ?? []), f]);
  }
  const repairOf = new Map((repairs?.items ?? []).map((r) => [id(r.elementKind, r.elementKey), r]));
  return rows.map((row) => {
    if (row.inModel === false) return row;
    const k = id(row.kind, row.key);
    const list = byElement.get(k) ?? [];
    const repair = repairOf.get(k);
    if (list.length === 0 && !repair) return row;
    const evidence: Record<string, unknown> = { ...row.evidence };
    if (list.length > 0) {
      evidence.review = {
        findings: list.map((f) => ({
          source: f.source,
          kind: f.kind,
          message: f.message,
          status: f.status,
          pass: f.pass,
          ...(f.informational ? { informational: true } : {}),
        })),
      };
    }
    if (repair) {
      evidence.repair = {
        applied: repair.status === 'applied',
        fields: repair.fields,
        ...(repair.reason ? { reason: repair.reason } : {}),
        ...(repair.notAppliedFields?.length ? { notAppliedFields: repair.notAppliedFields } : {}),
      };
    }
    const open = list.find((f) => f.status === 'open' && !f.informational);
    return {
      ...row,
      evidence,
      ...(open ? { reviewStatus: 'needs_review' as const, reasonCode: row.reasonCode ?? `review_${open.kind}` } : {}),
    };
  });
}
