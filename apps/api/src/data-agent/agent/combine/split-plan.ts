import type { AnswerSources } from '../../../ontologies/sources/answer-sources';
import type { GroundedJoinTree, GroundedStep, PlanArtifact, PlanStep } from '../types';
import { refusal, routeSteps, SEVERAL_CONNECTIONS, unknownConnection, type SourceRefusal, type StepNeed } from '../utils/source-routing';
import type { CombineLink, CombineLinkSide, StepCombine } from './types';

/**
 * Splits a plan over the connections it needs (#649). Code only: no model
 * decides what runs where.
 *
 * A step whose datasets are in several connections becomes one step per
 * connected group of datasets of one connection (`partOf`), each with its own
 * join tree, and one combine step that keeps the id of the original, so what
 * depends on it reads the combined result. The declared, usable relationships
 * between the groups are the only keys of the combine.
 *
 * Steps that pass results on across connections, or that each read one while
 * the question needs several, are first made one step: no value of one
 * connection is written into a statement of another, and only a combine
 * brings two results together.
 */

/** Grounds one plan step (`groundStep` with the run's resolver). */
export type StepGrounder = (step: PlanStep) => Promise<GroundedStep>;

export type AcrossPlan =
  | { status: 'split'; plan: PlanArtifact; steps: GroundedStep[]; warnings: string[] }
  | { status: 'refused'; cannotAnswer: SourceRefusal };

export interface AcrossInput {
  sources: AnswerSources;
  plan: PlanArtifact;
  /** The grounded steps of the plan, in its order. */
  steps: GroundedStep[];
  /** Datasets of earlier results the answer builds on. */
  carried: readonly string[];
  ground: StepGrounder;
  /** Fan-out and warnings of a part, as `groundStep` gives them. */
  describe: (step: GroundedStep, measureDatasets: string[]) => GroundedStep;
}

const isSql = (s: Pick<PlanStep, 'strategy'>) => s.strategy !== 'python';
const unique = <T>(values: readonly T[]): T[] => [...new Set(values)];

/** Every dataset a grounded step may read. */
const scopeOf = (s: GroundedStep): string[] => unique([...s.datasets, ...(s.tree?.datasets ?? s.alternatives.flatMap((a) => a.datasets))]);

export const needOf = (s: GroundedStep): StepNeed => ({
  datasets: unique([...scopeOf(s), ...s.bridgeDatasets]),
  resolution: { status: s.status === 'not_connected' ? 'not_connected' : 'ok', blocked: s.blocked, disconnected: s.disconnected },
});

export async function planAcross(input: AcrossInput): Promise<AcrossPlan> {
  const { sources, ground } = input;
  let { plan, steps } = input;
  const spans = (s: GroundedStep) => sources.forDatasets(scopeOf(s)).status === 'cross_source';
  const carriedElsewhere = input.carried.length > 0;

  if (carriedElsewhere || passesAcross(plan, steps, spans, sources) || !steps.some((s) => isSql(s) && spans(s))) {
    plan = asOneStep(plan, steps, input.carried);
    steps = await Promise.all(plan.steps.map(ground));
  }
  // Side by side, the results still belong to one answer: their datasets must be related
  const sqlSteps = plan.steps.filter(isSql);
  const all = unique([...steps.flatMap((s) => (isSql(s) ? s.datasets : []))]);
  const whole = sqlSteps.length > 1 ? await ground({ ...sqlSteps[0], datasets: all, measureDatasets: [] }) : null;
  const route = routeSteps(sources, [...steps, ...(whole ? [whole] : [])].map(needOf));
  if (route.status === 'refused') return { status: 'refused', cannotAnswer: route.cannotAnswer };

  const warnings: string[] = [];
  const out: PlanStep[] = [];
  const grounded: GroundedStep[] = [];
  let nextId = Math.max(0, ...plan.steps.map((s) => s.id)) + 1;
  let links = 0;
  for (let i = 0; i < plan.steps.length; i++) {
    const [step, g] = [plan.steps[i], steps[i]];
    if (!isSql(step)) {
      out.push(step);
      grounded.push(g);
      continue;
    }
    if (!spans(g)) {
      const at = sources.forDatasets(scopeOf(g));
      if (at.status !== 'source') return { status: 'refused', cannotAnswer: unknownConnection(at.datasets) };
      out.push({ ...step, datasets: g.datasets });
      grounded.push({ ...g, sourceKey: at.source.sourceKey });
      continue;
    }
    const choice = chooseTree(g);
    if ('refused' in choice) return { status: 'refused', cannotAnswer: refusal(SEVERAL_CONNECTIONS, choice.refused, keysOf(sources, scopeOf(g))) };
    const split = splitStep(step, g, choice, sources, nextId, links, input.describe);
    if ('refused' in split) return { status: 'refused', cannotAnswer: refusal(SEVERAL_CONNECTIONS, split.refused, keysOf(sources, scopeOf(g))) };
    nextId += split.parts.length;
    links += split.combine.links.length;
    for (const part of split.parts) {
      out.push(part.step);
      grounded.push(part.grounded);
    }
    out.push({ ...step, datasets: g.datasets, combine: split.combine });
    grounded.push({ ...g, status: 'ok', tree: choice.tree, alternatives: [], bridgeDatasets: [...choice.tree.bridgeDatasets], combine: split.combine, warnings: [], fanOut: undefined });
    warnings.push(...split.warnings);
  }
  return { status: 'split', plan: { ...plan, steps: out }, steps: grounded, warnings };
}

const keysOf = (sources: AnswerSources, datasets: string[]) => unique(datasets.map((d) => sources.sourceKeyOf(d)).filter((k): k is string => k !== null));

/** Whether a step would read, in one place, results of two connections, or send a result into another one. */
function passesAcross(plan: PlanArtifact, steps: GroundedStep[], spans: (s: GroundedStep) => boolean, sources: AnswerSources): boolean {
  const byId = new Map(plan.steps.map((s, i) => [s.id, { step: s, grounded: steps[i] }]));
  const upstream = (id: number, seen = new Set<number>()): Set<number> => {
    for (const d of byId.get(id)?.step.dependsOn ?? []) {
      if (d === id || seen.has(d) || !byId.has(d)) continue;
      seen.add(d);
      upstream(d, seen);
    }
    return seen;
  };
  return plan.steps.some((s) => {
    const before = [...upstream(s.id)].map((id) => byId.get(id)!).filter((d) => isSql(d.step));
    if (before.length === 0) return false;
    if (isSql(s)) {
      const involved = [...before.map((d) => d.grounded), byId.get(s.id)!.grounded];
      return involved.some(spans) || keysOf(sources, involved.flatMap(scopeOf)).length > 1;
    }
    // Python may read one combined result, never two results that nothing joined
    return before.length > 1 && keysOf(sources, before.flatMap((d) => scopeOf(d.grounded))).length > 1;
  });
}

/** The SQL steps of the plan as one; the python steps read its result. */
function asOneStep(plan: PlanArtifact, steps: GroundedStep[], carried: readonly string[]): PlanArtifact {
  const sql = plan.steps.filter(isSql);
  const [first, last] = [sql[0], sql[sql.length - 1]];
  const datasetsOf = new Map(plan.steps.map((s, i) => [s.id, steps[i].datasets]));
  const ids = new Set(sql.map((s) => s.id));
  const one: PlanStep = {
    ...last,
    id: first.id,
    description: sql.length === 1 ? last.description : sql.map((s, i) => `(${i + 1}) ${s.description}`).join(' '),
    strategy: sql.some((s) => s.strategy === 'sql_then_python') ? 'sql_then_python' : 'sql',
    dependsOn: [],
    datasets: unique([...sql.flatMap((s) => datasetsOf.get(s.id)!), ...carried]),
    chartType: [...sql].reverse().find((s) => s.chartType)?.chartType ?? null,
    measureDatasets: unique(sql.flatMap((s) => s.measureDatasets ?? [])),
    groupByDatasets: unique(sql.flatMap((s) => s.groupByDatasets ?? [])),
  };
  const rest = plan.steps
    .filter((s) => !isSql(s))
    .map((s) => ({ ...s, dependsOn: unique((s.dependsOn ?? []).map((d) => (ids.has(d) ? one.id : d))) }));
  return { ...plan, steps: [one, ...rest] };
}

// ─── One step ───

type Edge = GroundedJoinTree['edges'][number];
const edgeKey = (e: Edge) => `${e.relationshipName}|${e.fromDataset}|${e.toDataset}`;
const crossing = (t: GroundedJoinTree) => t.edges.filter((e) => e.crossSource);

interface TreeChoice {
  /** The tree of the step (the first, when they differ within a connection only). */
  tree: GroundedJoinTree;
  /** Every tree with these relationships between the connections. */
  trees: GroundedJoinTree[];
  truncated: boolean;
}

/** The tree with the fewest joins between connections; which relationship joins two connections is never guessed. */
function chooseTree(g: GroundedStep): TreeChoice | { refused: string } {
  const trees = g.tree ? [g.tree] : g.alternatives;
  const fewest = Math.min(...trees.map((t) => crossing(t).length));
  const candidates = trees.filter((t) => crossing(t).length === fewest);
  const ways = new Map(candidates.map((t) => [crossing(t).map(edgeKey).sort().join(';'), t]));
  if (ways.size > 1) {
    const names = unique(candidates.flatMap((t) => crossing(t).map((e) => `"${e.relationshipName}"`)));
    return {
      refused:
        `The question needs data of several connections, and they can be joined in ${ways.size} equally short ways (${names.join(', ')}). ` +
        'Name in the question which one is meant. Nothing was run.',
    };
  }
  return { tree: candidates[0], trees: candidates, truncated: g.alternativesTruncated === true };
}

/** The groups of datasets that stay connected when the joins between connections are taken out. */
function groupsOf(tree: GroundedJoinTree): string[][] {
  const group = new Map(tree.datasets.map((d) => [d, new Set([d])]));
  for (const e of tree.edges) {
    if (e.crossSource) continue;
    const [a, b] = [group.get(e.fromDataset)!, group.get(e.toDataset)!];
    if (a === b) continue;
    for (const d of b) {
      a.add(d);
      group.set(d, a);
    }
  }
  return unique([...group.values()]).map((s) => tree.datasets.filter((d) => s.has(d)));
}

const within = (tree: GroundedJoinTree, datasets: string[]): GroundedJoinTree => ({
  datasets,
  bridgeDatasets: tree.bridgeDatasets.filter((d) => datasets.includes(d)),
  edges: tree.edges.filter((e) => !e.crossSource && datasets.includes(e.fromDataset)),
});

function splitStep(
  step: PlanStep,
  g: GroundedStep,
  choice: TreeChoice,
  sources: AnswerSources,
  firstId: number,
  linksBefore: number,
  describe: AcrossInput['describe'],
): { parts: Array<{ step: PlanStep; grounded: GroundedStep }>; combine: StepCombine; warnings: string[] } | { refused: string } {
  const groups = groupsOf(choice.tree);
  const idOf = (dataset: string) => firstId + groups.findIndex((d) => d.includes(dataset));

  const links: CombineLink[] = [];
  for (const e of crossing(choice.tree)) {
    const name = `link_${linksBefore + links.length + 1}`;
    const side = (dataset: string, columns: string[]): CombineLinkSide | null => {
      const kinds = columns.map((c) => sources.keyKindOf(dataset, c));
      return kinds.includes('not_a_key')
        ? null
        : { stepId: idOf(dataset), dataset, columns: [...columns], aliases: columns.map((_, i) => `${name}_k${i + 1}`), kinds: kinds as CombineLinkSide['kinds'] };
    };
    const [from, to] = [side(e.fromDataset, e.fromColumns), side(e.toDataset, e.toColumns)];
    if (!from || !to || from.columns.length === 0 || from.columns.length !== to.columns.length) {
      return {
        refused:
          `The question needs data of several connections, and the relationship "${e.relationshipName}" between ${e.fromDataset} and ${e.toDataset} ` +
          'has key columns that cannot be compared exactly across connections. Nothing was run.',
      };
    }
    links.push({ name, relationship: e.relationshipName, from, to });
  }

  const warnings: string[] = [];
  const parts = groups.map((datasets, i) => {
    const id = firstId + i;
    const sourceKey = sources.sourceKeyOf(datasets[0])!;
    const required = datasets.filter((d) => !choice.tree.bridgeDatasets.includes(d));
    const own = <T extends string>(names: readonly T[] | undefined) => (names ?? []).filter((n) => datasets.some((d) => d.toLowerCase() === n.trim().toLowerCase()));
    const label = sources.label(sourceKey) ?? sourceKey;
    const planStep: PlanStep = {
      id,
      description: `Read from connection ${label} what step ${step.id} needs of ${datasets.join(', ')}. Step ${step.id}: ${step.description}`,
      strategy: 'sql',
      dependsOn: [],
      datasets: required.length > 0 ? required : datasets,
      expectedOutput: 'The join key columns, and every column the question needs from these datasets',
      measureDatasets: own(step.measureDatasets),
      groupByDatasets: own(step.groupByDatasets),
      partOf: step.id,
    };
    // Trees that differ within this group stay alternatives of the part
    const trees = new Map<string, GroundedJoinTree>();
    for (const t of choice.trees) {
      const same = groupsOf(t).find((d) => d.includes(datasets[0]));
      const tree = within(t, same ?? datasets);
      trees.set(tree.edges.map(edgeKey).sort().join(';'), tree);
    }
    const all = [...trees.values()];
    const base: GroundedStep = {
      stepId: id,
      strategy: 'sql',
      datasets: planStep.datasets,
      bridgeDatasets: unique(all.flatMap((t) => t.bridgeDatasets)),
      status: all.length > 1 ? 'ambiguous' : datasets.length === 1 ? 'single' : 'ok',
      tree: all.length > 1 ? null : all[0],
      alternatives: all.length > 1 ? all : [],
      ...(all.length > 1 && choice.truncated ? { alternativesTruncated: true } : {}),
      droppedDatasets: [],
      warnings: [],
      sourceKey,
      partOf: step.id,
    };
    const grounded = describe(base, planStep.measureDatasets!);
    grounded.warnings = [...grounded.warnings, ...partRules(step, label, links, id, sources.databaseTypeOf(sourceKey))];
    return { step: planStep, grounded };
  });

  const combine: StepCombine = {
    inputs: groups.map((datasets, i) => ({ stepId: firstId + i, sourceKey: sources.sourceKeyOf(datasets[0])!, datasets })),
    links,
  };
  if (g.alternatives.length > 1) {
    warnings.push(`Step ${step.id}: the way with the fewest joins between connections was used (${links.map((l) => l.relationship).join(', ')}).`);
  }
  return { parts, combine, warnings };
}

/** What the query of a part must return, for the SQL Builder. */
function partRules(step: PlanStep, label: string, links: CombineLink[], id: number, databaseType: string | null): string[] {
  const keys = links.flatMap((l) =>
    [l.from, l.to].filter((s) => s.stepId === id).flatMap((s) => s.columns.map((c, i) => `${s.dataset}.${c} AS ${s.aliases[i]}`)),
  );
  const engine = databaseType === 's3' || databaseType === 'azure_blob' ? 'DuckDB' : databaseType;
  return [
    `This query runs on connection ${label}${engine ? `, in ${engine} SQL` : ''}. Its result is joined in memory to the results of the other connections for step ${step.id}, by a later statement you do not write. Read only the datasets of this step.`,
    `Select exactly these join key columns, unchanged and with these aliases: ${keys.join(', ')}. When the query aggregates, GROUP BY every one of them.`,
    'Also return every column of these datasets that the question shows, groups by, filters on or measures. What the join needs and is not returned here is lost.',
    'Apply the filters the question puts on these datasets. No LIMIT, no top-N, no ORDER BY: the later statement ranks and cuts.',
    'Aggregate to the join keys and the grouping columns to return few rows, with SUM and COUNT only. For an average or a ratio return its sum and its count; for a distinct count return the distinct values as rows.',
  ];
}
