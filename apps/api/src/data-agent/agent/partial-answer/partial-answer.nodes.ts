import { Logger } from '@nestjs/common';
import { errorKind } from '../../../common/utils/error-kind';
import type { DataAgentStateType } from '../state';
import { databaseTypeOfStep } from '../utils/step-engine';
import { sqlDialectOf } from '../../../common/sql/sql-analysis';
import { conditionsOf, filtersOnlyWhatIsKnown, measuresOf, namedExpressions, namesOf, shownFields } from './left-out-filter';
import {
  askedText,
  decidePartialAnswer,
  extrasWithoutData,
  gapRefusal,
  leftOutPeriods,
  type MatchedAttributes,
  mergedConcepts,
  mergedCoverage,
  unmatchedRefusal,
  type UnresolvedConcepts,
  usesLeftOut,
  wantsData,
} from './partial-answer';
import { keepsToAPeriod } from './statement-period';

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

const logger = new Logger('PartialAnswer');
/** Error classes only: a message can hold SQL. */
const warn = (error: unknown): void => logger.warn(`The check of a partial answer failed (${errorKind(error)}): the question is refused`);

type Refusal = Pick<DataAgentStateType, 'partialAnswer' | 'cannotAnswer'>;

/** After the Router or the Planner: the whole question, the rest of it, or a refusal. */
function decided(node: Node, reader: PartialAnswerReader): Node {
  return async (state) => {
    const update = await node(state);
    const now = { ...state, ...update };
    if (now.cannotAnswer || !wantsData(now)) return { ...update, partialAnswer: null };
    // Without a list of the Planner the decision of the Router stays
    if (!now.conceptCoverage?.checked) return { ...update, ...(refusalOf(now) ?? {}) };
    try {
      return { ...update, ...(await decide(now, reader)) };
    } catch (error) {
      warn(error);
      const extras = extrasWithoutData(listsOf(now));
      return { ...update, partialAnswer: null, ...(extras.length > 0 ? { cannotAnswer: unmatchedRefusal(extras, now.contextPack) } : {}) };
    }
  };
}

/** The lists of the Router and the Planner as one. */
const listsOf = (state: DataAgentStateType) => mergedConcepts(state.routerConcepts, state.plan?.requiredConcepts);

async function decide(now: DataAgentStateType, reader: PartialAnswerReader): Promise<Partial<Refusal>> {
  const { contextPack: pack, routerQuery } = now;
  const requiredConcepts = listsOf(now);
  const question = askedText(requiredConcepts, now.userQuestion, now.conversationContext);
  const coverage = mergedCoverage([now.routerConcepts, now.plan?.requiredConcepts], pack, question);
  const attributes = coverage.unresolved.length > 0 ? await reader.gapsFor({ unresolved: coverage.unresolved, pack, question }) : { gaps: [], uncertain: [] };
  const periods = leftOutPeriods(requiredConcepts);
  const dated = periods.length > 0 && routerQuery ? keepsToPeriods(now, periods) : null;
  const decision = decidePartialAnswer(requiredConcepts, coverage, attributes, question, shownFields(routerQuery, pack, sqlDialectOf(now.databaseType)), dated);
  switch (decision.kind) {
    case 'refuse':
      return { partialAnswer: null, cannotAnswer: gapRefusal(decision.gaps, [...new Set(attributes?.gaps.map((g) => g.phrase))], pack) };
    case 'refuse_unmatched':
      return { partialAnswer: null, cannotAnswer: unmatchedRefusal(decision.phrases, pack) };
    case 'as_today':
      return { partialAnswer: null };
    case 'answer_the_rest':
      return { partialAnswer: decision.partial, ...(refusalOf({ ...now, partialAnswer: decision.partial }) ?? {}) };
  }
}

/** The statements that give the answer: a repaired one in place of what was repaired. */
function finalStatements(state: DataAgentStateType): Array<{ sql: string; databaseType: string }> {
  const specs = state.querySpecs ?? [];
  if (specs.length === 0) return state.routerQuery ? [{ sql: state.routerQuery.sql, databaseType: state.databaseType }] : [];
  return specs.map((q) => ({
    sql: (state.stepResults ?? []).find((r) => r.stepId === q.stepId)?.repairedSql ?? q.fullSql,
    databaseType: databaseTypeOfStep(state, q.stepId),
  }));
}

const keepsToPeriods = (state: DataAgentStateType, periods: readonly string[]): boolean =>
  keepsToAPeriod(finalStatements(state).map(({ sql, databaseType }) => ({ sql, dialect: sqlDialectOf(databaseType) })), periods, { pack: state.contextPack, today: state.today });

/**
 * The refusal when a statement uses something in place of a left-out item, or
 * has nothing for a period that was left out; null when there is none. A check
 * that fails refuses too: it never fails the answer.
 */
function refusalOf(state: DataAgentStateType): Refusal | null {
  const { partialAnswer, contextPack: pack } = state;
  const queriesRan = (state.stepResults?.length ?? 0) > 0;
  let periods: string[] = [];
  try {
    periods = leftOutPeriods(listsOf(state));
    const hasStatements = finalStatements(state).length > 0;
    if (partialAnswer && usesAnother(state, partialAnswer)) return { partialAnswer: null, cannotAnswer: gapRefusal(partialAnswer.gaps, partialAnswer.phrases, pack, queriesRan) };
    if (periods.length === 0 || !hasStatements || keepsToPeriods(state, periods)) return null;
  } catch (error) {
    if (!partialAnswer && periods.length === 0) return null;
    warn(error);
    if (partialAnswer) return { partialAnswer: null, cannotAnswer: gapRefusal(partialAnswer.gaps, partialAnswer.phrases, pack, queriesRan) };
  }
  return { partialAnswer: null, cannotAnswer: { ...unmatchedRefusal(periods, pack), ...(queriesRan ? { queriesRan: true } : {}) } };
}

/** True when something that was generated stands for what is left out. */
function usesAnother(state: DataAgentStateType, partialAnswer: NonNullable<DataAgentStateType['partialAnswer']>): boolean {
  const { routerQuery, querySpecs, stepResults, plan, contextPack: pack } = state;
  const specs = querySpecs ?? [];
  const statements = [
    ...(routerQuery ? [routerQuery.sql, routerQuery.reconcileSql].map((sql) => ({ sql, databaseType: state.databaseType })) : []),
    ...specs.flatMap((q) => [q.fullSql, q.reconcileSql].map((sql) => ({ sql, databaseType: databaseTypeOfStep(state, q.stepId) }))),
    ...(stepResults ?? []).map((r) => ({ sql: r.repairedSql, databaseType: databaseTypeOfStep(state, r.stepId) })),
  ].flatMap(({ sql, databaseType }) => (sql ? [{ sql, databaseType, dialect: sqlDialectOf(databaseType) }] : []));
  const generated = {
    statements: statements.map((s) => s.sql),
    columns: [
      ...(routerQuery?.expectedColumns ?? []),
      ...specs.flatMap((q) => q.expectedColumns ?? []),
      ...Object.values(state.resultData ?? {}).flatMap((r) => r.columns ?? []),
      ...statements.flatMap(({ sql, dialect }) => namesOf(sql, dialect)),
    ],
    assumptions: [...specs.map((q) => q.notes ?? ''), ...(plan?.ambiguities ?? []).map((a) => a.assumption ?? '')],
  };
  if (usesLeftOut(generated, partialAnswer)) return true;
  /** Rows can be filtered in Python too, which no check reads. */
  if ((plan?.steps ?? []).some((s) => s.strategy !== 'sql')) return true;
  const filters = {
    values: pack?.valueMatches ?? [],
    planFilters: [...(plan?.filters ?? []), ...(routerQuery?.filters ?? [])],
    timeWindow: [plan?.timeWindow, routerQuery?.timeWindow].filter(Boolean).join(' ') || null,
    today: state.today,
  };
  const joins = (state.joinPlan?.steps ?? []).flatMap((s) => [...(s.tree?.edges ?? []), ...s.alternatives.flatMap((a) => a.edges)]);
  const using = {
    today: state.today,
    datasets: pack?.datasets ?? [],
    expressions: namedExpressions(pack, partialAnswer),
    relationships: [...(pack?.relationships ?? []), ...joins],
  };
  // For a left-out column too: the question may ask for a value of it that no list has
  return statements.some(({ sql, databaseType, dialect }) => {
    const measures = measuresOf(pack, partialAnswer.measures ?? [], dialect);
    const conditions = conditionsOf(sql, dialect, { ...using, databaseType, formulas: measures.expressions });
    return conditions === null || !filtersOnlyWhatIsKnown(conditions, partialAnswer, { ...filters, measures: measures.columns, counts: measures.counts });
  });
}

/** After a node that writes SQL: refused before the statement is sent. */
function checked(node: Node): Node {
  return async (state) => {
    const update = await node(state);
    if (update.cannotAnswer || !update.querySpecs?.length) return update;
    return { ...update, ...(refusalOf({ ...state, ...update }) ?? {}) };
  };
}

/** Before the Explainer: what ran, a repaired statement included. */
function checkedBefore(node: Node): Node {
  return async (state) => {
    const refusal = state.cannotAnswer ? null : refusalOf(state);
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
