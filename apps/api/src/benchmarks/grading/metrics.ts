import { OutcomeType, RunMetrics, TimedEvent, TraceRow } from './types';
import { retrievedTablesFromEvents } from './retrieval';

/** Phases whose events the agent emits as `phase_start` / `phase_complete`. */
const FIRST_TEXT_EVENTS = new Set(['text', 'message_chunk']);

export function classifyOutcome(events: TimedEvent[]): OutcomeType {
  let outcome: OutcomeType = 'answer';
  for (const { event } of events) {
    if (event.type === 'message_error') return 'error';
    if (event.type === 'clarification_requested') outcome = 'clarification';
    if (event.type === 'message_complete') {
      if (event.status === 'clarification_needed') outcome = 'clarification';
      else if (event.metadata?.cannotAnswer) outcome = 'cannot_answer';
      else if (event.metadata?.error) outcome = 'error';
      // DA3.6: answered from the ontology's definitions, without SQL
      else if (event.metadata?.routing?.tier === 'information' || event.metadata?.plan?.complexity === 'information') {
        outcome = 'information';
      }
    }
  }
  return outcome;
}

/**
 * The SQL behind the final answer: the last full (not pilot) `query_database`
 * call that succeeded. Pilot calls end with a "Pilot OK" result; full calls end
 * with "<n> rows returned". Later calls win, so a revision replaces earlier SQL.
 * For plans with several SQL steps this is the last step's query. An answer
 * over several connections ends with the combine of their results (#649).
 */
export function extractFinalSql(events: TimedEvent[]): string | null {
  let pending: { stepId: unknown; sql: string } | null = null;
  let last: string | null = null;
  for (const { event } of events) {
    if (event.type === 'tool_start' && event.name === 'query_database') {
      const sql = event.args?.sql;
      pending = typeof sql === 'string' ? { stepId: event.stepId, sql } : null;
    } else if (event.type === 'tool_end' && event.name === 'query_database' && pending) {
      const result = String(event.result ?? '');
      if (!result.startsWith('Pilot OK') && /rows? returned/.test(result)) last = pending.sql;
      pending = null;
    } else if (event.type === 'tool_end' && event.name === 'query_database' && event.executedQuery?.kind === 'combine') {
      if (/rows? returned/.test(String(event.result ?? ''))) last = event.executedQuery.sql;
    } else if (event.type === 'tool_error' && event.name === 'query_database') {
      pending = null;
    }
  }
  return last;
}

/** Number of `query_database` calls the agent started (dry runs included). */
export function countQueryCalls(events: TimedEvent[]): number {
  return events.filter(({ event }) => event.type === 'tool_start' && event.name === 'query_database').length;
}

function addTo(map: Record<string, number>, key: string, ms: number): void {
  map[key] = (map[key] ?? 0) + ms;
}

export interface MetricsInput {
  events: TimedEvent[];
  /** epoch ms when the runner called the agent */
  startedAt: number;
  /** epoch ms when `executeAgent` returned */
  endedAt: number;
  /** rows of `llm_traces` for the message, when available (preferred over events) */
  traces?: TraceRow[];
}

/** Derive all per-run measures from the event stream and, when given, LlmTrace rows. */
export function computeRunMetrics(input: MetricsInput): RunMetrics {
  const { events, startedAt, endedAt, traces } = input;

  let timeToFirstTextMs: number | null = null;
  const phaseDurationsMs: Record<string, number> = {};
  const phaseOpen = new Map<string, number>();
  const phaseHasArtifact = new Set<string>();
  const fallbackReasons: string[] = [];
  const verifierBypassChecks: string[] = [];
  let revisionsUsed = 0;
  let errorMessage: string | null = null;

  let eventCalls = 0;
  let eventPrompt = 0;
  let eventCompletion = 0;
  let eventTotal = 0;
  let eventCallErrors = 0;

  let discoveryStart: number | null = null;

  for (const { at, event } of events) {
    switch (event.type) {
      case 'text':
      case 'message_chunk':
        if (timeToFirstTextMs === null && FIRST_TEXT_EVENTS.has(event.type)) timeToFirstTextMs = at - startedAt;
        break;
      case 'discovery_start':
        discoveryStart = at;
        break;
      case 'discovery_complete':
        if (discoveryStart !== null) addTo(phaseDurationsMs, 'discovery', at - discoveryStart);
        discoveryStart = null;
        break;
      case 'phase_start':
        phaseOpen.set(event.phase, at);
        phaseHasArtifact.delete(event.phase);
        break;
      case 'phase_artifact':
        phaseHasArtifact.add(event.phase);
        if (event.phase === 'verifier') {
          for (const check of event.artifact?.checks ?? []) {
            if (typeof check?.name === 'string' && /bypass/.test(check.name)) verifierBypassChecks.push(check.name);
          }
        }
        break;
      case 'phase_complete': {
        const opened = phaseOpen.get(event.phase);
        if (opened !== undefined) addTo(phaseDurationsMs, event.phase, at - opened);
        phaseOpen.delete(event.phase);
        // An error path closes the phase without emitting its artifact.
        if (!phaseHasArtifact.has(event.phase)) fallbackReasons.push(`${event.phase}:no_artifact`);
        phaseHasArtifact.delete(event.phase);
        break;
      }
      case 'llm_call_end':
        eventCalls += 1;
        if (event.error) {
          eventCallErrors += 1;
          fallbackReasons.push(`${event.phase}:llm_call_error`);
        }
        eventPrompt += event.promptTokens ?? 0;
        eventCompletion += event.completionTokens ?? 0;
        eventTotal += event.totalTokens ?? 0;
        break;
      case 'tool_end':
      case 'tool_error':
        // DA2.11: executor query steps carry warehouse timings. Reported as the
        // pseudo-phase "warehouse" (time inside the executor phase spent in the
        // warehouse: dry runs, connecting and executing), apart from LLM time.
        if (event.warehouse && typeof event.warehouse === 'object') {
          const w = event.warehouse;
          // DA3.2: `probeMs` is the empty-result probe's warehouse time (probes, evidence, the query not kept)
          addTo(phaseDurationsMs, 'warehouse', (w.validateMs ?? 0) + (w.connectMs ?? 0) + (w.executeMs ?? 0) + (w.probeMs ?? 0));
        }
        break;
      case 'message_complete':
        if (typeof event.metadata?.revisionsUsed === 'number') revisionsUsed = event.metadata.revisionsUsed;
        for (const check of event.metadata?.verificationReport?.checks ?? []) {
          if (typeof check?.name === 'string' && /bypass/.test(check.name) && !verifierBypassChecks.includes(check.name)) {
            verifierBypassChecks.push(check.name);
          }
        }
        if (event.metadata?.error) errorMessage = String(event.metadata.error);
        break;
      case 'message_error':
        errorMessage = String(event.message ?? 'unknown error');
        break;
      default:
        break;
    }
  }

  // Phases of a failed run may still be open: count them up to the end.
  for (const [phase, opened] of phaseOpen) addTo(phaseDurationsMs, phase, endedAt - opened);

  let llmCalls = eventCalls;
  let promptTokens = eventPrompt;
  let completionTokens = eventCompletion;
  let totalTokens = eventTotal;
  if (traces && traces.length > 0) {
    llmCalls = traces.length;
    promptTokens = traces.reduce((s, t) => s + (t.promptTokens ?? 0), 0);
    completionTokens = traces.reduce((s, t) => s + (t.completionTokens ?? 0), 0);
    totalTokens = traces.reduce((s, t) => s + (t.totalTokens ?? 0), 0);
    const traceErrors = traces.filter((t) => t.error).length;
    if (traceErrors > eventCallErrors) {
      for (let i = eventCallErrors; i < traceErrors; i++) fallbackReasons.push('llm:trace_error');
    }
  }

  return {
    durationMs: endedAt - startedAt,
    timeToFirstTextMs,
    llmCalls,
    promptTokens,
    completionTokens,
    totalTokens,
    phaseDurationsMs,
    revisionsUsed,
    fallbackOccurred: fallbackReasons.length > 0,
    fallbackReasons,
    verifierBypass: verifierBypassChecks.length > 0,
    verifierBypassChecks,
    outcome: classifyOutcome(events),
    finalSql: extractFinalSql(events),
    errorMessage,
    retrievedTables: retrievedTablesFromEvents(events),
    retrievalRecall: null,
  };
}
