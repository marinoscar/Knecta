import type { GroundedStep, JoinPath, JoinPlanArtifact, QuerySpec } from '../types';
import type { JoinTreeEdge } from '../../../ontologies/join-paths/join-path-resolver';
import { stepDatasetScope } from '../nodes/grounding.node';

/**
 * Join check after SQL generation (DA2.7). A query must declare the
 * relationships it joins through and the datasets it reads; the
 * relationships must come from its step's join tree (or one of the
 * alternatives) and must connect the datasets. No free-form joins.
 */

const lower = (s: string) => s.toLowerCase();

/** Every relationship the step allows: its tree, or all its alternatives. */
function allowedEdges(step: GroundedStep): JoinTreeEdge[] {
  return [...(step.tree?.edges ?? []), ...step.alternatives.flatMap((a) => a.edges)];
}

/** The violations of one query against its step's grounding; empty when the query is valid. */
export function checkQueryJoins(spec: QuerySpec, step: GroundedStep | undefined): string[] {
  if (!step) {
    return [`Step ${spec.stepId}: no SQL step with this id exists in the plan.`];
  }
  const violations: string[] = [];
  const prefix = `Step ${spec.stepId}`;
  const relationshipsUsed = [...new Set(spec.relationshipsUsed ?? [])];
  const datasetsUsed = [...new Set((spec.datasetsUsed ?? []).map((d) => d.trim()).filter(Boolean))];

  const scope = stepDatasetScope(step);
  const scopeByLower = new Map(scope.map((d) => [lower(d), d]));
  const edges = allowedEdges(step);
  const allowedNames = [...new Set(edges.map((e) => e.relationshipName))];

  if (datasetsUsed.length === 0) {
    violations.push(`${prefix}: datasetsUsed is empty; list every dataset the query reads.`);
  }
  const unknownDatasets = datasetsUsed.filter((d) => !scopeByLower.has(lower(d)));
  if (unknownDatasets.length > 0) {
    violations.push(
      `${prefix}: datasets ${unknownDatasets.join(', ')} are not part of the step's datasets or bridge tables (allowed: ${scope.join(', ') || 'none'}).`,
    );
  }

  const unknownRelationships = relationshipsUsed.filter((r) => !allowedNames.includes(r));
  if (unknownRelationships.length > 0) {
    violations.push(
      allowedNames.length > 0
        ? `${prefix}: relationships ${unknownRelationships.map((r) => `"${r}"`).join(', ')} are not in the step's join tree or alternatives (allowed: ${allowedNames.map((r) => `"${r}"`).join(', ')}).`
        : `${prefix}: the step reads one dataset and allows no join, but the query uses relationships ${unknownRelationships.map((r) => `"${r}"`).join(', ')}.`,
    );
  }

  // With alternatives, every relationship used must belong to one alternative.
  const knownUsed = relationshipsUsed.filter((r) => allowedNames.includes(r));
  if (!step.tree && step.alternatives.length > 0 && knownUsed.length > 0) {
    const fits = step.alternatives.some((alt) => {
      const names = new Set(alt.edges.map((e) => e.relationshipName));
      return knownUsed.every((r) => names.has(r));
    });
    if (!fits) {
      violations.push(`${prefix}: relationshipsUsed mixes join alternatives; choose one alternative and use only its relationships.`);
    }
  }

  // The relationships used must join datasets the query reads, and connect all of them.
  const usedDatasets = datasetsUsed
    .map((d) => scopeByLower.get(lower(d)))
    .filter((d): d is string => d !== undefined);
  const usedSet = new Set(usedDatasets);
  const usedEdges = edges.filter((e) => knownUsed.includes(e.relationshipName));
  const parent = new Map<string, string>(usedDatasets.map((d) => [d, d]));
  const find = (x: string): string => {
    let r = x;
    while (parent.get(r) !== r) r = parent.get(r)!;
    return r;
  };
  const reported = new Set<string>();
  for (const e of usedEdges) {
    if (!usedSet.has(e.fromDataset) || !usedSet.has(e.toDataset)) {
      if (!reported.has(e.relationshipName)) {
        reported.add(e.relationshipName);
        violations.push(
          `${prefix}: relationship "${e.relationshipName}" joins ${e.fromDataset} and ${e.toDataset}, but datasetsUsed does not list both.`,
        );
      }
      continue;
    }
    parent.set(find(e.fromDataset), find(e.toDataset));
  }
  if (usedDatasets.length > 1) {
    const root = find(usedDatasets[0]);
    const unjoined = usedDatasets.filter((d) => find(d) !== root);
    if (unjoined.length > 0) {
      violations.push(
        `${prefix}: relationshipsUsed do not connect datasetsUsed: ${unjoined.join(', ')} ${unjoined.length === 1 ? 'is' : 'are'} not joined to ${usedDatasets[0]}.`,
      );
    }
  }

  return violations;
}

/** Violations of every SQL query of a version 2 join plan. Older join plans are not checked. */
export function checkAllQueryJoins(querySpecs: QuerySpec[], joinPlan: JoinPlanArtifact | null): string[] {
  if (!joinPlan?.steps || joinPlan.steps.length === 0) return [];
  const byId = new Map(joinPlan.steps.map((s) => [s.stepId, s]));
  return querySpecs.flatMap((spec) => checkQueryJoins(spec, byId.get(spec.stepId)));
}

/**
 * The join plan after a successful check: each step records the relationships
 * its query used, and the top-level join paths (web panel, lineage) become the
 * edges actually joined.
 */
export function applyUsedJoins(joinPlan: JoinPlanArtifact, querySpecs: QuerySpec[]): JoinPlanArtifact {
  if (!joinPlan.steps || joinPlan.steps.length === 0) return joinPlan;
  const specById = new Map(querySpecs.map((q) => [q.stepId, q]));
  const joinPaths: JoinPath[] = [];
  const steps = joinPlan.steps.map((step) => {
    const spec = specById.get(step.stepId);
    if (!spec) return step;
    const used = [...new Set(spec.relationshipsUsed ?? [])];
    const seen = new Set<string>();
    const edges = allowedEdges(step).filter((e) => {
      if (!used.includes(e.relationshipName) || seen.has(e.relationshipName)) return false;
      seen.add(e.relationshipName);
      return true;
    });
    if (edges.length > 0) {
      const datasets = [...new Set(edges.flatMap((e) => [e.fromDataset, e.toDataset]))];
      joinPaths.push({
        datasets,
        edges: edges.map((e) => ({
          fromDataset: e.fromDataset,
          toDataset: e.toDataset,
          fromColumns: [...e.fromColumns],
          toColumns: [...e.toColumns],
          relationshipName: e.relationshipName,
        })),
      });
    }
    return { ...step, relationshipsUsed: used };
  });
  return { ...joinPlan, steps, joinPaths };
}
