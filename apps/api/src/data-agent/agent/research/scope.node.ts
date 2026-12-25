import { Logger } from '@nestjs/common';
import { emitInvalidOutputRetry, traceStructured } from '../utils/data-agent-tracer';
import { endsNodeRetries, isLlmTimeoutError } from '../utils/activity';
import { AIMessage, HumanMessage, SystemMessage, ToolMessage, type BaseMessage } from '@langchain/core/messages';
import type { StructuredToolInterface } from '@langchain/core/tools';
import { z } from 'zod';
// Read services only (types), and the pure status helpers of the read surface. Never the write service.
import {
  describeConcept,
  type BusinessLayer,
  type BusinessOntologyReadService,
  type StoredConcept,
} from '../../../ontologies/business/business-ontology-read.service';
import type { BusinessSlicesService } from '../../../ontologies/business/business-slices.service';
import type { BusinessSearchService } from '../../../ontologies/business/business-search.service';
import { deriveStatus, type MappingStatus } from '../../../ontologies/business/mapping-status';
import type { EmitFn } from '../graph';
import type { CannotAnswerArtifact, CannotAnswerConcept } from '../types';
import type { ToolCallingModel } from '../../../llm/llm.service';
import { isToolCallShapeError } from '../../../llm/tool-calling-errors';
import type { DataAgentTracer } from '../utils/data-agent-tracer';
import { extractTokenUsage, mergeTokenUsage } from '../utils/token-tracker';
import { extractTextContent } from '../utils/content-extractor';
import { MAX_DEFINITION_CHARS, NO_DATA_YET, NO_MATCHING_DATA } from '../utils/concept-coverage';
import { noDataYetSentence } from '../utils/result-caveats';
import { sameOptionsAsShown, type ClarificationChoiceHow } from '../utils/clarification-preferences';
import { ResearchBudgetStopError } from './budget';
import { createConceptToolBudget, createConceptTools, type ConceptToolCallRecord } from './tools';
import { placeholderToNull } from '../utils/placeholder-text';
import { utcDay } from '../prompts/output-rules.prompt';
import type { FieldTimeRange } from '../../../ontologies/value-index/value-index.types';
import {
  NO_PERIOD_ASSUMPTION,
  lastCompleteMonth,
  monthScope,
  namesPeriod,
  questionPeriod,
  quoteStatesPeriod,
  quotedFrom,
  recencyAssumption,
  recencyUnresolvedAssumption,
  statesWindow,
  type CoveredMonth,
} from '../utils/question-period';
import { cut } from './tools/concept-tool-format';
import {
  STARTING_DEFINITION_MAX_CHARS,
  buildResearchBriefPrompt,
  buildResearchBriefUserMessage,
  buildResearchScopePrompt,
  scopeConversationContext,
  type ScopeModelSummary,
  type ScopePromptInput,
  type ScopeStartingConcept,
} from './prompts/scope.prompt';
import type {
  ConceptStatus,
  ConceptToolsUnavailable,
  ResearchAlternative,
  ResearchBrief,
  ResearchBriefConcept,
  ResearchConceptRole,
  ResearchSubQuestion,
} from './types';

/**
 * Research scope stage (DA4.9, #342; docs/specs/DATA_AGENT_RESEARCH.md
 * sections 2, 4 and 5). Stage 1 of a Deep research run:
 *
 * 0. Code proposes: two business searches for the question (one embedding
 *    call, no chat model), one for entity concepts and one for value types,
 *    give the starting entities with their matched attributes (#851).
 * 1. The model expands: a bounded loop over the concept tools of #341 (at most
 *    `maxConceptToolCalls` tool calls and `MAX_SCOPE_MODEL_TURNS` model turns,
 *    purpose `research_scope`). A question the starting concepts cover needs
 *    no tool call.
 * 2. One structured call writes the brief (purpose `research_brief`).
 * 3. Code checks it, with no model: drops concepts and sub-questions naming a
 *    concept neither the starting search nor a tool returned (`dropped`),
 *    sets status, definition and source from the read service
 *    (`deriveStatus`), refuses with `no_data_yet` / `no_matching_data` when no
 *    measure or entity concept has data, synthesizes a sub-question when there
 *    is none, caps sub-questions at `maxSubQuestions`. It drops the
 *    model's time scope only when code and the model's checked quote of the
 *    question both say no period was stated (#962, `briefPeriod`).
 *
 * The node sees the business layer only: no dataset, table, column, mapping
 * or SQL reaches its prompts. Logs hold ids, names, counts and timings, never
 * the question, search text or a description.
 *
 * Standard mode never loads this file: the research graph (#348) builds the
 * node with `createResearchScopeNode` and decides what follows from
 * `ResearchScopeResult.outcome`.
 */

const logger = new Logger('ResearchScope');

/** Model turns of the tool loop (the brief call is not one of them). */
export const MAX_SCOPE_MODEL_TURNS = 6;

/** Starting concepts (entities) the business search proposes. */
export const MAX_STARTING_CONCEPTS = 10;

/** Hits of the two starting searches (#851). */
const STARTING_ENTITY_HITS = 8;
const STARTING_VALUE_HITS = 6;

/** Matched attributes listed under one starting concept. */
const MAX_MATCHED_ATTRIBUTES = 3;

/** Longest concept definition in the brief (characters). */
export const BRIEF_DEFINITION_MAX_CHARS = 1200;

/** Structured attempts of the brief call (first call + one retry). */
const MAX_BRIEF_ATTEMPTS = 2;

/** Search text length limits of the business search. */
const SEARCH_MIN_CHARS = 2;
const SEARCH_MAX_CHARS = 200;

/** Clarification rounds after which an ambiguous question is answered on its most likely reading (as Standard mode). */
export const MAX_CLARIFICATION_ROUNDS = 3;

/** The run was stopped while scope was at work (#847). */
export const STOPPED_BEFORE_PLAN_CAVEAT = 'The research was stopped before a plan was written, so no data was queried.';

/** A free reply was followed by readings the user had already been shown (#961). */
export const REPEATED_READINGS_CAVEAT = 'Your reply did not pick one of the readings, so the first was used.';

/**
 * How a clarification was settled without asking again (#961): the reply
 * picked an option (`option`), named its position (`ordinal`) or proceeded
 * with the assumptions (`proceed`), all matched in code before the stage ran;
 * or a free reply was followed by readings already shown, and code took the
 * first (`repeated`).
 */
export type ClarificationResolved = ClarificationChoiceHow | 'repeated';

export const CLARIFICATION_QUESTION = 'Your question can be read in more than one way. Which reading do you mean?';

/** What the brief schema says of `periodWords` (#962). */
export const PERIOD_WORDS_DESCRIPTION =
  'The exact words of the question that state its period, copied letter for letter; null when the question names no period';

/** The brief as the model writes it. Status, definition, source, ids and counts are set by code. */
export const ResearchBriefOutputSchema = z.object({
  interpretation: z.string().describe('One sentence restating the question'),
  concepts: z
    .array(
      z.object({
        name: z.string().describe('Exact concept name as the starting concepts or a tool returned it'),
        role: z.enum(['measure', 'entity', 'attribute', 'filter']),
      }),
    )
    .describe('Every concept the question needs'),
  population: z.string().nullable().describe('What is counted, with the rules that define it; null when not applicable'),
  timeScope: z.string().nullable().describe('Period the question covers; null when none'),
  // Optional as well: a reply without it is read as null, and code's own reading of the question decides
  periodWords: z.string().nullable().optional().describe(PERIOD_WORDS_DESCRIPTION),
  subQuestions: z
    .array(
      z.object({
        id: z.string().describe('sq1, sq2, ... in order'),
        text: z.string().describe('Answerable by one query in principle'),
        purpose: z.string(),
        dependsOn: z.array(z.string()).describe('Ids of earlier sub-questions whose result this one needs'),
        concepts: z.array(z.string()).describe('Concept names this sub-question uses'),
      }),
    )
    .describe('Ordered sub-questions'),
  noData: z.array(z.string()).describe('Concepts the question needs whose status is none'),
  assumptions: z.array(z.string()),
  alternatives: z
    .array(z.object({ label: z.string(), interpretation: z.string() }))
    .describe('Every reading, most likely first, only when the question is ambiguous; else empty'),
});

export type ResearchBriefOutput = z.infer<typeof ResearchBriefOutputSchema>;

export interface ResearchScopeDeps {
  /** The `research_scope` phase model (`resolveGraphModels(...).researchScope`): `withStructuredOutput` for the brief. */
  llm: any;
  /** The same phase's clients for the tool loop (`researchScopeTools`, #848): `bindTools`. */
  toolLlm: ToolCallingModel;
  emit: EmitFn;
  tracer: DataAgentTracer;
  /** The run's ontology (the chat's). */
  ontologyId: string;
  readService: Pick<BusinessOntologyReadService, 'getConcept' | 'loadLayer'>;
  slices: Pick<BusinessSlicesService, 'neighbourhood' | 'hierarchy' | 'overview' | 'summary'>;
  search: Pick<BusinessSearchService, 'search' | 'embedQuery'>;
  /** From `dataAgent.research`, read once at the start of the run. */
  limits: { maxConceptToolCalls: number; maxSubQuestions: number };
  /**
   * The stored date ranges of the time fields of the datasets the named
   * concepts map to (#962). Read in code only, for a question that asks for
   * what is recent without a date; never in a prompt of this stage, never logged.
   */
  timeRanges?: (concepts: string[]) => Promise<FieldTimeRange[]>;
}

export interface ResearchScopeInput {
  question: string;
  /** What the starting concepts are searched with: the original question of a clarification reply (#850). Default: `question`. */
  searchText?: string;
  /** What the user replied, when the message answers a clarification (#850). */
  clarificationReply?: string;
  /** The run's conversation context; reduced in code to questions, assumptions and message text. */
  conversationContext?: string;
  userPreferences?: Array<{ key: string; value: string }>;
  /** Clarification rounds already asked in this chat (as `DataAgentState.clarificationRound`). */
  clarificationRound?: number;
  /**
   * The reading the reply picked among the options of the clarification it
   * answers, matched in code (#961). The brief is written on it and the
   * outcome is never `clarification`.
   */
  chosenReading?: ResearchAlternative;
  /** How code matched `chosenReading`. */
  chosenHow?: ClarificationChoiceHow;
  /** The options the clarifications of this chain already put to the user (#961): the same readings are not asked again. */
  shownOptions?: ResearchAlternative[];
  /** The UTC date of the run (#855). */
  today?: string;
  /** "Answer now" / Stop: the run's time is up: ends exploration. The calls themselves end through the tracer (#847). */
  signal?: AbortSignal;
}

export interface ResearchClarificationQuestion {
  question: string;
  /** What the run would assume: the most likely reading. */
  assumption: string;
  /** One option per reading of the question. */
  options: ResearchAlternative[];
}

/**
 * What the scope stage hands to the research graph (#348):
 * - `brief`: continue to Locate with `brief`.
 * - `clarification`: `brief.alternatives` is filled; pause as a clarification
 *   (`clarification_requested` with `clarificationQuestions`, message status
 *   `clarification_needed`); the user's reply starts a new run.
 * - `cannot_answer`: no measure or entity concept has data; end with
 *   `cannotAnswer` (stop reason `refused`).
 * - `failed`: the business layer could not be read or the brief call failed
 *   twice; `error` says which. No invented brief.
 */
export type ResearchScopeOutcome = 'brief' | 'clarification' | 'cannot_answer' | 'failed';

export interface ResearchScopeResult {
  outcome: ResearchScopeOutcome;
  /** Stored at `metadata.research.brief`; null only when `failed`. */
  brief: ResearchBrief | null;
  cannotAnswer?: CannotAnswerArtifact;
  clarificationQuestions?: ResearchClarificationQuestion[];
  /** Caveats of the stage (exploration cut at a cap, search failed, sub-questions cut): the report lists them. */
  caveats: string[];
  /** Set when a clarification was settled without asking again (#961); stored at `metadata.research.scope.clarificationResolved`. */
  clarificationResolved?: ClarificationResolved;
  /** Code removed a period the model added to a question that names none (#962); stored at `metadata.research.scope.periodDropped`. */
  periodDropped?: true;
  error?: string;
  /** Set when no concept tool could run (#848); stored at `metadata.research.scope`. */
  toolsUnavailable?: ConceptToolsUnavailable;
  /** Every concept tool call, names and outcomes only (no search text, no description). */
  toolCalls: ConceptToolCallRecord[];
  /** Model calls the stage made (loop turns and brief attempts); count against `maxLlmCalls`. */
  llmCalls: number;
  tokensUsed: { prompt: number; completion: number; total: number };
  durationMs: number;
}

/** One concept of the layer as the brief needs it, from the read service. */
interface ConceptFacts {
  name: string;
  displayName: string;
  type: 'entity' | 'value';
  /** Value types: the entities whose attribute it is, best mapped first, then layer order. */
  owners: string[];
  domain: string | null;
  status: ConceptStatus;
  definition: string | null;
  source: 'business_model' | 'semantic_model';
}

const STATUS_RANK: Record<ConceptStatus, number> = { none: 0, partial: 1, full: 2 };

function toConceptStatus(status: MappingStatus | null): ConceptStatus | null {
  switch (status) {
    case 'mapped':
      return 'full';
    case 'partial':
    case 'conflicting':
      return 'partial';
    case 'none':
      return 'none';
    default:
      return null;
  }
}

/**
 * Facts of the layer's concepts, computed once per name with `describeConcept`
 * (status from `deriveStatus`). A value type has no status of its own: it
 * takes the best status of the attribute relationships that use it (none
 * when no mapped attribute uses it). A calculated concept counts as `partial`.
 */
export function createConceptFacts(layer: BusinessLayer): (name: string) => ConceptFacts | null {
  const byName = new Map<string, StoredConcept>(layer.concepts.map((c) => [c.name, c]));
  const cache = new Map<string, ConceptFacts | null>();
  const docs = layer.document.concepts;
  const semanticModel = layer.ontology.semanticModel ?? null;

  const valueTypeOwners = (name: string): Array<{ name: string; status: ConceptStatus }> => {
    const owners: Array<{ name: string; status: ConceptStatus }> = [];
    for (const owner of layer.concepts) {
      const rels = (owner.document.relationships ?? []).filter((r) => (r.roles ?? []).some((role) => role.concept === name));
      if (rels.length === 0 || owner.document.type === 'ValueType') continue;
      let best: ConceptStatus = 'none';
      const derived = deriveStatus(owner.document, owner.mapping, semanticModel, docs);
      for (const rel of rels) {
        const s = toConceptStatus(derived.relationships.find((r) => r.name === rel.name)?.status ?? null);
        if (s && STATUS_RANK[s] > STATUS_RANK[best]) best = s;
      }
      owners.push({ name: owner.name, status: best });
    }
    return owners.sort((a, b) => STATUS_RANK[b.status] - STATUS_RANK[a.status]);
  };

  return (name: string) => {
    if (cache.has(name)) return cache.get(name) ?? null;
    const stored = byName.get(name);
    let facts: ConceptFacts | null = null;
    if (stored) {
      const detail = describeConcept(layer, stored);
      const isValue = stored.document.type === 'ValueType';
      const owners = isValue ? valueTypeOwners(name) : [];
      const status = toConceptStatus(detail.status) ?? (isValue ? (owners[0]?.status ?? 'none') : 'partial');
      facts = {
        name: detail.name,
        displayName: detail.displayName ?? detail.name,
        type: isValue ? 'value' : 'entity',
        owners: owners.map((o) => o.name),
        domain: detail.domain,
        status,
        definition: cut(detail.document.description ?? null, BRIEF_DEFINITION_MAX_CHARS),
        source: stored.origin === 'seeded' ? 'semantic_model' : 'business_model',
      };
    }
    cache.set(name, facts);
    return facts;
  };
}

export interface FinalizeBriefContext {
  question: string;
  /** Names the starting search or a tool returned. */
  returned: ReadonlySet<string>;
  facts: (name: string) => ConceptFacts | null;
  maxSubQuestions: number;
  toolCalls: number;
  clarificationRound: number;
  /** The reading the user's reply picked (#961): alternatives are dropped. */
  chosenReading?: ResearchAlternative;
  /** Options already put to the user in this chain (#961). */
  shownOptions?: ReadonlyArray<ResearchAlternative>;
  /**
   * What period the question names (#962). Default: read from `question`
   * (`briefPeriod`), with no stored range.
   */
  period?: BriefPeriod;
}

/**
 * The period of the question, as code reads it (#962):
 * - `stated`: the question names a period: the brief's time scope is the model's.
 * - `none`: it names none: no time scope, all the data.
 * - `recency`: it asks for what is recent without a date; `month` is the last
 *   complete month the stored ranges cover, null when no range is stored.
 */
export type BriefPeriod = { kind: 'stated' } | { kind: 'none' } | { kind: 'recency'; word: string; month: CoveredMonth | null };

/**
 * What period the user stated, from two signals that fail toward `stated`: a
 * period is dropped only when both say none was stated.
 *
 * 1. Code: `questionPeriod` of the question itself; `stated` as well when the
 *    conversation or a saved preference names a window of time (a year, a
 *    month, a relative period), which a follow-up question inherits.
 * 2. The model: `periodWords` of the brief, the words of the question that
 *    state its period. Code checks the quote: it must be in the user's text
 *    (the question, the original question and reply of a clarification, the
 *    conversation, a preference), whatever the case, accents or spacing
 *    (`quotedFrom`). A quote that is not there counts as none. A quote that is
 *    there states a period unless it holds only a recency word, a time
 *    grouping or "to date" (`quoteStatesPeriod`).
 *
 * `recency` therefore needs both: code reads only a recency word, and the
 * checked quote, if any, adds nothing to it. The quote is question text: it is
 * never logged or stored.
 */
export function briefPeriod(input: {
  /** The question, and with a clarification reply the original question and the reply. */
  question: string[];
  /** The reduced conversation context and the saved preferences. */
  inherited?: string[];
  /** `periodWords` of the model's brief. */
  periodWords?: string | null;
}): { kind: 'stated' } | { kind: 'none' } | { kind: 'recency'; word: string } {
  const asked = questionPeriod(input.question.filter(Boolean).join('\n'));
  const inherited = input.inherited ?? [];
  if (asked.kind === 'stated' || inherited.some((text) => namesPeriod(text))) return { kind: 'stated' };
  const quote = input.periodWords;
  if (quotedFrom(quote, [...input.question, ...inherited]) && quoteStatesPeriod(quote)) return { kind: 'stated' };
  return asked.kind === 'recency' ? { kind: 'recency', word: asked.word! } : { kind: 'none' };
}

/**
 * Keeps a time scope only when the user stated a period (#962, `briefPeriod`).
 * Returns whether a period the model wrote was removed.
 *
 * A stated period ("last quarter", "October", "this year") is not touched: it
 * stays counted from today and is never moved to match the data (#855).
 * Reading "recent" from the dates the data covers is not such a move: the
 * question states no calendar period, and the assumption says which month was
 * used.
 */
export function applyQuestionPeriod(brief: ResearchBrief, period: BriefPeriod): boolean {
  if (period.kind === 'stated') return false;
  const kept = brief.assumptions.filter((a) => !statesWindow(a));
  const dropped = brief.timeScope !== null || kept.length !== brief.assumptions.length;
  if (period.kind === 'recency' && period.month) {
    brief.timeScope = monthScope(period.month);
    brief.periodSource = 'data';
    brief.assumptions = [...kept, recencyAssumption(period.word, period.month)];
    return dropped;
  }
  brief.timeScope = null;
  brief.periodSource = 'none';
  brief.assumptions = [...kept, period.kind === 'recency' ? recencyUnresolvedAssumption(period.word) : NO_PERIOD_ASSUMPTION];
  return dropped;
}

export interface FinalizedBrief {
  brief: ResearchBrief;
  outcome: Exclude<ResearchScopeOutcome, 'failed'>;
  cannotAnswer?: CannotAnswerArtifact;
  clarificationQuestions?: ResearchClarificationQuestion[];
  /** `repeated` when the readings were already shown and the first was used (#961). */
  clarificationResolved?: 'repeated';
  /** A period the model added to a question that names none was removed (#962). */
  periodDropped?: true;
  caveats: string[];
}

const uniq = <T>(values: T[]): T[] => [...new Set(values)];

/** The checks of the brief, in code, no model call (section 2, stage 1). Pure. */
export function finalizeBrief(raw: ResearchBriefOutput, ctx: FinalizeBriefContext): FinalizedBrief {
  const caveats: string[] = [];
  const dropped = { concepts: 0, subQuestions: 0 };
  const known = (name: string) => ctx.returned.has(name) && ctx.facts(name) !== null;
  const droppedNames = new Set<string>();

  // Concepts: keep only those the starting search or a tool returned; facts from the read service.
  const concepts: ResearchBriefConcept[] = [];
  const blockingRaw: string[] = [];
  for (const c of raw.concepts ?? []) {
    const name = (c.name ?? '').trim();
    if (!name || concepts.some((k) => k.name === name) || droppedNames.has(name)) continue;
    if (c.role === 'measure' || c.role === 'entity') blockingRaw.push(name);
    if (!known(name)) {
      dropped.concepts += 1;
      droppedNames.add(name);
      continue;
    }
    const f = ctx.facts(name)!;
    concepts.push({ name, displayName: f.displayName, role: c.role, status: f.status, definition: f.definition, source: f.source });
  }
  const addConcept = (name: string, role: ResearchConceptRole) => {
    if (concepts.some((k) => k.name === name)) return;
    const f = ctx.facts(name)!;
    concepts.push({ name, displayName: f.displayName, role, status: f.status, definition: f.definition, source: f.source });
  };

  // noData: model names that exist and have status none, plus every kept concept with status none.
  const noData: string[] = [];
  for (const n of raw.noData ?? []) {
    const name = (n ?? '').trim();
    if (!name || noData.includes(name)) continue;
    if (!known(name)) {
      if (!droppedNames.has(name)) {
        dropped.concepts += 1;
        droppedNames.add(name);
      }
      continue;
    }
    if (ctx.facts(name)!.status === 'none') {
      noData.push(name);
      addConcept(name, ctx.facts(name)!.type === 'value' ? 'attribute' : 'entity');
    }
  }
  for (const c of concepts) if (c.status === 'none' && !noData.includes(c.name)) noData.push(c.name);

  // Sub-questions: drop those naming an unreturned concept; a none concept is never a sub-question's data.
  const idMap = new Map<string, string>();
  let subQuestions: ResearchSubQuestion[] = [];
  for (const sq of raw.subQuestions ?? []) {
    const names = uniq((sq.concepts ?? []).map((n) => (n ?? '').trim()).filter(Boolean));
    if (names.some((n) => !known(n))) {
      dropped.subQuestions += 1;
      continue;
    }
    const withData = names.filter((n) => ctx.facts(n)!.status !== 'none');
    if (names.length > 0 && withData.length === 0) continue; // only noData concepts: listed in noData, not run
    for (const n of withData) addConcept(n, ctx.facts(n)!.type === 'value' ? 'attribute' : 'entity');
    const id = `sq${subQuestions.length + 1}`;
    const dependsOn = uniq((sq.dependsOn ?? []).map((d) => idMap.get(d)).filter((d): d is string => !!d));
    if (sq.id) idMap.set(sq.id, id);
    subQuestions.push({ id, text: sq.text, purpose: sq.purpose, dependsOn, concepts: withData });
  }
  if (subQuestions.length > ctx.maxSubQuestions) {
    caveats.push(
      `The plan had ${subQuestions.length} sub-questions; only the first ${ctx.maxSubQuestions} are kept (maxSubQuestions).`,
    );
    subQuestions = subQuestions.slice(0, ctx.maxSubQuestions);
  }

  const assumptions = (raw.assumptions ?? []).filter((a) => typeof a === 'string' && a.trim());
  const brief: ResearchBrief = {
    interpretation: raw.interpretation?.trim() || ctx.question,
    concepts,
    population: raw.population ?? null,
    timeScope: placeholderToNull(raw.timeScope),
    subQuestions,
    noData,
    assumptions,
    dropped,
    toolCalls: ctx.toolCalls,
  };
  // #962: a time scope only when the question names a period
  const asked = briefPeriod({ question: [ctx.question], periodWords: raw.periodWords ?? null });
  const periodDropped = applyQuestionPeriod(brief, ctx.period ?? (asked.kind === 'recency' ? { ...asked, month: null } : asked));
  const period = periodDropped ? { periodDropped: true as const } : {};

  // Refusal: every measure or entity concept is none or missing (as concept coverage does).
  const blockingKept = concepts.filter((c) => c.role === 'measure' || c.role === 'entity');
  const blockingWithData = blockingKept.filter((c) => c.status !== 'none');
  const anyWithData = concepts.some((c) => c.status !== 'none');
  const refuse = blockingWithData.length === 0 && (blockingRaw.length > 0 || !anyWithData);
  if (refuse) {
    const none = (blockingRaw.length > 0 ? blockingKept : concepts).filter((c) => c.status === 'none');
    const missing = blockingRaw.filter((n) => droppedNames.has(n));
    const refusalConcepts: CannotAnswerConcept[] = none.map((c) => ({
      name: c.name,
      displayName: c.displayName,
      definition: c.definition ? cut(c.definition.replace(/\s+/g, ' '), MAX_DEFINITION_CHARS) : null,
    }));
    const allNoData = missing.length === 0 && none.length > 0;
    const missingConcepts = [...none.map((c) => c.displayName), ...missing];
    const cannotAnswer: CannotAnswerArtifact = {
      reason: allNoData ? NO_DATA_YET : NO_MATCHING_DATA,
      detail: allNoData
        ? refusalConcepts.map(noDataYetSentence).join(' ')
        : missingConcepts.length
          ? `The ontology has no data for: ${missingConcepts.join(', ')}`
          : 'No concept of the business model matches the question.',
      missingConcepts,
      ...(refusalConcepts.length ? { concepts: refusalConcepts } : {}),
    };
    return { brief, outcome: 'cannot_answer', cannotAnswer, ...period, caveats };
  }

  if (brief.subQuestions.length === 0) {
    brief.subQuestions = [
      {
        id: 'sq1',
        text: ctx.question,
        purpose: 'Answer the question as asked',
        dependsOn: [],
        concepts: concepts.filter((c) => c.status !== 'none').map((c) => c.name),
      },
    ];
  }

  // Only value types: add the entities they belong to, so Locate has a mapping to follow (#851)
  if (concepts.every((c) => ctx.facts(c.name)!.type === 'value')) {
    for (const c of concepts.filter((k) => k.status !== 'none')) {
      const { owners } = ctx.facts(c.name)!;
      const owner = owners.find((o) => ctx.returned.has(o)) ?? owners[0];
      if (owner && ctx.facts(owner)!.status !== 'none') addConcept(owner, 'entity');
    }
  }

  // Alternatives: two or more readings pause the run as a clarification, once (#961).
  const alternatives = (raw.alternatives ?? [])
    .filter((a) => a?.label?.trim() && a?.interpretation?.trim())
    .map((a) => ({ label: a.label.trim(), interpretation: a.interpretation.trim() }));
  const readAs = (interpretation: string) => {
    const line = `Read as: ${interpretation}`;
    if (!brief.assumptions.includes(line)) brief.assumptions = [...brief.assumptions, line];
  };
  if (ctx.chosenReading) {
    // The user chose: whatever alternatives the model still returns are dropped.
    readAs(ctx.chosenReading.interpretation);
  } else if (alternatives.length >= 2) {
    if (ctx.clarificationRound >= MAX_CLARIFICATION_ROUNDS) {
      // Round-limit backstop (as Standard mode): continue on the most likely reading.
      readAs(alternatives[0].interpretation);
    } else if (sameOptionsAsShown(alternatives, ctx.shownOptions ?? [])) {
      // A free reply, then the readings already shown: not asked again.
      readAs(alternatives[0].interpretation);
      caveats.push(REPEATED_READINGS_CAVEAT);
      return { brief, outcome: 'brief', clarificationResolved: 'repeated', ...period, caveats };
    } else {
      brief.alternatives = alternatives;
      return {
        brief,
        outcome: 'clarification',
        clarificationQuestions: [
          { question: CLARIFICATION_QUESTION, assumption: brief.alternatives[0].interpretation, options: brief.alternatives },
        ],
        ...period,
        caveats,
      };
    }
  }

  return { brief, outcome: 'brief', ...period, caveats };
}

/** A trace's tool calls without their arguments (search text never reaches the trace). */
function namesOnly(response: any): { content: string; toolCalls?: any[]; raw?: any } {
  return {
    content: extractTextContent(response?.content),
    toolCalls: (response?.tool_calls ?? []).map((tc: any) => ({ name: tc.name, args: {} })),
    raw: response,
  };
}

function toolCallTraceEntry(record: ConceptToolCallRecord): { name: string; args: Record<string, unknown> } {
  return {
    name: record.tool,
    args: {
      outcome: record.outcome,
      concepts: record.concepts,
      truncated: record.truncated,
      used: record.used,
      max: record.max,
      durationMs: record.durationMs,
    },
  };
}

/**
 * The brief of a run that a cap or "Answer now" stopped before the model wrote
 * one (#847): the question as asked, which then does not run. The report says
 * what stopped the run and that the question was not answered.
 */
function unplannedBrief(question: string, toolCalls: number): ResearchBrief {
  return {
    interpretation: question,
    concepts: [],
    population: null,
    timeScope: null,
    subQuestions: [{ id: 'sq1', text: question, purpose: 'Answer the question as asked', dependsOn: [], concepts: [] }],
    noData: [],
    assumptions: [],
    dropped: { concepts: 0, subQuestions: 0 },
    toolCalls,
  };
}

/** Build the scope stage of one research run. */
export function createResearchScopeNode(deps: ResearchScopeDeps) {
  const { llm, toolLlm, emit, tracer, ontologyId, readService, slices, search, limits } = deps;

  return async (input: ResearchScopeInput): Promise<ResearchScopeResult> => {
    const startedAt = Date.now();
    let tokensUsed = { prompt: 0, completion: 0, total: 0 };
    let llmCalls = 0;
    let toolsFallback = false;
    let toolsUnavailable: ConceptToolsUnavailable | undefined;
    const caveats: string[] = [];
    const conceptToolsUnavailable = (code: ConceptToolsUnavailable['code']) => {
      toolsUnavailable = { code };
      caveats.push(
        `The business concepts could not be explored (code: ${code}); the brief was written from the starting concepts only.`,
      );
    };
    const records: ConceptToolCallRecord[] = [];
    const budget = createConceptToolBudget(limits.maxConceptToolCalls);

    emit({ type: 'phase_start', phase: 'research_scope', description: 'Scoping the question on the business ontology' });

    const finish = (result: Omit<ResearchScopeResult, 'toolCalls' | 'llmCalls' | 'tokensUsed' | 'durationMs' | 'caveats'> & { caveats?: string[] }): ResearchScopeResult => {
      const full: ResearchScopeResult = {
        ...result,
        ...(result.brief && toolsFallback ? { brief: { ...result.brief, toolsFallback: 'no_reasoning' as const } } : {}),
        ...(toolsUnavailable ? { toolsUnavailable } : {}),
        // The reply settled the reading, whatever the stage then did (#961)
        ...(input.chosenReading && input.chosenHow ? { clarificationResolved: input.chosenHow } : {}),
        caveats: [...caveats, ...(result.caveats ?? [])],
        toolCalls: records,
        llmCalls,
        tokensUsed,
        durationMs: Date.now() - startedAt,
      };
      if (full.brief) emit({ type: 'research_brief', brief: full.brief });
      emit({ type: 'token_update', phase: 'research_scope', tokensUsed });
      emit({ type: 'phase_complete', phase: 'research_scope' });
      logger.log(
        `Research scope ontology=${ontologyId} outcome=${full.outcome} toolCalls=${budget.used}/${budget.max} ` +
          (toolsUnavailable ? `toolsUnavailable=${toolsUnavailable.code} ` : '') +
          (full.clarificationResolved ? `clarificationResolved=${full.clarificationResolved} ` : '') +
          (full.periodDropped ? 'periodDropped=true ' : '') +
          (full.brief?.periodSource ? `periodSource=${full.brief.periodSource} ` : '') +
          `llmCalls=${llmCalls} concepts=${full.brief?.concepts.length ?? 0} subQuestions=${full.brief?.subQuestions.length ?? 0} ` +
          `dropped=${full.brief?.dropped.concepts ?? 0}/${full.brief?.dropped.subQuestions ?? 0} durationMs=${full.durationMs}`,
      );
      return full;
    };

    // The business layer, read once: statuses, definitions and the existence check.
    let layer: BusinessLayer;
    try {
      layer = await readService.loadLayer(ontologyId, { withSemanticModel: true });
    } catch (error) {
      logger.warn(`Research scope could not read the business layer of ontology ${ontologyId} (${error instanceof Error ? error.constructor.name : 'error'})`);
      return finish({ outcome: 'failed', brief: null, error: 'business_layer_unavailable' });
    }
    if (layer.concepts.length === 0) {
      return finish({
        outcome: 'cannot_answer',
        brief: null,
        cannotAnswer: { reason: NO_MATCHING_DATA, detail: 'The business model of this ontology has no concepts yet.', missingConcepts: [] },
      });
    }
    const facts = createConceptFacts(layer);
    const returned = new Set<string>();

    // Business model summary: domains with counts, no concept list.
    let summary: ScopeModelSummary | null = null;
    try {
      const s = await slices.summary(ontologyId);
      summary = { concepts: s.concepts, valueTypes: s.valueTypes, domains: s.domains.map((d) => ({ name: d.name, concepts: d.concepts })) };
    } catch {
      caveats.push('The business model summary could not be read for scoping.');
    }

    // 0. Code proposes: starting entities from two business searches, with the attributes the question matched (#851).
    const startingConcepts: ScopeStartingConcept[] = [];
    const q = (input.searchText ?? input.question).trim().slice(0, SEARCH_MAX_CHARS);
    if (q.length >= SEARCH_MIN_CHARS) {
      try {
        const embedding = await search.embedQuery(ontologyId, q);
        const [entityHits, valueHits] = await Promise.all([
          search.search(ontologyId, { q, types: ['concept'], conceptKind: 'entity', limit: STARTING_ENTITY_HITS }, embedding),
          search.search(ontologyId, { q, types: ['concept'], conceptKind: 'value', limit: STARTING_VALUE_HITS }, embedding),
        ]);
        const startWith = (name: string): ScopeStartingConcept | null => {
          const listed = startingConcepts.find((s) => s.name === name);
          if (listed) return listed;
          const f = facts(name);
          if (f?.type !== 'entity' || startingConcepts.length >= MAX_STARTING_CONCEPTS) return null;
          returned.add(f.name);
          const added: ScopeStartingConcept = {
            name: f.name,
            displayName: f.displayName !== f.name ? f.displayName : null,
            domain: f.domain,
            status: f.status,
            definition: cut(f.definition, STARTING_DEFINITION_MAX_CHARS),
            attributes: [],
          };
          startingConcepts.push(added);
          return added;
        };
        for (const hit of entityHits.results) startWith(hit.key);
        for (const hit of valueHits.results) {
          const value = facts(hit.key);
          // A value type no entity uses has no data and no place in the list.
          const owner = value?.owners.find((o) => startingConcepts.some((s) => s.name === o)) ?? value?.owners[0];
          const entity = owner ? startWith(owner) : null;
          if (!value || !entity || entity.attributes.length >= MAX_MATCHED_ATTRIBUTES) continue;
          returned.add(value.name);
          entity.attributes.push({ name: value.name, status: value.status });
        }
      } catch (error) {
        caveats.push('The business search for starting concepts failed; scope relied on the concept tools.');
        logger.warn(`Research scope starting search failed for ontology ${ontologyId} (${error instanceof Error ? error.constructor.name : 'error'})`);
      }
    }

    const promptInput: ScopePromptInput = {
      summary,
      startingConcepts,
      conversation: scopeConversationContext(input.conversationContext),
      ...(input.clarificationReply ? { clarificationReply: input.clarificationReply } : {}),
      ...(input.chosenReading ? { chosenReading: input.chosenReading } : {}),
      preferences: (input.userPreferences ?? []).map((p) => ({ key: p.key, value: p.value })),
      maxConceptToolCalls: budget.max,
      maxSubQuestions: limits.maxSubQuestions,
      ...(input.today ? { today: input.today } : {}),
    };

    // 1. The model expands: bounded tool loop.
    const toolResults: string[] = [];
    let pending: ConceptToolCallRecord[] = [];
    const tools: StructuredToolInterface[] = createConceptTools({
      ontologyId,
      readService,
      slices,
      search,
      budget,
      onToolCall: (record) => {
        records.push(record);
        pending.push(record);
        for (const name of record.concepts) returned.add(name);
        // DA5.1: the tool, the concept looked at (never a search text), counts; no definition, sentence, dataset or SQL
        if (typeof tracer?.emitActivity === 'function') {
          tracer.emitActivity('research_scope', 'concept_lookup', {
            tool: record.tool,
            ...(record.tool !== 'search_concepts' && record.concepts[0] ? { concept: record.concepts[0] } : {}),
            results: record.concepts.length,
            used: record.used,
            limit: record.max,
          });
        }
      },
    });
    const toolsByName = new Map(tools.map((t) => [t.name, t]));

    if (budget.max > 0 && typeof toolLlm.model?.bindTools !== 'function') {
      conceptToolsUnavailable('tools_not_supported');
    } else if (budget.max > 0) {
      let bound = toolLlm.model.bindTools!(tools);
      let retriedWithoutReasoning = false;
      const messages: BaseMessage[] = [
        new SystemMessage(buildResearchScopePrompt(promptInput)),
        new HumanMessage(input.question),
      ];
      let turns = 0;
      let explorationCut = false;
      while (turns < MAX_SCOPE_MODEL_TURNS) {
        if (input.signal?.aborted) break;
        if (budget.used >= budget.max) {
          explorationCut = true;
          break;
        }
        turns += 1;
        let response: AIMessage;
        let turnTrace: { toolCalls?: Array<{ name: string; args: Record<string, unknown> }> };
        try {
          const traced = await tracer.trace<AIMessage>(
            {
              phase: 'research_scope',
              purpose: 'research_scope',
              structuredOutput: false,
              ...(retriedWithoutReasoning ? { reasoningEffort: 'none' } : {}),
            },
            messages,
            (options) => bound.invoke(messages, options) as Promise<AIMessage>,
            namesOnly,
          );
          response = traced.response;
          turnTrace = traced.trace;
        } catch (error) {
          llmCalls += 1;
          // A model call past its time limit fails the run (DA5.1)
          if (isLlmTimeoutError(error)) throw error;
          // The run's time, a cap or "Answer now" ended it (#847): the brief call below ends the same way
          if (error instanceof ResearchBudgetStopError) break;
          // Tools refused together with the reasoning effort: once per run, the loop starts again without one (#848)
          if (turns === 1 && !retriedWithoutReasoning && toolLlm.withoutReasoning?.bindTools && isToolCallShapeError(error)) {
            retriedWithoutReasoning = true;
            bound = toolLlm.withoutReasoning.bindTools(tools);
            turns = 0;
            continue;
          }
          if (budget.used === 0) {
            const notSupported = turns === 1 && (retriedWithoutReasoning || isToolCallShapeError(error));
            conceptToolsUnavailable(notSupported ? 'tools_not_supported' : 'model_error');
          } else {
            caveats.push('Concept exploration stopped after a model error (code: model_error); the brief was written with what was found.');
          }
          logger.warn(`Research scope tool loop call failed for ontology ${ontologyId} (${error instanceof Error ? error.constructor.name : 'error'})`);
          break;
        }
        llmCalls += 1;
        if (retriedWithoutReasoning && !toolsFallback) {
          toolsFallback = true;
          caveats.push('The model does not accept tools together with reasoning; the business concepts were explored without reasoning.');
        }
        tokensUsed = mergeTokenUsage(tokensUsed, extractTokenUsage(response));
        const calls = response.tool_calls ?? [];
        if (calls.length === 0) break;
        messages.push(response);

        const traceEntries: Array<{ name: string; args: Record<string, unknown> }> = [];
        for (const [i, call] of calls.entries()) {
          const callId = call.id ?? `scope_call_${turns}_${i}`;
          emit({ type: 'tool_start', phase: 'research_scope', name: call.name, args: {} });
          const tool = toolsByName.get(call.name);
          let text: string;
          pending = [];
          if (!tool) {
            text = `unknown tool ${call.name}; use search_concepts, get_concept, concept_neighbourhood or concept_hierarchy`;
            traceEntries.push({ name: call.name, args: { outcome: 'unknown_tool' } });
            emit({ type: 'tool_end', phase: 'research_scope', name: call.name, outcome: 'unknown_tool', result: 'unknown tool' });
          } else {
            try {
              text = String(await tool.invoke(call.args ?? {}));
            } catch {
              // Refused by the tool's schema: does not count. The error text could echo input, so it is not passed on.
              text = `invalid input for ${call.name}; check the argument limits in the tool description`;
            }
            const record = pending.shift();
            if (record) {
              traceEntries.push(toolCallTraceEntry(record));
              if (record.outcome === 'ok') toolResults.push(text);
              if (record.outcome === 'limit_reached') explorationCut = true;
              emit({
                type: 'tool_end',
                phase: 'research_scope',
                name: call.name,
                outcome: record.outcome,
                result: `${record.concepts.length} concepts`,
              });
            } else {
              traceEntries.push({ name: call.name, args: { outcome: 'invalid_input' } });
              emit({ type: 'tool_end', phase: 'research_scope', name: call.name, outcome: 'invalid_input', result: 'invalid input' });
            }
          }
          messages.push(new ToolMessage({ content: text, tool_call_id: callId, name: call.name }));
        }
        // The turn's trace records the calls by name with outcome and concept names, never their arguments.
        turnTrace.toolCalls = traceEntries;
        if (turns >= MAX_SCOPE_MODEL_TURNS) explorationCut = true;
      }
      if (explorationCut) {
        caveats.push(
          budget.used >= budget.max
            ? `Concept exploration was cut at the cap (maxConceptToolCalls = ${budget.max}).`
            : `Concept exploration was cut at ${MAX_SCOPE_MODEL_TURNS} model turns.`,
        );
      }
    }

    // 2. One structured call writes the brief.
    const briefMessages: BaseMessage[] = [
      new SystemMessage(buildResearchBriefPrompt(promptInput)),
      new HumanMessage(buildResearchBriefUserMessage(input.question, toolResults)),
    ];
    const structured = llm.withStructuredOutput(ResearchBriefOutputSchema, { name: 'write_research_brief', includeRaw: true });
    let raw: ResearchBriefOutput | null = null;
    let lastFailure = 'structured output produced no brief';
    let stopped = false;
    for (let attempt = 1; attempt <= MAX_BRIEF_ATTEMPTS && !raw; attempt++) {
      if (attempt > 1) emitInvalidOutputRetry(tracer, 'research_scope', attempt, MAX_BRIEF_ATTEMPTS);
      try {
        const { response } = await traceStructured<any>(tracer, 
          { phase: 'research_scope', purpose: attempt === 1 ? 'research_brief' : 'research_brief_retry', structuredOutput: true },
          briefMessages,
          structured,
        );
        llmCalls += 1;
        tokensUsed = mergeTokenUsage(tokensUsed, extractTokenUsage(response?.raw));
        const parsed = ResearchBriefOutputSchema.safeParse(response?.parsed);
        if (parsed.success) raw = parsed.data;
        else lastFailure = 'structured output produced no valid brief';
      } catch (error) {
        llmCalls += 1;
        // A model call past its time limit fails the run (DA5.1)
        if (isLlmTimeoutError(error)) throw error;
        lastFailure = error instanceof Error ? error.constructor.name : 'error';
        stopped = error instanceof ResearchBudgetStopError;
        if (endsNodeRetries(error)) break;
      }
    }
    if (!raw && stopped) {
      return finish({ outcome: 'brief', brief: unplannedBrief(input.question, budget.used), caveats: [STOPPED_BEFORE_PLAN_CAVEAT] });
    }
    if (!raw) {
      return finish({ outcome: 'failed', brief: null, error: `Research scope failed: ${lastFailure}` });
    }

    // 3. Code checks the brief.
    // #962: what period the user stated, by code and by the model's checked quote; "recent" is read from the stored ranges, in code
    const asked = briefPeriod({
      question: [input.question, input.searchText ?? '', input.clarificationReply ?? ''],
      inherited: [promptInput.conversation, ...promptInput.preferences.flatMap((p) => [p.key, p.value])],
      periodWords: raw.periodWords ?? null,
    });
    let period: BriefPeriod = asked.kind === 'recency' ? { ...asked, month: null } : asked;
    if (asked.kind === 'recency' && deps.timeRanges) {
      const named = (roles: string[]) => uniq((raw!.concepts ?? []).filter((c) => roles.includes(c.role)).map((c) => (c.name ?? '').trim()).filter((n) => returned.has(n)));
      try {
        // The dates of what is measured say what "recent" is; else those of every concept of the brief
        let ranges = await deps.timeRanges(named(['measure']));
        if (ranges.length === 0) ranges = await deps.timeRanges(named(['measure', 'entity', 'attribute', 'filter']));
        period = { ...asked, month: lastCompleteMonth(ranges, input.today ?? utcDay()) };
      } catch (error) {
        // Ids and the error class only: the ranges are warehouse values
        logger.warn(`Research scope could not read the stored date ranges of ontology ${ontologyId} (${error instanceof Error ? error.constructor.name : 'error'})`);
      }
    }
    const finalized = finalizeBrief(raw, {
      period,
      question: input.question,
      returned,
      facts,
      maxSubQuestions: limits.maxSubQuestions,
      toolCalls: budget.used,
      clarificationRound: input.clarificationRound ?? 0,
      ...(input.chosenReading ? { chosenReading: input.chosenReading } : {}),
      ...(input.shownOptions?.length ? { shownOptions: input.shownOptions } : {}),
    });
    return finish({
      outcome: finalized.outcome,
      ...(finalized.clarificationResolved ? { clarificationResolved: finalized.clarificationResolved } : {}),
      ...(finalized.periodDropped ? { periodDropped: true as const } : {}),
      brief: finalized.brief,
      ...(finalized.cannotAnswer ? { cannotAnswer: finalized.cannotAnswer } : {}),
      ...(finalized.clarificationQuestions ? { clarificationQuestions: finalized.clarificationQuestions } : {}),
      caveats: finalized.caveats,
    });
  };
}
