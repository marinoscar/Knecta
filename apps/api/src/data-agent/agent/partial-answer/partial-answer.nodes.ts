import type { DataAgentStateType } from '../state';
import { checkConceptCoverage } from '../utils/concept-coverage';
import { decidePartialAnswer, gapRefusal, type NeededConcepts, type NeededGap, usesLeftOut } from './partial-answer';

/**
 * Mode `on` of `dataAgent.guards.partialAnswer` (BF.6, #1233) around the nodes
 * of the Standard graph. The graph is wired through `withPartialAnswer` in that
 * mode only; the nodes themselves do not know the mode.
 */

type Node = (state: DataAgentStateType) => Promise<Partial<DataAgentStateType>>;

/** What mode `on` reads: the attributes without data that a question needs. Never throws: none when they cannot be read. */
export interface PartialAnswerReader {
  gapsFor(needed: NeededConcepts): Promise<NeededGap[]>;
}

/** After the Router or the Planner: the whole question, the rest of it, or a refusal. */
function decided(node: Node, reader: PartialAnswerReader): Node {
  return async (state) => {
    const update = await node(state);
    const { plan, cannotAnswer, routing, contextPack: pack, userQuestion: question, routerConcepts, conceptCoverage } = { ...state, ...update };
    const wantsData = plan ? !plan.shouldClarify && ['simple', 'analytical'].includes(plan.complexity) : routing?.tier === 'analytical';
    const requiredConcepts = plan?.requiredConcepts ?? routerConcepts;
    if (cannotAnswer || !wantsData) return { ...update, partialAnswer: null };
    // The Router's decision stays when the Planner did not list the concepts
    if (!conceptCoverage?.checked) return update;
    const gaps = await reader.gapsFor({ requiredConcepts, pack, question });
    const decision = decidePartialAnswer(requiredConcepts, checkConceptCoverage(requiredConcepts, pack, question), gaps, question);
    if (decision.kind === 'refuse') {
      const phrases = [...new Set(gaps.map((g) => g.phrase))];
      return { ...update, partialAnswer: null, cannotAnswer: gapRefusal(decision.gaps, phrases, pack) };
    }
    if (decision.kind === 'as_today') return update;
    const partial = { ...update, partialAnswer: decision.partial };
    return { ...partial, ...(substituteRefusal({ ...state, ...partial }) ?? {}) };
  };
}

/** The refusal when a statement uses something in place of a left-out item, or null. */
function substituteRefusal(state: DataAgentStateType): Partial<DataAgentStateType> | null {
  const { partialAnswer, routerQuery, querySpecs, stepResults, plan } = state;
  if (!partialAnswer) return null;
  const specs = querySpecs ?? [];
  const generated = {
    statements: [
      ...(routerQuery ? [routerQuery.sql, routerQuery.reconcileSql ?? ''] : []),
      ...specs.flatMap((q) => [q.fullSql ?? '', q.reconcileSql ?? '']),
      ...(stepResults ?? []).map((r) => r.repairedSql ?? ''),
    ].filter(Boolean),
    columns: [...(routerQuery?.expectedColumns ?? []), ...specs.flatMap((q) => q.expectedColumns ?? []), ...Object.values(state.resultData ?? {}).flatMap((r) => r.columns ?? [])],
    assumptions: [...specs.map((q) => q.notes ?? ''), ...(plan?.ambiguities ?? []).map((a) => a.assumption ?? '')],
  };
  if (!usesLeftOut(generated, partialAnswer, state.userQuestion)) return null;
  return {
    partialAnswer: null,
    cannotAnswer: gapRefusal(partialAnswer.gaps, partialAnswer.phrases, state.contextPack, (stepResults?.length ?? 0) > 0),
  };
}

/** After a node that writes SQL: refused before the statement is sent. */
function checked(node: Node): Node {
  return async (state) => {
    const update = await node(state);
    if (update.cannotAnswer || !update.querySpecs?.length) return update;
    return { ...update, ...(substituteRefusal({ ...state, ...update }) ?? {}) };
  };
}

/** Before the Explainer: what ran, a repaired statement included. */
function checkedBefore(node: Node): Node {
  return async (state) => {
    const refusal = state.cannotAnswer ? null : substituteRefusal(state);
    return { ...(refusal ?? {}), ...(await node(refusal ? { ...state, ...refusal } : state)) };
  };
}

interface Nodes {
  planner: Node;
  sql_builder: Node;
  explainer: Node;
  router: Node | null;
  validate: Node | null;
}

export function withPartialAnswer<T extends Nodes>(nodes: T, reader: PartialAnswerReader): T {
  return {
    ...nodes,
    router: nodes.router && decided(nodes.router, reader),
    planner: decided(nodes.planner, reader),
    validate: nodes.validate && checked(nodes.validate),
    sql_builder: checked(nodes.sql_builder),
    explainer: checkedBefore(nodes.explainer),
  };
}
