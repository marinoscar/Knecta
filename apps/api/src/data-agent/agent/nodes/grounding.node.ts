import { DataAgentStateType } from '../state';
import {
  CannotAnswerArtifact,
  GroundedJoinTree,
  GroundedStep,
  JoinPath,
  JoinPlanArtifact,
  PlanArtifact,
  PlanStep,
} from '../types';
import { EmitFn } from '../graph';
import type {
  JoinResolution,
  JoinTree,
  OntologyTopology,
  TopologyMarker,
} from '../../../ontologies/join-paths/join-path-resolver';
import { DEFAULT_MAX_DEPTH } from '../../../ontologies/join-paths/join-path-resolver';
import type { AnswerSources } from '../../../ontologies/sources/answer-sources';
import { isSourceRefusal, metricRefusal, routeSteps, stateSource, type AnswerRoute } from '../utils/source-routing';
import { needOf, planAcross } from '../combine/split-plan';
import { classifyFanOut, FanOutResolver, pureFanOutResolver, worseFanOut } from '../utils/fan-out';
import { queryDatasetFields } from '../utils/dataset-queries';
import { traceErrorText } from '../../../llm/credential-redaction';

/**
 * Grounding phase (DA2.7, epic #108 sections 6.3 and 6.4). Replaces the
 * Navigator's LLM tool loop. No LLM call:
 *
 *  1. The Planner's datasets per step are validated against the ontology
 *     (canonical names; a name that is not in the ontology is dropped and
 *     recorded).
 *  2. For each SQL step the join path resolver connects that step's datasets
 *     (not all context pack candidates): one tree, or the alternatives when
 *     the choice is ambiguous, with the bridge datasets the tree needs.
 *  3. A step whose datasets are not connected, or that has no valid dataset,
 *     makes the run "cannot answer" with the reason; nothing is queried.
 */

/** What the node needs from `JoinPathResolverService`. */
export interface GroundingJoinResolver {
  getTopology(ontologyId: string): Promise<OntologyTopology>;
  /** `sources`: the connections of the model, when it has several (#649). */
  resolve(ontologyId: string, requiredDatasets: string[], options?: { sources?: TopologyMarker }): Promise<JoinResolution>;
  /** Direction labels for the fan-out guard (DA2.8); the pure resolver is used when absent. */
  labelDirections?: FanOutResolver['labelDirections'];
}

/** What the node needs from `NeoOntologyService` (YAML of datasets outside the context pack). */
export interface GroundingDatasetSource {
  getDatasetsByNames(
    ontologyId: string,
    names: string[],
  ): Promise<Array<{ name: string; description: string; source: string; yaml: string; sourceKind?: 'query'; sourceTables?: string[] }>>;
}

type DatasetDetail = { name: string; description: string; source: string; yaml: string; sourceKind?: 'query'; sourceTables?: string[] };

const isSqlStep = (step: Pick<PlanStep, 'strategy'>): boolean =>
  step.strategy === 'sql' || step.strategy === 'sql_then_python';

/** Maximum dataset names listed in a "cannot answer" artifact. */
const MAX_AVAILABLE_LISTED = 200;

/**
 * Maps a name the Planner wrote to the ontology's dataset name: exact,
 * then case-insensitive, then by the dataset's source table.
 */
export function buildDatasetNameResolver(
  ontologyDatasets: string[],
  details: Array<{ name: string; source?: string }>,
): (name: string) => string | null {
  const known = new Set(ontologyDatasets);
  const byLower = new Map<string, string>();
  for (const name of ontologyDatasets) {
    if (!byLower.has(name.toLowerCase())) byLower.set(name.toLowerCase(), name);
  }
  const bySource = new Map<string, string>();
  for (const d of details) {
    if (d.source && known.has(d.name)) bySource.set(d.source.toLowerCase(), d.name);
  }
  return (raw: string) => {
    const name = (raw ?? '').trim().replace(/^["'`]+|["'`]+$/g, '');
    if (!name) return null;
    if (known.has(name)) return name;
    const lower = name.toLowerCase();
    return byLower.get(lower) ?? bySource.get(lower) ?? null;
  };
}

function toGroundedTree(tree: JoinTree): GroundedJoinTree {
  return {
    datasets: [...tree.datasets],
    bridgeDatasets: [...tree.bridgeDatasets],
    edges: tree.edges.map((e) => ({ ...e, fromColumns: [...e.fromColumns], toColumns: [...e.toColumns] })),
  };
}

function stepWarnings(step: GroundedStep): string[] {
  const warnings: string[] = [];
  for (const name of step.droppedDatasets) {
    warnings.push(`Dataset "${name}" named by the plan is not in the ontology and was dropped. Do not query it.`);
  }
  switch (step.status) {
    case 'single':
      warnings.push(
        `This step reads one dataset (${step.datasets[0]}). The query must not join any other table.`,
      );
      break;
    case 'ok':
      if (step.bridgeDatasets.length > 0) {
        warnings.push(
          `Join through the bridge table(s) ${step.bridgeDatasets.join(', ')}: they connect the step's datasets. ` +
            'Their schemas are listed above. Do not skip them or join the datasets directly.',
        );
      }
      break;
    case 'ambiguous':
      warnings.push(
        `The datasets can be joined in ${step.alternatives.length} equally short ways. Choose ONE alternative by its relationship names and context, ` +
          'use all of its joins, and state the choice and the reason in notes.',
      );
      if (step.alternativesTruncated) {
        warnings.push('More alternatives exist than are listed; choose among the listed ones only.');
      }
      break;
    default:
      break;
  }
  if (step.fanOut && step.fanOut.classification !== 'safe') {
    warnings.push(
      `Fan-out risk (${step.fanOut.classification}): ${step.fanOut.reasons.join(' ')} ` +
        'Use the required pre-aggregation pattern (one CTE per measure dataset at the join grain, then join the CTEs) and supply reconcileSql.',
    );
  }
  return warnings;
}

/**
 * Fan-out classification of a grounded step (DA2.8): its tree, or the most
 * dangerous of its alternatives. Measure dataset names are resolved like the
 * step's datasets.
 */
export function classifyStepFanOut(
  grounded: GroundedStep,
  measureDatasets: string[],
  resolver: FanOutResolver = pureFanOutResolver,
): NonNullable<GroundedStep['fanOut']> {
  const trees = grounded.tree ? [grounded.tree] : grounded.alternatives;
  if (trees.length === 0) {
    return { classification: 'safe', measureDatasets, reasons: ['No join tree: nothing is joined.'] };
  }
  let classification = classifyFanOut(trees[0], measureDatasets, resolver).classification;
  const reasons: string[] = [];
  trees.forEach((tree, i) => {
    const r = classifyFanOut(tree, measureDatasets, resolver);
    classification = worseFanOut(classification, r.classification);
    const prefix = trees.length > 1 ? `Alternative ${String.fromCharCode(65 + i)}: ` : '';
    for (const reason of r.reasons) {
      const line = prefix + reason;
      if (!reasons.includes(line)) reasons.push(line);
    }
  });
  return { classification, measureDatasets, reasons };
}

/** The joins of a step. Datasets of one connection are joined within it when they can be (#649). */
async function resolveDatasets(
  resolver: GroundingJoinResolver,
  ontologyId: string,
  datasets: string[],
  sources: AnswerSources | null | undefined,
): Promise<JoinResolution> {
  if (!sources) return resolver.resolve(ontologyId, datasets);
  if (sources.forDatasets(datasets).status === 'source') {
    const own = await resolver.resolve(ontologyId, datasets, { sources: sources.withinOne });
    if (own.status !== 'not_connected') return own;
  }
  return resolver.resolve(ontologyId, datasets, { sources });
}

/** Ground one plan step: validate its datasets and resolve its join tree. */
export async function groundStep(
  step: PlanStep,
  resolveName: (name: string) => string | null,
  resolver: GroundingJoinResolver,
  ontologyId: string,
  /** The connections of the model, when it has several (#649). */
  sources?: AnswerSources | null,
): Promise<GroundedStep> {
  const datasets: string[] = [];
  const droppedDatasets: string[] = [];
  for (const raw of step.datasets ?? []) {
    const name = resolveName(raw);
    if (name === null) {
      if (!droppedDatasets.includes(raw)) droppedDatasets.push(raw);
    } else if (!datasets.includes(name)) {
      datasets.push(name);
    }
  }

  const grounded: GroundedStep = {
    stepId: step.id,
    strategy: step.strategy,
    datasets,
    bridgeDatasets: [],
    status: 'not_resolved',
    tree: null,
    alternatives: [],
    droppedDatasets,
    warnings: [],
  };

  if (!isSqlStep(step)) {
    grounded.warnings = stepWarnings(grounded);
    return grounded;
  }

  if (datasets.length === 0) {
    grounded.status = 'no_datasets';
  } else if (datasets.length === 1) {
    grounded.status = 'single';
    grounded.tree = { datasets: [...datasets], bridgeDatasets: [], edges: [] };
  } else {
    const resolution = await resolveDatasets(resolver, ontologyId, datasets, sources);
    switch (resolution.status) {
      case 'ok':
        grounded.status = 'ok';
        grounded.tree = toGroundedTree(resolution.tree!);
        grounded.bridgeDatasets = [...grounded.tree.bridgeDatasets];
        break;
      case 'ambiguous': {
        grounded.status = 'ambiguous';
        grounded.alternatives = (resolution.alternatives ?? []).map(toGroundedTree);
        if (resolution.alternativesTruncated) grounded.alternativesTruncated = true;
        const bridges = new Set<string>();
        for (const alt of grounded.alternatives) alt.bridgeDatasets.forEach((b) => bridges.add(b));
        grounded.bridgeDatasets = [...bridges].sort();
        break;
      }
      case 'not_connected':
        grounded.status = 'not_connected';
        grounded.disconnected = resolution.disconnected ?? [];
        if (resolution.blocked) grounded.blocked = resolution.blocked;
        break;
      case 'unknown_dataset':
      default:
        // Validated against the same topology, so this means the graph changed underneath.
        grounded.status = 'no_datasets';
        for (const u of resolution.unknown ?? []) {
          if (!grounded.droppedDatasets.includes(u)) grounded.droppedDatasets.push(u);
        }
        grounded.datasets = grounded.datasets.filter((d) => !(resolution.unknown ?? []).includes(d));
        break;
    }
  }

  if (grounded.status === 'ok' || grounded.status === 'single' || grounded.status === 'ambiguous') {
    const measures: string[] = [];
    for (const raw of step.measureDatasets ?? []) {
      const name = resolveName(raw);
      if (name !== null && !measures.includes(name)) measures.push(name);
    }
    return describeStep(grounded, measures, resolver);
  }

  grounded.warnings = stepWarnings(grounded);
  return grounded;
}

/** A step with its fan-out classification and the warnings for the SQL Builder. */
function describeStep(grounded: GroundedStep, measureDatasets: string[], resolver: GroundingJoinResolver): GroundedStep {
  const labeler: FanOutResolver = resolver.labelDirections
    ? { labelDirections: resolver.labelDirections.bind(resolver) }
    : pureFanOutResolver;
  const described: GroundedStep = { ...grounded, fanOut: classifyStepFanOut(grounded, measureDatasets, labeler) };
  described.warnings = stepWarnings(described);
  return described;
}

/** The "cannot answer" artifact for the first SQL step that cannot be grounded, or null. */
export function cannotAnswerFromSteps(
  steps: GroundedStep[],
  ontologyDatasets: string[],
): CannotAnswerArtifact | null {
  const availableDatasets = ontologyDatasets.slice(0, MAX_AVAILABLE_LISTED);

  const missing = steps.filter((s) => s.status === 'no_datasets');
  if (missing.length > 0) {
    const names = [...new Set(missing.flatMap((s) => s.droppedDatasets))];
    const stepIds = missing.map((s) => s.stepId).join(', ');
    return {
      reason:
        names.length > 0
          ? `The ontology does not contain the datasets needed for this analysis: ${names.join(', ')} (step ${stepIds}).`
          : `The plan names no dataset of the ontology for step ${stepIds}, so there is nothing to query.`,
      missingDatasets: names,
      availableDatasets,
    };
  }

  const disconnected = steps.filter((s) => s.status === 'not_connected');
  if (disconnected.length > 0) {
    const pairs = disconnected.flatMap((s) => s.disconnected ?? []);
    const unique = [...new Map(pairs.map(([a, b]) => [`${a}\u0000${b}`, [a, b] as [string, string]])).values()];
    return {
      reason:
        `The ontology declares no relationship path (within ${DEFAULT_MAX_DEPTH} joins) between ` +
        `${unique.map(([a, b]) => `${a} and ${b}`).join('; ')}. ` +
        'Joining them would mean inventing a join, so the question cannot be answered with this ontology.',
      missingJoins: unique.map(([a, b]) => `${a} <-> ${b}`),
      availableDatasets,
    };
  }

  return null;
}

/**
 * The one connection of a plan (#649), for a model with several: it holds
 * every dataset the steps name, their bridges and the datasets of the results
 * the answer builds on; `several` when the plan is split over connections.
 * Otherwise the refusal: nothing is answered from one connection when the
 * question needs two.
 */
function routePlan(sources: AnswerSources, plan: PlanArtifact, steps: GroundedStep[], state: DataAgentStateType): AnswerRoute {
  const named = new Set((plan.metrics ?? []).map((m) => m.trim().toLowerCase()));
  const crossing = (state.contextPack?.metrics ?? []).filter(
    (m) => m.crossSource && [m.name, ...m.synonyms].some((n) => named.has(n.trim().toLowerCase())),
  );
  if (crossing.length > 0) return { status: 'refused', cannotAnswer: metricRefusal(crossing.map((m) => m.name)) };
  return routeSteps(sources, steps.map(needOf), state.carriedDatasets);
}

/** Version 1 join paths (for the web panel and lineage): every tree and alternative, de-duplicated. */
export function joinPathsFromSteps(steps: GroundedStep[]): JoinPath[] {
  const seen = new Set<string>();
  const paths: JoinPath[] = [];
  for (const step of steps) {
    const trees = step.tree ? [step.tree] : step.alternatives;
    for (const tree of trees) {
      if (tree.edges.length === 0) continue;
      const key = tree.edges
        .map((e) => `${e.relationshipName}|${e.fromDataset}|${e.toDataset}`)
        .sort()
        .join(';');
      if (seen.has(key)) continue;
      seen.add(key);
      paths.push({
        datasets: [...tree.datasets],
        edges: tree.edges.map((e) => ({
          fromDataset: e.fromDataset,
          toDataset: e.toDataset,
          fromColumns: [...e.fromColumns],
          toColumns: [...e.toColumns],
          relationshipName: e.relationshipName,
        })),
      });
    }
  }
  return paths;
}

/** Every dataset a step may read: its datasets and the bridges of its tree or alternatives. */
export function stepDatasetScope(step: GroundedStep): string[] {
  const names = new Set<string>([...step.datasets, ...step.bridgeDatasets]);
  for (const alt of step.alternatives) alt.datasets.forEach((d) => names.add(d));
  step.tree?.datasets.forEach((d) => names.add(d));
  return [...names];
}

export function createGroundingNode(
  joinPathResolver: GroundingJoinResolver,
  datasetSource: GroundingDatasetSource,
  ontologyId: string,
  emit: EmitFn,
  /** DA5.1: `tracer.emitActivity` of the run (gated by `dataAgent.activity.enabled`). */
  activity?: (phase: string, kind: 'joins_resolved', detail: Record<string, unknown>) => void,
) {
  const noTokens = { prompt: 0, completion: 0, total: 0 };

  return async (state: DataAgentStateType): Promise<Partial<DataAgentStateType>> => {
    const started = Date.now();
    emit({
      type: 'phase_start',
      phase: 'grounding',
      description: 'Resolving datasets and join paths from the ontology',
    });

    try {
      let plan = state.plan!;
      const topology = await joinPathResolver.getTopology(ontologyId);

      // Datasets with YAML already loaded: the context pack (candidates and bridges)
      const known = new Map<string, DatasetDetail>();
      const packDetails: DatasetDetail[] = state.contextPack?.datasets?.length
        ? state.contextPack.datasets.map((d) => ({
            name: d.name,
            description: d.description,
            source: d.source,
            yaml: d.yaml,
            ...queryDatasetFields(d),
          }))
        : state.relevantDatasetDetails ?? [];
      for (const d of packDetails) known.set(d.name, d);

      const resolveName = buildDatasetNameResolver(topology.datasets, packDetails);

      // ── Resolve each step's join tree ──
      const resolveStart = Date.now();
      const ground = (step: PlanStep) => groundStep(step, resolveName, joinPathResolver, ontologyId, state.sources);
      let steps: GroundedStep[] = [];
      for (const step of plan.steps) steps.push(await ground(step));
      const resolveMs = Date.now() - resolveStart;
      // DA5.1: how many joins the resolver returned for the plan's steps (a count only)
      activity?.('grounding', 'joins_resolved', {
        count: steps.reduce((n, s) => n + (s.tree?.edges?.length ?? 0), 0),
        steps: steps.length,
      });

      const planWarnings: string[] = [];
      const dropped = [...new Set(steps.flatMap((s) => s.droppedDatasets))];
      if (dropped.length > 0) {
        planWarnings.push(`Datasets named by the plan but not in the ontology (dropped): ${dropped.join(', ')}`);
      }
      if (steps.some((s) => s.alternativesTruncated)) {
        planWarnings.push('Some join alternatives were not listed (too many equally short paths).');
      }

      // #649: a dataset the ontology does not have comes first; then the connections, which also say why a join is missing
      const missingDatasets = cannotAnswerFromSteps(steps.filter((s) => s.status === 'no_datasets'), topology.datasets);
      const route = state.sources && !missingDatasets ? routePlan(state.sources, plan, steps, state) : null;
      if (route?.status === 'source') {
        for (const step of steps) if (isSqlStep(step)) step.sourceKey = route.source.sourceKey;
      }
      let refused = route?.status === 'refused' ? route.cannotAnswer : null;
      if (route?.status === 'several') {
        const across = await planAcross({
          sources: state.sources!,
          plan,
          steps,
          carried: state.carriedDatasets,
          ground,
          describe: (step, measures) => describeStep(step, measures, joinPathResolver),
        });
        if (across.status === 'refused') refused = across.cannotAnswer;
        else {
          ({ plan, steps } = across);
          planWarnings.push(...across.warnings);
        }
      }
      const cannotAnswer = refused ?? cannotAnswerFromSteps(steps, topology.datasets);
      if (cannotAnswer) {
        const joinPlan: JoinPlanArtifact = {
          version: 2,
          relevantDatasets: [],
          joinPaths: [],
          notes: `Cannot answer: ${isSourceRefusal(cannotAnswer) ? cannotAnswer.detail : cannotAnswer.reason}`,
          steps,
          warnings: planWarnings,
          timings: { resolveMs, totalMs: Date.now() - started },
        };
        emit({ type: 'phase_artifact', phase: 'grounding', artifact: { ...joinPlan, cannotAnswer } });
        emit({ type: 'phase_complete', phase: 'grounding' });
        return {
          cannotAnswer,
          joinPlan,
          currentPhase: 'grounding',
          tokensUsed: noTokens,
        };
      }

      // ── YAML of every dataset the steps may read (step datasets and bridges) ──
      const needed: string[] = [];
      for (const step of steps) {
        for (const name of stepDatasetScope(step)) if (!needed.includes(name)) needed.push(name);
      }
      const missing = needed.filter((n) => !known.has(n));
      if (missing.length > 0) {
        const fetched = await datasetSource.getDatasetsByNames(ontologyId, missing);
        for (const d of fetched) known.set(d.name, d);
      }
      const relevantDatasets = needed
        .filter((n) => known.has(n))
        .map((n) => {
          const d = known.get(n)!;
          return { name: d.name, description: d.description ?? '', source: d.source ?? '', yaml: d.yaml ?? '', ...queryDatasetFields(d), ...(state.sources?.sourceKeyOf(d.name) ? { sourceKey: state.sources.sourceKeyOf(d.name)! } : {}) };
        });

      const joinPlan: JoinPlanArtifact = {
        version: 2,
        relevantDatasets,
        joinPaths: joinPathsFromSteps(steps),
        notes: '',
        steps,
        warnings: planWarnings,
        timings: { resolveMs, totalMs: Date.now() - started },
      };

      // The plan's step datasets become the validated, canonical names
      const groundedPlan: PlanArtifact = {
        ...plan,
        steps: plan.steps.map((s, i) => ({ ...s, datasets: [...steps[i].datasets] })),
      };

      emit({ type: 'phase_artifact', phase: 'grounding', artifact: joinPlan });
      emit({ type: 'phase_complete', phase: 'grounding' });

      return {
        plan: groundedPlan,
        joinPlan,
        ...(route?.status === 'source' ? stateSource(route.source) : {}),
        currentPhase: 'grounding',
        tokensUsed: noTokens,
      };
    } catch (error) {
      // No silent fallback: without a resolved join tree nothing is queried.
      const msg = traceErrorText(error);
      const cannotAnswer: CannotAnswerArtifact = {
        reason: `The datasets and join paths for this question could not be resolved from the ontology (${msg}). No data was queried.`,
        detail: msg,
      };
      emit({ type: 'phase_artifact', phase: 'grounding', artifact: { cannotAnswer } });
      emit({ type: 'phase_complete', phase: 'grounding' });
      return {
        cannotAnswer,
        joinPlan: { version: 2, relevantDatasets: [], joinPaths: [], notes: `Grounding error: ${msg}`, steps: [] },
        currentPhase: 'grounding',
        error: `Grounding error: ${msg}`,
        tokensUsed: noTokens,
      };
    }
  };
}
