import type { DataAgentStateType } from '../state';
import { databaseTypeOfStep } from '../utils/step-engine';
import { sqlDialectOf } from '../sql/sql-analysis';
import { conditionsOf, filtersOnlyWhatIsKnown, namedExpressions, shownFields } from './left-out-filter';
import {
  askedText,
  decidePartialAnswer,
  gapRefusal,
  type MatchedAttributes,
  mergedConcepts,
  mergedCoverage,
  unmatchedRefusal,
  type UnresolvedConcepts,
  usesLeftOut,
  wantsData,
} from './partial-answer';

/**
 * Mode `on` of `dataAgent.guards.partialAnswer` (BF.6, #1233) around the nodes
 * of the Standard graph. The graph is wired through `withPartialAnswer` in that
 * mode only; the nodes themselves do not know the mode.
 */

type Node = (state: DataAgentStateType) => Promise<Partial<DataAgentStateType>>;

/** What mode `on` reads: what the business model says of the unresolved items. Never throws: null when it cannot be read. */
export interface PartialAnswerReader {
  gapsFor(asked: UnresolvedConcepts): Promise<MatchedAttributes | null>;
}

/** After the Router or the Planner: the whole question, the rest of it, or a refusal. */
function decided(node: Node, reader: PartialAnswerReader): Node {
  return async (state) => {
    const update = await node(state);
    const now = { ...state, ...update };
    const { plan, cannotAnswer, contextPack: pack, routerConcepts, conceptCoverage } = now;
    if (cannotAnswer || !wantsData(now)) return { ...update, partialAnswer: null };
    // Without a list of the Planner the decision of the Router stays
    if (!conceptCoverage?.checked) return { ...update, ...(substituteRefusal(now) ?? {}) };

    const lists = [routerConcepts, plan?.requiredConcepts];
    const requiredConcepts = mergedConcepts(...lists);
    const question = askedText(requiredConcepts, now.userQuestion, state.conversationContext);
    const coverage = mergedCoverage(lists, pack, question);
    const attributes = coverage.unresolved.length > 0 ? await reader.gapsFor({ unresolved: coverage.unresolved, pack, question }) : { gaps: [], uncertain: [] };
    const decision = decidePartialAnswer(requiredConcepts, coverage, attributes, question, shownFields(now.routerQuery, pack));
    switch (decision.kind) {
      case 'refuse':
        return { ...update, partialAnswer: null, cannotAnswer: gapRefusal(decision.gaps, [...new Set(attributes?.gaps.map((g) => g.phrase))], pack) };
      case 'refuse_unmatched':
        return { ...update, partialAnswer: null, cannotAnswer: unmatchedRefusal(decision.phrases, pack) };
      case 'as_today':
        return { ...update, partialAnswer: null };
      case 'answer_the_rest': {
        const partial = { ...update, partialAnswer: decision.partial };
        return { ...partial, ...(substituteRefusal({ ...state, ...partial }) ?? {}) };
      }
    }
  };
}

/** The refusal when a statement uses something in place of a left-out item, or null. */
function substituteRefusal(state: DataAgentStateType): Partial<DataAgentStateType> | null {
  const { partialAnswer, routerQuery, querySpecs, stepResults, plan } = state;
  if (!partialAnswer) return null;
  const specs = querySpecs ?? [];
  const statements = [
    ...(routerQuery ? [routerQuery.sql, routerQuery.reconcileSql].map((sql) => ({ sql, databaseType: state.databaseType })) : []),
    ...specs.flatMap((q) => [q.fullSql, q.reconcileSql].map((sql) => ({ sql, databaseType: databaseTypeOfStep(state, q.stepId) }))),
    ...(stepResults ?? []).map((r) => ({ sql: r.repairedSql, databaseType: databaseTypeOfStep(state, r.stepId) })),
  ].flatMap(({ sql, databaseType }) => (sql ? [{ sql, databaseType }] : []));
  const generated = {
    statements: statements.map((s) => s.sql),
    columns: [...(routerQuery?.expectedColumns ?? []), ...specs.flatMap((q) => q.expectedColumns ?? []), ...Object.values(state.resultData ?? {}).flatMap((r) => r.columns ?? [])],
    assumptions: [...specs.map((q) => q.notes ?? ''), ...(plan?.ambiguities ?? []).map((a) => a.assumption ?? '')],
  };
  /** Rows can be filtered in Python too, which no check reads. */
  const inPython = (plan?.steps ?? []).some((s) => s.strategy !== 'sql');
  const filters = {
    values: state.contextPack?.valueMatches ?? [],
    planFilters: [...(plan?.filters ?? []), ...(routerQuery?.filters ?? [])],
    timeWindow: [plan?.timeWindow, routerQuery?.timeWindow].filter(Boolean).join(' ') || null,
    today: state.today,
  };
  const using = { today: state.today, datasets: state.contextPack?.datasets ?? [], expressions: namedExpressions(state.contextPack, partialAnswer) };
  // For a left-out column too: the question may ask for a value of it that no list has
  const filtersAnother = () =>
    inPython ||
    statements.some(({ sql, databaseType }) => {
      const conditions = conditionsOf(sql, sqlDialectOf(databaseType), { ...using, databaseType });
      return conditions === null || !filtersOnlyWhatIsKnown(conditions, partialAnswer, filters);
    });
  if (!usesLeftOut(generated, partialAnswer) && !filtersAnother()) return null;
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
