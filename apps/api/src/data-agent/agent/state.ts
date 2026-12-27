import { Annotation } from '@langchain/langgraph';
import {
  PlanArtifact,
  JoinPlanArtifact,
  QuerySpec,
  StepResult,
  StepResultData,
  VerificationReport,
  ExplainerOutput,
  CannotAnswerArtifact,
  TrackedToolCall,
  DataAgentPhase,
  RouterQuery,
  RoutingInfo,
  ConceptCoverageInfo,
  RequiredConcept,
  RequirementsReport,
} from './types';
import type { PartialAnswer } from './partial-answer/partial-answer';
import { type TodayKind, utcDay } from './prompts/output-rules.prompt';
import type { GroundedRequirements } from './utils/question-requirements';
import type { SemanticContext } from './prompts/metrics.prompt';
import type { ContextPack } from '../../ontologies/grounding/grounding.types';
import type { AnswerSources } from '../../ontologies/sources/answer-sources';
import type { ExecutedQuery } from './executed-queries/types';
import type { TurnSummary } from './conversation/turn-summary';

export const DataAgentState = Annotation.Root({
  // ─── Inputs (set once at invocation) ───
  userQuestion: Annotation<string>,
  chatId: Annotation<string>,
  messageId: Annotation<string>,
  userId: Annotation<string>,
  ontologyId: Annotation<string>,
  connectionId: Annotation<string>,
  databaseName: Annotation<string>,
  databaseType: Annotation<string>,
  // ─── The date of the run (#855) in the asker's zone (#1160), read once: what a relative period is counted from ───
  today: Annotation<string>({
    reducer: (_, next) => next,
    default: () => utcDay(),
  }),
  /** What the prompts say of `today`. */
  todayKind: Annotation<TodayKind>({
    reducer: (_, next) => next,
    default: () => 'utc',
  }),
  /** The zone `today` was taken in; read by code only, never put in a prompt. */
  todayZone: Annotation<string>({
    reducer: (_, next) => next,
    default: () => 'UTC',
  }),
  // ─── The connections of the model when it has several (#649); null with one. Until the answer is
  // routed to one, connectionId and databaseName are empty, so nothing can run on a wrong one ───
  sources: Annotation<AnswerSources | null>({
    reducer: (_, next) => next,
    default: () => null,
  }),
  /** Datasets of the earlier results the answer builds on (Deep research, #649); set only with several connections. */
  carriedDatasets: Annotation<string[]>({
    reducer: (_, next) => next,
    default: () => [],
  }),
  conversationContext: Annotation<string>({
    reducer: (_, next) => next,
    default: () => '',
  }),
  // ─── Summary of the most recent data turn (DA2.16); null when none ───
  previousTurn: Annotation<TurnSummary | null>({
    reducer: (_, next) => next,
    default: () => null,
  }),
  relevantDatasets: Annotation<string[]>({
    reducer: (_, next) => next,
    default: () => [],
  }),

  // ─── Pre-fetched Dataset Details (with YAML) ───
  relevantDatasetDetails: Annotation<Array<{ name: string; description: string; source: string; yaml: string; sourceKind?: 'query'; sourceTables?: string[] }>>({
    reducer: (_, next) => next,
    default: () => [],
  }),

  // ─── Ontology metrics and model context (graph v2; null for v1 graphs) ───
  semanticContext: Annotation<SemanticContext | null>({
    reducer: (_, next) => next,
    default: () => null,
  }),

  // ─── Context pack from GroundingService (DA2.6); null when not built ───
  contextPack: Annotation<ContextPack | null>({
    reducer: (_, next) => next,
    default: () => null,
  }),

  // ─── Every dataset name in the ontology (Planner lists those outside the pack by name; DA2.7) ───
  ontologyDatasetNames: Annotation<string[]>({
    reducer: (_, next) => next,
    default: () => [],
  }),

  // ─── User Preferences ───
  userPreferences: Annotation<Array<{ key: string; value: string; source: string }>>({
    reducer: (_, next) => next,
    default: () => [],
  }),

  // ─── Clarification Round Tracking ───
  clarificationRound: Annotation<number>({
    reducer: (_, next) => next,
    default: () => 0,
  }),

  // ─── Routing (fast path, DA2.13); null when the Planner is the entry point ───
  routing: Annotation<RoutingInfo | null>({
    reducer: (_, next) => next,
    default: () => null,
  }),
  // ─── The router's simple-tier query, checked by the validate phase ───
  routerQuery: Annotation<RouterQuery | null>({
    reducer: (_, next) => next,
    default: () => null,
  }),

  // ─── Phase Artifacts ───
  plan: Annotation<PlanArtifact | null>({
    reducer: (_, next) => next,
    default: () => null,
  }),
  joinPlan: Annotation<JoinPlanArtifact | null>({
    reducer: (_, next) => next,
    default: () => null,
  }),
  querySpecs: Annotation<QuerySpec[] | null>({
    reducer: (_, next) => next,
    default: () => null,
  }),
  stepResults: Annotation<StepResult[] | null>({
    reducer: (_, next) => next,
    default: () => null,
  }),
  // ─── Structured step results (DA2.8): columns and rows up to the row cap, by step id ───
  // Code checks, charts and the Explainer read the same values. Not stored in message metadata.
  resultData: Annotation<Record<number, StepResultData>>({
    reducer: (_, next) => next,
    default: () => ({}),
  }),
  // ─── Executed queries (DA4.20): the statements the executor's last attempt ran, in run order ───
  // A revision re-runs the executor and replaces the list. Stored in message metadata; never logged.
  executedQueries: Annotation<ExecutedQuery[] | null>({
    reducer: (_, next) => next,
    default: () => null,
  }),
  verificationReport: Annotation<VerificationReport | null>({
    reducer: (_, next) => next,
    default: () => null,
  }),
  explainerOutput: Annotation<ExplainerOutput | null>({
    reducer: (_, next) => next,
    default: () => null,
  }),
  cannotAnswer: Annotation<CannotAnswerArtifact | null>({
    reducer: (_, next) => next,
    default: () => null,
  }),

  // ─── Control Flow ───
  currentPhase: Annotation<DataAgentPhase | null>({
    reducer: (_, next) => next,
    default: () => null,
  }),
  revisionCount: Annotation<number>({
    reducer: (_, next) => next,
    default: () => 0,
  }),
  revisionDiagnosis: Annotation<string | null>({
    reducer: (_, next) => next,
    default: () => null,
  }),
  revisionTarget: Annotation<'sql_builder' | null>({
    reducer: (_, next) => next,
    default: () => null,
  }),

  // ─── Tracking ───
  toolCalls: Annotation<TrackedToolCall[]>({
    reducer: (prev, next) => [...prev, ...next],
    default: () => [],
  }),
  tokensUsed: Annotation<{ prompt: number; completion: number; total: number }>({
    reducer: (prev, next) => ({
      prompt: prev.prompt + next.prompt,
      completion: prev.completion + next.completion,
      total: prev.total + next.total,
    }),
    default: () => ({ prompt: 0, completion: 0, total: 0 }),
  }),
  error: Annotation<string | null>({
    reducer: (_, next) => next,
    default: () => null,
  }),

  // ─── Concept coverage (DA3.1): the last check's outcome; null when the guard is off ───
  conceptCoverage: Annotation<ConceptCoverageInfo | null>({
    reducer: (_, next) => next,
    default: () => null,
  }),

  // ─── Requirements check (DA3.3): grounded requirements of the question; null when the guard is off ───
  questionRequirements: Annotation<GroundedRequirements | null>({
    reducer: (_, next) => next,
    default: () => null,
  }),

  // ─── Requirements check (DA3.3): outcome against the last checked SQL; null until a query is checked ───
  requirementsReport: Annotation<RequirementsReport | null>({
    reducer: (_, next) => next,
    default: () => null,
  }),

  // ─── Partial answers and data gaps (BF.6) ───
  /** The Router's `requiredConcepts`, as the model wrote them. Kept out of the plan: diagnostics reads the plan's. */
  routerConcepts: Annotation<RequiredConcept[] | null>({
    reducer: (_, next) => next,
    default: () => null,
  }),
  /** What the answer leaves out; null outside mode `on` and while the whole question is answered. */
  partialAnswer: Annotation<PartialAnswer | null>({
    reducer: (_, next) => next,
    default: () => null,
  }),
});

export type DataAgentStateType = typeof DataAgentState.State;
