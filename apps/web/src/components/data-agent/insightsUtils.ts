import type { CombineLinkCounts, StepSourceFields } from '../../types';
import { JOINED_IN_KNECTA } from './answerSources';
import type {
  DataAgentStreamEvent,
  OntologyGraph as OntologyGraphType,
  GraphNode,
  GraphEdge,
  ExecutedQuery,
  ExecutedQueryKind,
  ExecutedQueryOrigin,
} from '../../types';

// Phase configuration
export const PHASE_ORDER = [
  // Fast path entry (DA2.13): routes the question; writes the SQL on the simple tier
  'router',
  'planner',
  'grounding',
  // Replaced by grounding (DA2.7); kept so stored messages still render
  'navigator',
  // Simple tier checks (DA2.13): join, column and fan-out checks, dry run, one repair
  'validate',
  'sql_builder',
  'executor',
  'verifier',
  'explainer',
] as const;

/** Phases that no longer run; shown only when a stored or streamed run has them. */
export const LEGACY_PHASES: ReadonlySet<string> = new Set(['navigator']);

/** Fast path phases (DA2.13): shown only when the run used them. */
export const FAST_PATH_PHASES: ReadonlySet<string> = new Set(['router', 'validate']);

/** Analytical tier phases: a simple-tier answer (DA2.13) skips them, so they are hidden unless they ran. */
export const ANALYTICAL_PHASES: ReadonlySet<string> = new Set(['planner', 'grounding', 'sql_builder']);

/**
 * Phases to show for a run: legacy and fast path phases only when they ran,
 * and, once the router ran, analytical phases only when they ran.
 */
export function visiblePhaseDetails<T extends { phase: string; status: string }>(details: T[]): T[] {
  const routerRan = details.some((d) => d.phase === 'router' && d.status !== 'pending');
  return details.filter((d) => {
    if (d.status !== 'pending') return true;
    if (LEGACY_PHASES.has(d.phase) || FAST_PATH_PHASES.has(d.phase)) return false;
    return !(routerRan && ANALYTICAL_PHASES.has(d.phase));
  });
}

/** How the fast path routed a message (DA2.13); absent on older messages. */
export interface RoutingData {
  fastPath: boolean;
  route: 'conversational' | 'clarify' | 'simple' | 'analytical' | 'information' | 'write_request' | null;
  tier: 'conversational' | 'clarify' | 'simple' | 'analytical' | 'information' | 'write_request';
  escalated: boolean;
  escalationReason?: string | null;
  repairs: number;
  violations?: string[];
  fanOut?: string;
  /** Question concepts the ontology has no match for (DA3.3); absent on older messages. */
  conceptCoverage?: {
    checked: boolean;
    missing: string[];
    /** Counts of the check (#852); absent when zero or on older messages. */
    unresolved?: number;
    unresolvedFilters?: number;
    reclassified?: number;
    /** The second look for the missing concepts; absent when there was none. */
    retried?: { phrases: number; recovered: number; failed?: true };
  };
}

/** Routing from the router and validate artifacts (live) or message metadata (history). */
export function extractRouting(
  streamEvents: DataAgentStreamEvent[],
  metadata: any,
  isLive: boolean,
): RoutingData | null {
  if (!isLive) return (metadata?.routing as RoutingData | undefined) ?? null;
  let routing: RoutingData | null = null;
  for (const e of streamEvents) {
    if (e.type !== 'phase_artifact' || (e.phase !== 'router' && e.phase !== 'validate')) continue;
    const r = (e.artifact as any)?.routing;
    if (r) routing = r as RoutingData;
  }
  return routing;
}

/** Why the question was escalated: a sentence for a known code, else the text the API stored. */
export function describeEscalationReason(reason: string): string {
  return reason === 'coverage_retry' ? 'Data the question needs was found on a second search of the ontology.' : reason;
}

/** One-line description of a routing, for the Insights panel. */
export function describeRouting(routing: RoutingData): string {
  const tierLabel: Record<RoutingData['tier'], string> = {
    conversational: 'Conversational',
    clarify: 'Clarification',
    simple: 'Simple (one query)',
    analytical: 'Analytical (multi-step)',
    information: 'Information (no query)',
    write_request: 'Request to change data (refused)',
  };
  if (routing.tier === 'information') {
    // Answered from the context pack's definitions (DA3.6); no SQL ran
    if (!routing.fastPath) return `${tierLabel.information} · fast path off`;
    return routing.route && routing.route !== 'information'
      ? `${tierLabel.information} · decided by the Planner`
      : tierLabel.information;
  }
  if (!routing.fastPath) return `${tierLabel[routing.tier]} · fast path off`;
  if (routing.escalated) {
    return routing.route
      ? `Escalated from ${routing.route} to analytical`
      : 'Analytical (router unavailable)';
  }
  return routing.repairs > 0 ? `${tierLabel[routing.tier]} · repaired once` : tierLabel[routing.tier];
}

export const PHASE_LABELS: Record<string, string> = {
  router: 'Router',
  validate: 'Validate',
  planner: 'Planner',
  grounding: 'Grounding',
  navigator: 'Navigator',
  sql_builder: 'SQL Builder',
  executor: 'Executor',
  verifier: 'Verifier',
  explainer: 'Explainer',
};

// Types
export interface PlanData {
  complexity: string;
  intent: string;
  steps: Array<{
    id: number;
    description: string;
    strategy: string;
    datasets?: string[];
  } & StepSourceFields>;
}

export interface StepStatus {
  stepId: number;
  description: string;
  strategy: string;
  status: 'pending' | 'running' | 'complete' | 'failed';
  resultSummary?: string;
}

export interface PhaseDetail {
  phase: string;
  label: string;
  status: 'pending' | 'active' | 'complete';
  toolCalls: Array<{
    name: string;
    result?: string;
    isComplete: boolean;
  }>;
}

/**
 * Extract plan from either live stream events or message metadata
 */
export function extractPlan(
  streamEvents: DataAgentStreamEvent[],
  metadata: any,
  isLive: boolean
): PlanData | null {
  if (isLive) {
    // The Planner's plan (analytical tier, also after an escalation), else the
    // plan the router synthesized for a simple or conversational answer (DA2.13)
    const plannerArtifact = streamEvents.find(
      (e) => e.type === 'phase_artifact' && e.phase === 'planner'
    );
    if (plannerArtifact?.artifact) return plannerArtifact.artifact as unknown as PlanData;
    const routerPlan = streamEvents.find(
      (e) => e.type === 'phase_artifact' && e.phase === 'router' && (e.artifact as any)?.plan,
    );
    return routerPlan ? ((routerPlan.artifact as any).plan as PlanData) : null;
  } else {
    return metadata?.plan || null;
  }
}

/**
 * Extract step statuses from plan + stream events or metadata
 */
export function extractStepStatuses(
  plan: PlanData | null,
  streamEvents: DataAgentStreamEvent[],
  metadata: any,
  isLive: boolean
): StepStatus[] {
  if (!plan) return [];

  if (isLive) {
    return plan.steps.map((step) => {
      const stepStarted = streamEvents.some(
        (e) => e.type === 'step_start' && e.stepId === step.id
      );
      const stepComplete = streamEvents.find(
        (e) => e.type === 'step_complete' && e.stepId === step.id
      );

      let status: StepStatus['status'] = 'pending';
      let resultSummary: string | undefined;

      if (stepComplete) {
        status = 'complete';
        // Extract result summary from step_complete event if available
        if (stepComplete.artifact) {
          const result = stepComplete.artifact as any;
          if (result.sqlResult?.rowCount !== undefined) {
            resultSummary = `${result.sqlResult.rowCount} rows`;
          }
        }
      } else if (stepStarted) {
        status = 'running';
      }

      return {
        stepId: step.id,
        description: step.description,
        strategy: step.strategy,
        status,
        resultSummary,
      };
    });
  } else {
    // History mode: use metadata.stepResults
    const stepResults = metadata?.stepResults || [];
    return plan.steps.map((step) => {
      const stepResult = stepResults.find((r: any) => r.stepId === step.id);

      let status: StepStatus['status'] = 'complete';
      let resultSummary: string | undefined;

      if (stepResult) {
        if (stepResult.error) {
          status = 'failed';
          resultSummary = stepResult.error;
        } else if (stepResult.sqlResult?.rowCount !== undefined) {
          resultSummary = `${stepResult.sqlResult.rowCount} rows`;
          if (stepResult.combine) resultSummary += ` · ${JOINED_IN_KNECTA} from ${stepResult.combine.inputs.length} connections`;
        } else if (stepResult.pythonResult) {
          resultSummary = 'Python complete';
        }
      }

      return {
        stepId: step.id,
        description: step.description,
        strategy: step.strategy,
        status,
        resultSummary,
      };
    });
  }
}

/**
 * Extract phase details with tool calls from stream events or metadata
 */
export function extractPhaseDetails(
  streamEvents: DataAgentStreamEvent[],
  metadata: any,
  isLive: boolean
): PhaseDetail[] {
  if (isLive) {
    // Build phase details from stream events
    const phaseMap = new Map<string, PhaseDetail>();

    // Initialize all phases as pending
    PHASE_ORDER.forEach((phase) => {
      phaseMap.set(phase, {
        phase,
        label: PHASE_LABELS[phase] || phase,
        status: 'pending',
        toolCalls: [],
      });
    });

    // Update statuses from events
    streamEvents.forEach((event) => {
      if (event.type === 'phase_start' && event.phase) {
        const detail = phaseMap.get(event.phase);
        if (detail) {
          detail.status = 'active';
        }
      } else if (event.type === 'phase_complete' && event.phase) {
        const detail = phaseMap.get(event.phase);
        if (detail) {
          detail.status = 'complete';
        }
      } else if (event.type === 'tool_start' && event.phase) {
        const detail = phaseMap.get(event.phase);
        if (detail && event.name) {
          detail.toolCalls.push({
            name: event.name,
            isComplete: false,
          });
        }
      } else if (event.type === 'tool_end' && event.phase) {
        const detail = phaseMap.get(event.phase);
        if (detail && event.name) {
          const toolCall = detail.toolCalls.find((tc) => tc.name === event.name && !tc.isComplete);
          if (toolCall) {
            toolCall.isComplete = true;
            toolCall.result = event.result ? JSON.stringify(event.result) : undefined;
          }
        }
      }
    });

    return visiblePhaseDetails(Array.from(phaseMap.values()));
  } else {
    // History mode: group toolCalls by phase
    const toolCalls = metadata?.toolCalls || [];
    const phaseMap = new Map<string, PhaseDetail>();

    // Initialize all phases as pending
    PHASE_ORDER.forEach((phase) => {
      phaseMap.set(phase, {
        phase,
        label: PHASE_LABELS[phase] || phase,
        status: 'pending',
        toolCalls: [],
      });
    });

    // Group tool calls by phase
    toolCalls.forEach((tc: any) => {
      const phase = tc.phase;
      if (phase) {
        const detail = phaseMap.get(phase);
        if (detail) {
          detail.status = 'complete'; // If there are tool calls, phase is complete
          detail.toolCalls.push({
            name: tc.name,
            result: tc.result ? JSON.stringify(tc.result) : undefined,
            isComplete: true,
          });
        }
      }
    });

    return Array.from(phaseMap.values());
  }
}

/**
 * Format duration in milliseconds as m:ss
 */
export function formatDuration(ms: number): string {
  const totalSeconds = Math.floor(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${seconds.toString().padStart(2, '0')}`;
}

/**
 * Extract cumulative token usage from live stream events.
 * Sums up all token_update events emitted by agent phases.
 */
export function extractLiveTokens(
  streamEvents: DataAgentStreamEvent[],
): { prompt: number; completion: number; total: number } | null {
  const tokenEvents = streamEvents.filter((e) => e.type === 'token_update');
  if (tokenEvents.length === 0) return null;
  return tokenEvents.reduce(
    (acc, e) => ({
      prompt: acc.prompt + (e.tokensUsed?.prompt || 0),
      completion: acc.completion + (e.tokensUsed?.completion || 0),
      total: acc.total + (e.tokensUsed?.total || 0),
    }),
    { prompt: 0, completion: 0, total: 0 },
  );
}

/**
 * Format token count with commas
 */
export function formatTokenCount(n: number): string {
  return n.toLocaleString('en-US');
}

// Join Plan Types
export interface JoinEdgeData {
  fromDataset: string;
  toDataset: string;
  fromColumns: string[];
  toColumns: string[];
  relationshipName: string;
}

export interface GroundedTreeData {
  datasets: string[];
  bridgeDatasets: string[];
  edges: Array<JoinEdgeData & { aiContext?: string }>;
}

/** One plan step's grounding (join plan version 2, DA2.7). */
export interface GroundedStepData extends StepSourceFields {
  stepId: number;
  strategy: string;
  datasets: string[];
  bridgeDatasets: string[];
  status: 'ok' | 'ambiguous' | 'single' | 'not_connected' | 'no_datasets' | 'not_resolved';
  tree: GroundedTreeData | null;
  alternatives: GroundedTreeData[];
  disconnected?: Array<[string, string]>;
  droppedDatasets: string[];
  warnings: string[];
  relationshipsUsed?: string[];
  /** The step joins results of several connections in memory (#649). */
  combine?: { inputs: Array<{ stepId: number; sourceKey: string; datasets: string[] }>; links: Array<Pick<CombineLinkCounts, 'relationship'>> };
  /** Relationships between connections that may not be used (#649). */
  blocked?: Array<JoinEdgeData & { blockedBy?: string }>;
}

export interface JoinPlanData {
  /** A query dataset (#674) has no table: `source` is empty, `sourceKind` is 'query' and `sourceTables` names what its query reads. */
  relevantDatasets: Array<{ name: string; description: string; source: string; yaml?: string; sourceKind?: 'query'; sourceTables?: string[] }>;
  joinPaths: Array<{
    datasets: string[];
    edges: JoinEdgeData[];
  }>;
  notes: string;
  /** Version 2 (grounding, DA2.7); absent on messages answered by the Navigator. */
  version?: 2;
  steps?: GroundedStepData[];
  warnings?: string[];
  timings?: { resolveMs: number; totalMs: number };
}

/**
 * Extract join plan from either live stream events or message metadata
 */
export function extractJoinPlan(
  streamEvents: DataAgentStreamEvent[],
  metadata: any,
  isLive: boolean
): JoinPlanData | null {
  if (isLive) {
    // 'grounding' since DA2.7; 'navigator' for runs from before; 'validate' for a
    // simple-tier answer (DA2.13). Grounding wins: it runs after an escalation.
    const joinPlanArtifact =
      streamEvents.find(
        (e) => e.type === 'phase_artifact' && (e.phase === 'grounding' || e.phase === 'navigator')
      ) ??
      streamEvents.find(
        (e) => e.type === 'phase_artifact' && e.phase === 'validate' && Array.isArray((e.artifact as any)?.relevantDatasets),
      );
    if (!joinPlanArtifact?.artifact) return null;
    const artifact = joinPlanArtifact.artifact as unknown as Partial<JoinPlanData>;
    // A "cannot answer" artifact may carry no datasets or join paths
    return {
      ...artifact,
      relevantDatasets: artifact.relevantDatasets ?? [],
      joinPaths: artifact.joinPaths ?? [],
      notes: artifact.notes ?? '',
    } as JoinPlanData;
  } else {
    return metadata?.joinPlan || null;
  }
}

/**
 * Transform JoinPlanArtifact into OntologyGraph format for visualization
 */
export function joinPlanToGraph(joinPlan: JoinPlanData): OntologyGraphType {
  // 1. Create GraphNode for each dataset in relevantDatasets
  const nodeMap = new Map<string, GraphNode>();
  joinPlan.relevantDatasets.forEach((ds, idx) => {
    nodeMap.set(ds.name, {
      id: `ds-${idx}`,
      label: 'Dataset',
      name: ds.name,
      properties: {
        name: ds.name,
        source: ds.source,
        ...(ds.sourceKind === 'query' ? { sourceKind: 'query', sourceTables: ds.sourceTables ?? [] } : {}),
        description: ds.description,
        yaml: ds.yaml || '',
      },
    });
  });

  // 2. Collect unique edges, deduplicate by fromDataset|toDataset|relationshipName
  const seenEdges = new Set<string>();
  const edges: GraphEdge[] = [];

  joinPlan.joinPaths.forEach((jp) => {
    jp.edges.forEach((edge) => {
      const key = `${edge.fromDataset}|${edge.toDataset}|${edge.relationshipName}`;
      if (seenEdges.has(key)) return;
      seenEdges.add(key);

      const sourceNode = nodeMap.get(edge.fromDataset);
      const targetNode = nodeMap.get(edge.toDataset);
      if (!sourceNode || !targetNode) return;

      edges.push({
        id: `edge-${edges.length}`,
        source: sourceNode.id,
        target: targetNode.id,
        type: 'RELATES_TO',
        properties: {
          name: edge.relationshipName,
          fromColumns: edge.fromColumns.join(', '),
          toColumns: edge.toColumns.join(', '),
        },
      });
    });
  });

  return {
    nodes: Array.from(nodeMap.values()),
    edges,
  };
}

// LLM Trace Types and Utilities

export interface LiveLlmTrace {
  callIndex: number;
  phase: string;
  stepId?: number;
  purpose: string;
  provider: string;
  model: string;
  /** Effort the call was sent with (DA2.9) */
  reasoningEffort?: string;
  structuredOutput: boolean;
  promptSummary?: { messageCount: number; totalChars: number };
  status: 'running' | 'complete' | 'error';
  durationMs?: number;
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
  responsePreview?: string;
  toolCallCount?: number;
  error?: string;
}

/**
 * Extract live LLM traces from stream events by pairing llm_call_start and llm_call_end events
 */
export function extractLiveLlmTraces(
  streamEvents: DataAgentStreamEvent[],
): LiveLlmTrace[] {
  const traceMap = new Map<number, LiveLlmTrace>();

  for (const event of streamEvents) {
    if (event.type === 'llm_call_start' && event.callIndex !== undefined) {
      traceMap.set(event.callIndex, {
        callIndex: event.callIndex,
        phase: event.phase || '',
        stepId: event.stepId,
        purpose: event.purpose || '',
        provider: event.provider || '',
        model: event.model || '',
        reasoningEffort: event.reasoningEffort,
        structuredOutput: event.structuredOutput || false,
        promptSummary: event.promptSummary,
        status: 'running',
      });
    } else if (event.type === 'llm_call_end' && event.callIndex !== undefined) {
      const existing = traceMap.get(event.callIndex);
      if (existing) {
        existing.status = event.error ? 'error' : 'complete';
        existing.durationMs = event.durationMs;
        existing.promptTokens = event.promptTokens;
        existing.completionTokens = event.completionTokens;
        existing.totalTokens = event.totalTokens;
        existing.responsePreview = event.responsePreview;
        existing.toolCallCount = event.toolCallCount;
        existing.error = event.error;
      }
    }
  }

  return Array.from(traceMap.values()).sort((a, b) => a.callIndex - b.callIndex);
}

// Discovery Types

export interface DiscoveryData {
  status: 'pending' | 'running' | 'complete';
  embeddingDurationMs?: number;
  vectorSearchDurationMs?: number;
  yamlFetchDurationMs?: number;
  matchedDatasets: Array<{ name: string; score: number }>;
  datasetsWithYaml: number;
  preferencesLoaded: number;
  /** Context pack timings (DA2.6); absent on older messages. */
  timings?: { embeddingMs: number; retrievalMs: number; resolveMs: number; yamlFetchMs: number; totalMs: number };
  /** Top retrieval hits (DA2.6); absent on older messages. */
  retrieval?: Array<{ node: string; type: string; score: number; source: string }>;
}

/**
 * Extract discovery data from either live stream events or message metadata
 */
export function extractDiscovery(
  streamEvents: DataAgentStreamEvent[],
  metadata: any,
  isLive: boolean,
): DiscoveryData | null {
  if (isLive) {
    const discoveryComplete = streamEvents.find((e) => e.type === 'discovery_complete');
    if (discoveryComplete) {
      return {
        status: 'complete',
        embeddingDurationMs: discoveryComplete.embeddingDurationMs,
        vectorSearchDurationMs: discoveryComplete.vectorSearchDurationMs,
        yamlFetchDurationMs: discoveryComplete.yamlFetchDurationMs,
        matchedDatasets: discoveryComplete.matchedDatasets || [],
        datasetsWithYaml: discoveryComplete.datasetsWithYaml || 0,
        preferencesLoaded: discoveryComplete.preferencesLoaded || 0,
        timings: discoveryComplete.timings,
        retrieval: discoveryComplete.retrieval,
      };
    }
    const discoveryStarted = streamEvents.some((e) => e.type === 'discovery_start');
    if (discoveryStarted) {
      return {
        status: 'running',
        matchedDatasets: [],
        datasetsWithYaml: 0,
        preferencesLoaded: 0,
      };
    }
    return null;
  } else {
    const discovery = metadata?.discovery;
    if (!discovery) return null;
    return {
      status: 'complete',
      embeddingDurationMs: discovery.embeddingDurationMs,
      vectorSearchDurationMs: discovery.vectorSearchDurationMs,
      yamlFetchDurationMs: discovery.yamlFetchDurationMs,
      matchedDatasets: discovery.matchedDatasets || [],
      datasetsWithYaml: discovery.datasetsWithYaml || 0,
      preferencesLoaded: discovery.preferencesLoaded || 0,
      timings: discovery.timings,
      retrieval: discovery.retrieval,
    };
  }
}

/**
 * A retrieval score for display. Cosine similarities (0 to 1, stored before
 * DA2.6) read as a percentage; reciprocal rank fusion scores (about 0.01 to
 * 0.05) read as a plain number.
 */
export function formatRetrievalScore(score: number): string {
  if (score >= 0.1 && score <= 1) return `${(score * 100).toFixed(0)}%`;
  return score.toFixed(3);
}

/**
 * Format duration in milliseconds (for sub-second durations)
 */
export function formatDurationMs(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  return formatDuration(ms);
}

// ─── Executed queries, live (DA4.20, #353) ───

/** The `query_database` tool events' fields the live SQL list reads; absent on older servers. */
interface QueryToolEvent {
  type: string;
  name?: string;
  stepId?: number;
  subQuestionId?: string | null;
  findingId?: string | null;
  queryId?: string;
  kind?: ExecutedQueryKind;
  origin?: ExecutedQueryOrigin;
  engine?: 'warehouse' | 'duckdb';
  dialect?: string;
  sql?: string;
  args?: Record<string, unknown>;
  result?: string;
  durationMs?: number;
  executedQuery?: ExecutedQuery;
  queryDatasets?: string[];
  warehouse?: { rows?: number; truncated?: boolean; repaired?: boolean; executeMs?: number; validateMs?: number; connectMs?: number };
}

/**
 * The statements that ran so far, from the stream (DA4.20): each `tool_end` of
 * `query_database` is one entry. It carries `queryId` (and, when the server
 * sends it, the whole entry as `executedQuery`); otherwise the SQL is the one
 * of the matching `tool_start`. Same `queryId` twice: the later one wins.
 */
export function extractLiveExecutedQueries(streamEvents: DataAgentStreamEvent[]): ExecutedQuery[] {
  const pendingSql = new Map<string, string>();
  const out: ExecutedQuery[] = [];
  const indexById = new Map<string, number>();
  const keyOf = (e: QueryToolEvent) => `${e.subQuestionId ?? ''}|${e.stepId ?? ''}`;
  for (const raw of streamEvents) {
    const e = raw as unknown as QueryToolEvent;
    if (e.name !== 'query_database') continue;
    if (e.type === 'tool_start') {
      const sql = typeof e.args?.sql === 'string' ? (e.args.sql as string) : '';
      if (sql) pendingSql.set(keyOf(e), sql);
      continue;
    }
    if (e.type !== 'tool_end') continue;
    let entry: ExecutedQuery | null = null;
    if (e.executedQuery && typeof e.executedQuery.sql === 'string') {
      entry = e.executedQuery;
    } else {
      const sql = e.sql || pendingSql.get(keyOf(e)) || '';
      if (!sql) continue;
      const rowsFromResult = typeof e.result === 'string' ? /^(\d+) rows?/.exec(e.result) : null;
      const executeMs = e.warehouse?.executeMs;
      entry = {
        id: e.queryId ?? `live-${out.length + 1}`,
        stepId: e.stepId ?? null,
        subQuestionId: e.subQuestionId ?? null,
        findingId: e.findingId ?? null,
        kind: e.kind ?? 'answer',
        origin: e.origin ?? (e.warehouse?.repaired ? 'repaired' : 'model'),
        engine: e.engine ?? 'warehouse',
        dialect: e.dialect ?? '',
        sql,
        runnableOnSource: (e.engine ?? 'warehouse') === 'warehouse',
        rowCount: e.warehouse?.rows ?? (rowsFromResult ? Number(rowsFromResult[1]) : null),
        truncated: Boolean(e.warehouse?.truncated),
        durationMs: typeof executeMs === 'number' ? executeMs : typeof e.durationMs === 'number' ? e.durationMs : NaN, // unknown: the panel shows no time
        executedAt: '',
        ...(Array.isArray(e.queryDatasets) && e.queryDatasets.length > 0 ? { queryDatasets: e.queryDatasets } : {}),
      };
    }
    pendingSql.delete(keyOf(e));
    const existing = indexById.get(entry.id);
    if (existing !== undefined) {
      out[existing] = entry;
    } else {
      indexById.set(entry.id, out.length);
      out.push(entry);
    }
  }
  return out;
}

/** The research brief's sub-questions from the scope stage's artifact, while streaming. */
export function extractLiveSubQuestions(streamEvents: DataAgentStreamEvent[]): Array<{ id: string; text: string }> {
  for (let i = streamEvents.length - 1; i >= 0; i--) {
    const e = streamEvents[i];
    // The brief arrives as `research_brief` (DA4.15); a scope artifact may carry it too
    if (e.type !== 'phase_artifact' && e.type !== 'research_brief') continue;
    const sqs = e.type === 'research_brief' ? e.brief?.subQuestions : (e.artifact as any)?.brief?.subQuestions;
    if (Array.isArray(sqs)) return sqs.filter((s: any) => s && typeof s.id === 'string').map((s: any) => ({ id: s.id, text: String(s.text ?? '') }));
  }
  return [];
}
