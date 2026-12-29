import { Logger } from '@nestjs/common';
import { DynamicStructuredTool, type StructuredToolInterface } from '@langchain/core/tools';
import { z } from 'zod';
// Types only: the services are injected by the caller (the tool sub-run, #859).
import type { DiscoveryService } from '../../../../discovery/discovery.service';
import type { ContextPack, GroundingOptions } from '../../../../ontologies/grounding/grounding.types';
import type { GroundingService } from '../../../../ontologies/grounding/grounding.service';
import type { JoinPathResolverService } from '../../../../ontologies/join-paths/join-path-resolver.service';
import { compileDenyPatterns } from '../../../../ontologies/value-index/deny-patterns';
import { statementGuardOf } from '../../../../semantic-models/sources/dataset-statement-discovery';
import { questionTerms } from '../../../../ontologies/grounding/lexical';
import type { QueryResult } from '../../../../connections/drivers';
import type { GuardSettings } from '../../../../common/schemas/settings.schema';
import { sqlDialectOf } from '../../../../common/sql/sql-analysis';
import type { CannotAnswerArtifact, EmptyResultProbeInfo, PeriodCoverage } from '../../types';
import { GENERIC_WORDS } from '../../utils/concept-coverage';
import type { QueryExecutionRecord, RunValidatedQueryOptions } from '../../utils/validated-query';
import type { ResearchBudget } from '../budget';
import { NEAREST_MEASURE_MAX_CHARS, type NearestMeasure } from '../types';
import { wrapAsData } from './concept-tool-format';
import type { InvestigationBudget } from './investigation-budget';
import { INVESTIGATION_DATA_PREAMBLE, declaredTypes, mergePacks, renderRetrieval, withJoins, type PackMerge, type RetrieveNeed, type WorkingPack } from './pack-view';
import { renderProbe, sensitiveColumnsOfProbe } from './probe-result';
import { asAssumedPeriod } from '../../utils/period-coverage';
import { checkAnswer, examineResult, type AnswerCheck, type ResultExamination } from './submit-checks';
import {
  checkStatement,
  isStopped,
  runStatement,
  withinRun,
  type InvestigationConnection,
  type StatementBounds,
  type StatementCheckOutcome,
  type StatementChecks,
  type StatementRejectionCode,
} from './statement-checks';

/**
 * The tools of the investigation of one sub-question (epic #844, #858, #859;
 * docs/specs/DATA_AGENT_RESEARCH.md section 11): `retrieve` searches the
 * ontology again and grows the sub-question's working pack, `probe_sql` looks
 * at a small result, `submit` checks and runs the statement that answers, or
 * takes the reason why none can. Deep research only.
 *
 * - No model lists datasets or explores relationships: `retrieve` runs the
 *   grounding of the Data Agent on the words of the query, and code merges the
 *   result and resolves the join paths.
 * - Agent SQL goes through every guard of the Standard path, then
 *   `runValidatedQuery` (`statement-checks.ts`).
 * - Code fixes the ontology and the connection: no input names one, nor a URL
 *   or a path.
 * - Results are wrapped as data and capped. A result holds no query of a query
 *   dataset, no message of a database and no value of a sensitive column.
 * - Each call is reported to `onToolCall`, never with rows or the query text of
 *   `retrieve`. The SQL of a statement and the purpose of a probe are in its
 *   record, for the message metadata; they are never logged.
 */

export const RETRIEVE_CAPS = { queryMin: 2, queryMax: 200, maxDatasets: 6, schemaTokenBudget: 8000 } as const;
export const PROBE_CAPS = { sqlMax: 20_000, purposeMax: 200 } as const;
export const SUBMIT_CAPS = { listMax: 30, textMax: 300 } as const;

interface ToolCallTiming {
  startedAt: number;
  completedAt: number;
  durationMs: number;
  /** Tool calls counted so far for the sub-question (this one included when it ran) and the cap. */
  used: number;
  max: number;
}

export interface RetrieveCallRecord extends ToolCallTiming {
  tool: 'retrieve';
  outcome: 'ok' | 'nothing_new' | 'too_generic' | 'limit_reached' | 'error';
  datasetsAdded: string[];
  metricsAdded: number;
}

export interface ProbeCallRecord extends ToolCallTiming {
  tool: 'probe_sql';
  outcome: 'ok' | StatementRejectionCode | 'limit_reached';
  /** The statement as the model wrote it. Message metadata only: never logged. */
  sql: string;
  purpose: string;
  rowCount: number | null;
  truncated: boolean;
  checks: StatementChecks;
}

/** Why a submit was not accepted, over the codes of the statement checks. */
export type SubmitRejectionCode = StatementRejectionCode | 'fan_out' | 'metric_adapted' | 'empty_filter' | 'look_again_first' | 'period_not_asked' | 'invalid_arguments';

/** The checks of a submitted statement: those of every statement, then its own. */
export interface SubmitChecks extends StatementChecks {
  fanOut: StatementCheckOutcome;
  metrics: StatementCheckOutcome;
  emptyResult: StatementCheckOutcome;
}

export interface SubmitCallRecord extends ToolCallTiming {
  tool: 'submit';
  /** `source_changed`: a broken element is needed, which ends the sub-question. */
  outcome: 'accepted' | SubmitRejectionCode | 'source_changed' | 'limit_reached';
  /** The statement; null for `cannotAnswer`. Message metadata only: never logged. */
  sql: string | null;
  /** The reason given with `cannotAnswer`. */
  reason?: CannotAnswerReason;
  rowCount: number | null;
  truncated: boolean;
  checks: SubmitChecks;
}

/** One tool call of a sub-question. Never holds a row, nor the query text of `retrieve`. */
export type ToolCallRecord = RetrieveCallRecord | ProbeCallRecord | SubmitCallRecord;

export const CANNOT_ANSWER_REASONS = ['no_matching_data', 'no_join_path', 'no_data_yet', 'no_data_for_period'] as const;
export type CannotAnswerReason = (typeof CANNOT_ANSWER_REASONS)[number];

/** What ended the loop. */
export type AcceptedSubmit =
  | {
      kind: 'statement';
      sql: string;
      measures: string[];
      assumptions: string[];
      /** Datasets it reads and declared relationships it joins through, from the parsed SQL. */
      datasets: string[];
      relationships: string[];
      answer: AnswerCheck;
      checks: SubmitChecks;
      /** Every row under the row cap. In memory only. */
      result: QueryResult;
      emptyResultProbe: EmptyResultProbeInfo | null;
      periodCoverage: PeriodCoverage | null;
      /** #1140: the statement measures something else than was asked, as the model declared it. */
      substitution?: { asked: string; used: string; basis?: string };
    }
  | { kind: 'cannot_answer'; reason: CannotAnswerReason; missing: string[]; assumptions: string[]; /** #1140: the nearest measure the model's own calls showed. */ nearest?: NearestMeasure }
  | { kind: 'refused'; cannotAnswer: CannotAnswerArtifact };

/** What `submit` needs besides the statement checks. Without it the tool is not built. */
export interface SubmitOptions {
  /** Row cap of the answer. */
  rowCap: number;
  guards: Pick<GuardSettings, 'metricConformance' | 'emptyResultProbe' | 'periodCoverage'>;
  /** The date of the run, in the asker's zone (#1160). */
  today: string;
  /** The zone `today` was taken in; UTC when absent. */
  todayZone?: string;
  /**
   * False when the question states no period (#962): a date filter of the
   * statement is then the agent's own, `no_data_for_period` is not a reason to
   * refuse, and its coverage is recorded as assumed. Default true.
   */
  periodFromQuestion?: boolean;
  /** Source changes guard: the refusal when the statement needs a broken element, else null. Absent when it is off. */
  sourceChanges?: (statement: { sql: string; datasets: string[]; relationships: string[] }, error: string | null) => Promise<CannotAnswerArtifact | null>;
  /** The submitted statement was sent for execution. It is the answer only once `onAccepted` is called. */
  onExecuted?: (run: QueryExecutionRecord) => void;
  /** Failures of a submitted statement, reduced (`metadata.diagnostics`). */
  onFailure?: RunValidatedQueryOptions['onFailure'];
  /** A statement of the empty-result probe that ran. */
  onProbeExecuted?: (run: QueryExecutionRecord) => void;
  onAccepted: (accepted: AcceptedSubmit) => void;
}

export interface InvestigationToolsOptions {
  /** The run's ontology (the chat's). The model cannot pass another one. */
  ontologyId: string;
  grounding: Pick<GroundingService, 'buildContextPackForSubQuestion'>;
  joinPathResolver: Pick<JoinPathResolverService, 'resolve'>;
  /** The run's wrapped discovery service, through `ResearchBudget.wrapDiscovery`: a probe counts as one query of the run. */
  discoveryService: Pick<DiscoveryService, 'validateQuery' | 'executeQuery'>;
  /** The connection of the sub-question's located datasets. */
  connection: InvestigationConnection;
  /** What the run passes to grounding (`databaseType`, and `sources` when the model has several connections). */
  groundingSettings: Pick<GroundingOptions, 'databaseType' | 'sources'>;
  /** The pack of the sub-question; `retrieve` replaces `workingPack.pack`. */
  workingPack: WorkingPack;
  /** Calls of this sub-question: `createInvestigationBudget(limits.investigation)`. */
  budget: InvestigationBudget;
  /** The run's budget: its time, and whether it has stopped. */
  researchBudget: Pick<ResearchBudget, 'remainingMs' | 'stopped'>;
  /** `dataAgent.research.investigation.probeRowCap`. */
  probeRowCap: number;
  /** `dataAgent.valueIndex.denyPatterns`. */
  denyPatterns: readonly string[];
  /** Aborted when the run stops ("Answer now", or its deadline): a call in flight ends with `limit_reached`. */
  signal?: AbortSignal;
  /** Called once per tool call, after it ends (also over a cap). Errors in it are ignored. */
  onToolCall?: (record: ToolCallRecord) => void;
  /** A probe that was sent for execution: `ExecutedQueryRecorder.hook({ kind: 'exploration', origin: 'model', ... })`. */
  onExecuted?: (run: QueryExecutionRecord, probe: { purpose: string }) => void;
  /** Failures of a probe, reduced (`metadata.diagnostics`). */
  onFailure?: RunValidatedQueryOptions['onFailure'];
  submit?: SubmitOptions;
}

const logger = new Logger('ResearchInvestigationTools');

export const retrieveSchema = z.object({
  query: z
    .string()
    .trim()
    .min(RETRIEVE_CAPS.queryMin)
    .max(RETRIEVE_CAPS.queryMax)
    .describe('What is missing, in the words of the business (2 to 200 characters)'),
  need: z.enum(['measure', 'dimension', 'filter_value', 'join', 'definition']).optional().describe('What you are looking for'),
});

export const probeSqlSchema = z.object({
  sql: z.string().trim().min(1).max(PROBE_CAPS.sqlMax).describe('One read-only SELECT over the datasets shown to you'),
  purpose: z.string().trim().min(1).max(PROBE_CAPS.purposeMax).describe('What the probe checks, in a few words; shown to the user'),
});

const shortText = z.string().trim().min(1).max(SUBMIT_CAPS.textMax);

/** What `cannotAnswer.nearest` is for (#1140). */
export const NEAREST_DESCRIPTION =
  'Only with reason no_matching_data, and only when your own `retrieve` or `probe_sql` calls showed a measure close to the one asked for: ' +
  'that measure. Names of metrics, fields and units only, never a value from a result. Leave it out when nothing close exists.';

/** One line of at most `NEAREST_MEASURE_MAX_CHARS` characters. */
const shortLine = (text: string) => text.replace(/\s+/g, ' ').trim().slice(0, NEAREST_MEASURE_MAX_CHARS).trim();

/** The nearest measure of a not-found submit, cut in code; undefined when absent, empty or not for this reason. */
export function nearestOf(cannotAnswer: { reason: CannotAnswerReason; nearest?: { what: string; basis: string } }): NearestMeasure | undefined {
  if (cannotAnswer.reason !== 'no_matching_data' || !cannotAnswer.nearest) return undefined;
  const what = shortLine(cannotAnswer.nearest.what);
  const basis = shortLine(cannotAnswer.nearest.basis);
  return what && basis ? { what, basis } : undefined;
}

export const submitSchema = z.object({
  sql: z.string().trim().min(1).max(PROBE_CAPS.sqlMax).optional().describe('The one read-only SELECT that answers the sub-question'),
  measures: z.array(shortText).max(SUBMIT_CAPS.listMax).default([]).describe('The metrics (by name) and the dataset.field names the statement measures'),
  assumptions: z.array(shortText).max(SUBMIT_CAPS.listMax).default([]).describe('What you assumed, one short sentence each; empty when nothing'),
  substitution: z
    .object({
      asked: shortText.describe('The measure the sub-question asks for, which the data does not have'),
      used: shortText.describe('The measure your statement uses in its place, by name or as you define it'),
      basis: shortText.optional().describe('How it is defined or in which unit it is, in a few words'),
    })
    .optional()
    .describe('Only with sql, and only when the statement measures something else than the sub-question asks for because that does not exist. Names and units only, never a value.'),
  cannotAnswer: z
    .object({
      reason: z.enum(CANNOT_ANSWER_REASONS),
      missing: z.array(shortText).max(SUBMIT_CAPS.listMax).default([]).describe('What is missing, in the words of the business'),
      nearest: z
        .object({
          what: shortText.describe('The nearest measure the data does have, by the name of its metric or dataset.field'),
          basis: shortText.describe('How that measure is defined or in which unit it is, in a few words'),
        })
        .optional()
        .describe(NEAREST_DESCRIPTION),
    })
    .optional()
    .describe('Instead of sql: why the data shown to you cannot answer'),
});

/** Words that name the catalog itself. With `GENERIC_WORDS`: a query of nothing else asks for a listing. */
const LISTING_WORDS = new Set([
  'table', 'dataset', 'data', 'database', 'schema', 'column', 'field', 'metric', 'measure', 'dimension', 'relationship', 'join', 'relation',
  'everything', 'anything', 'something', 'available', 'entire', 'whole', 'full', 'complete', 'model', 'semantic', 'ontology', 'catalog', 'record',
  'row', 'information', 'info', 'concept', 'definition', 'object', 'thing', 'item', 'exist', 'other', 'else', 'warehouse', 'source',
]);

/** A query of generic words only, or of no word at all (`*`). */
export function isTooGeneric(query: string): boolean {
  const words = [...questionTerms(query).tokens];
  // Words in another script are not read by the lexical matching: the embedding may know them
  if (words.length === 0) return !/[^\u0000-\u024f\s\p{P}\p{S}]/u.test(query);
  return words.every((w) => GENERIC_WORDS.has(w) || LISTING_WORDS.has(w));
}

/** A tool from a zod schema, with an erased config as in `concept-tools.ts` (TS2589). */
function makeTool<S extends z.ZodTypeAny>(
  func: (input: z.infer<S>) => Promise<string>,
  fields: { name: ToolCallRecord['tool']; description: string; schema: S },
): StructuredToolInterface {
  return new DynamicStructuredTool({ ...fields, func } as never) as unknown as StructuredToolInterface;
}

const refusal = (code: string, message: string, relations: string[] = []): string =>
  wrapAsData({ error: { code, ...(relations.length > 0 ? { relations } : {}), message } }, INVESTIGATION_DATA_PREAMBLE);

/** A refusal for a period the question does not state (#962). */
const NO_PERIOD_REFUSAL_MESSAGE =
  'The question names no period, so a period with no data is no reason to refuse. Remove the date filter and submit a statement over all the data.';
const LIMIT_MESSAGE = 'No call of this tool is left, or the run is out of time. Finish with what you have.';

/** Build the tools of one sub-question. */
export function createInvestigationTools(options: InvestigationToolsOptions): StructuredToolInterface[] {
  const { workingPack, budget, researchBudget } = options;
  const bounds: StatementBounds = {
    remainingMs: () => (researchBudget.stopped ? 0 : researchBudget.remainingMs()),
    ...(options.signal ? { signal: options.signal } : {}),
  };
  /** Searches made beyond the starting pack: a refusal needs one. */
  let searches = 0;
  const mayRun = () => !researchBudget.stopped && !options.signal?.aborted && researchBudget.remainingMs() > 0;

  /** Reports one call and logs ids, counts, the outcome and the time only. */
  function report(
    record: Omit<RetrieveCallRecord, keyof ToolCallTiming> | Omit<ProbeCallRecord, keyof ToolCallTiming> | Omit<SubmitCallRecord, keyof ToolCallTiming>,
    startedAt: number,
  ): void {
    const completedAt = Date.now();
    const durationMs = completedAt - startedAt;
    const counts = record.tool === 'retrieve' ? `datasets=${record.datasetsAdded.length} metrics=${record.metricsAdded}` : `rows=${record.rowCount ?? '-'}`;
    logger.debug(
      `Investigation tool ${record.tool} ontology=${options.ontologyId} outcome=${record.outcome} ${counts} ` +
        `used=${budget.toolCalls}/${budget.maxToolCalls} durationMs=${durationMs}`,
    );
    try {
      options.onToolCall?.({ ...record, used: budget.toolCalls, max: budget.maxToolCalls, startedAt, completedAt, durationMs } as ToolCallRecord);
    } catch {
      // A recorder failure never fails the tool
    }
  }

  // ─── retrieve ───

  async function search(query: string, need: RetrieveNeed | undefined): Promise<{ text: string; nothingNew: boolean; merge: PackMerge }> {
    const { sources } = options.groundingSettings;
    const found: ContextPack = await options.grounding.buildContextPackForSubQuestion({
      ontologyId: options.ontologyId,
      text: query,
      concepts: [],
      carryDatasets: workingPack.pack.datasets.map((d) => d.name),
      settings: {
        ...options.groundingSettings,
        maxDatasets: RETRIEVE_CAPS.maxDatasets,
        schemaTokenBudget: RETRIEVE_CAPS.schemaTokenBudget,
        // Not shown by this tool
        maxVerifiedExamples: 0,
      },
    });
    const merge = mergePacks(workingPack.pack, found, { used: workingPack.used });
    const candidates = merge.pack.datasets.filter((d) => d.role === 'candidate').map((d) => d.name);
    const resolution =
      candidates.length < 2 ? null : await options.joinPathResolver.resolve(options.ontologyId, candidates, ...(sources ? [{ sources }] : []));
    merge.pack = withJoins(merge.pack, resolution);
    const { text, nothingNew } = renderRetrieval(merge, found, need);
    return { text, nothingNew, merge };
  }

  /** Two searches of one turn would each start from the same pack: they run one after the other. */
  let searching: Promise<unknown> = Promise.resolve();

  const retrieve = makeTool(
    async ({ query, need }: z.infer<typeof retrieveSchema>) => {
      const startedAt = Date.now();
      const done = (outcome: RetrieveCallRecord['outcome'], text: string, datasetsAdded: string[] = [], metricsAdded = 0) => {
        report({ tool: 'retrieve', outcome, datasetsAdded, metricsAdded }, startedAt);
        return text;
      };
      if (!mayRun() || !budget.tryUse('retrieve')) return done('limit_reached', refusal('limit_reached', LIMIT_MESSAGE));
      if (isTooGeneric(query)) {
        return done('too_generic', refusal('too_generic', 'The query names nothing to look for. Name the measure, the attribute, the value or the term you need; there is no list of all datasets.'));
      }
      const turn = searching.then(async () => {
        const result = await withinRun(bounds, () => search(query, need));
        // Only once the search is done in time: one that was given up changes nothing
        workingPack.pack = result.merge.pack;
        return result;
      });
      searching = turn.catch(() => undefined);
      try {
        const { text, nothingNew, merge } = await turn;
        searches += 1;
        return done(nothingNew ? 'nothing_new' : 'ok', text, merge.datasetsAdded, merge.metricsAdded.length);
      } catch (error) {
        if (isStopped(error)) return done('limit_reached', refusal('limit_reached', LIMIT_MESSAGE));
        logger.warn(`Investigation tool retrieve failed for ontology ${options.ontologyId}: ${error instanceof Error ? error.constructor.name : 'error'}`);
        return done('error', refusal('error', 'The ontology could not be searched now. Go on with what you have.'));
      }
    },
    {
      name: 'retrieve',
      description:
        'Search the ontology again for something the context does not show: a measure, an attribute, a filter value, a definition or a way to join. ' +
        'Returns new datasets with their fields, metrics with their definitions, matching stored values and the join paths between the datasets you have.',
      schema: retrieveSchema,
    },
  );

  // ─── probe_sql ───

  const probeSql = makeTool(
    async ({ sql, purpose }: z.infer<typeof probeSqlSchema>) => {
      const startedAt = Date.now();
      let checks: StatementChecks = { readOnly: 'not_run', datasetsOnly: 'not_run', joins: 'not_run' };
      const done = (outcome: ProbeCallRecord['outcome'], text: string, rows?: { rowCount: number; truncated: boolean }) => {
        report({ tool: 'probe_sql', outcome, sql, purpose, rowCount: rows?.rowCount ?? null, truncated: rows?.truncated ?? false, checks }, startedAt);
        return text;
      };
      if (!mayRun() || !budget.tryUse('probe_sql')) return done('limit_reached', refusal('limit_reached', LIMIT_MESSAGE));
      const { discoveryService, connection } = options;
      try {
        const { pack } = workingPack;
        const checked = checkStatement({ sql, discoveryService, connection, sources: options.groundingSettings.sources, pack });
        checks = checked.checks;
        if (!checked.ok) {
          const { code, message, relations } = checked.rejection;
          return done(code, refusal(code, message, relations));
        }
        for (const name of checked.datasets) workingPack.used.add(name.toLowerCase());

        const ran = await runStatement({
          sql,
          discoveryService,
          connection,
          maxRows: options.probeRowCap,
          bounds,
          ...(options.onExecuted ? { onExecuted: (run) => options.onExecuted!(run, { purpose }) } : {}),
          ...(options.onFailure ? { onFailure: options.onFailure } : {}),
        });
        if (!ran.ok) {
          return done(ran.code, refusal(ran.code, ran.code === 'limit_reached' ? LIMIT_MESSAGE : ran.message, ran.relations));
        }
        const { result } = ran.outcome;
        const deny = compileDenyPatterns(options.denyPatterns);
        const target = { connectionId: connection.connectionId, databaseName: connection.databaseName };
        // The guard is there: `checkStatement` refuses a statement without one
        const sensitive = statementGuardOf(discoveryService)!.sensitiveColumns(sql, target, deny);
        const view = renderProbe(result, {
          sensitive: sensitiveColumnsOfProbe(sql, sqlDialectOf(connection.databaseType), sensitive),
          deny: sensitive,
          declaredTypes: declaredTypes(pack.datasets.filter((d) => checked.datasets.includes(d.name))),
          maxRows: options.probeRowCap,
        });
        return done('ok', view.text, { rowCount: result.rowCount, truncated: result.truncated === true });
      } catch (error) {
        logger.warn(`Investigation tool probe_sql failed for ontology ${options.ontologyId}: ${error instanceof Error ? error.constructor.name : 'error'}`);
        return done('execution_failed', refusal('execution_failed', 'The probe could not be run.'));
      }
    },
    {
      name: 'probe_sql',
      description:
        'Run one small read-only SELECT to look before you commit: check a filter value, a grain or a row count. ' +
        'Read only datasets shown to you, on one connection, and join only along a join path shown to you. A probe is not the answer.',
      schema: probeSqlSchema,
    },
  );

  return options.submit ? [retrieve, probeSql, submitTool(options.submit)] : [retrieve, probeSql];

  // ─── submit ───

  function submitTool(submit: SubmitOptions): StructuredToolInterface {
    let sentToLookAgain = false;
    let emptyFilterReturned = false;

    return makeTool(
      async ({ sql, measures, assumptions, cannotAnswer, substitution }: z.infer<typeof submitSchema>) => {
        const startedAt = Date.now();
        const checks: SubmitChecks = { readOnly: 'not_run', datasetsOnly: 'not_run', joins: 'not_run', fanOut: 'not_run', metrics: 'not_run', emptyResult: 'not_run' };
        let rows: { rowCount: number; truncated: boolean } | null = null;
        const done = (outcome: SubmitCallRecord['outcome'], text: string) => {
          report(
            { tool: 'submit', outcome, sql: sql ?? null, ...(cannotAnswer && !sql ? { reason: cannotAnswer.reason } : {}), rowCount: rows?.rowCount ?? null, truncated: rows?.truncated ?? false, checks },
            startedAt,
          );
          return text;
        };
        const accept = (accepted: AcceptedSubmit) => {
          submit.onAccepted(accepted);
          return done('accepted', wrapAsData({ accepted: true }, INVESTIGATION_DATA_PREAMBLE));
        };
        const reject = (code: SubmitRejectionCode | 'limit_reached', names: string[], message: string) =>
          done(code, wrapAsData({ accepted: false, code, names, message }, INVESTIGATION_DATA_PREAMBLE));
        const refuse = (refusal: CannotAnswerArtifact) => {
          submit.onAccepted({ kind: 'refused', cannotAnswer: refusal });
          return done('source_changed', wrapAsData({ accepted: false, code: 'source_changed', names: [], message: 'It needs data that changed in the source.' }, INVESTIGATION_DATA_PREAMBLE));
        };

        if (!mayRun() || !budget.tryUse('submit')) return reject('limit_reached', [], LIMIT_MESSAGE);
        if (Boolean(sql) === Boolean(cannotAnswer)) return reject('invalid_arguments', [], 'Give either `sql` or `cannotAnswer`, not both.');
        if (!sql) {
          if (searches === 0 && !sentToLookAgain) {
            sentToLookAgain = true;
            return reject('look_again_first', [], 'Call `retrieve` first, with other words for what is missing. Then submit again.');
          }
          // #962: the period is the agent's own, so its emptiness is no reason to refuse
          if (cannotAnswer!.reason === 'no_data_for_period' && submit.periodFromQuestion === false) {
            return reject('period_not_asked', [], NO_PERIOD_REFUSAL_MESSAGE);
          }
          const nearest = nearestOf(cannotAnswer!);
          return accept({ kind: 'cannot_answer', reason: cannotAnswer!.reason, missing: cannotAnswer!.missing, assumptions, ...(nearest ? { nearest } : {}) });
        }

        const { discoveryService, connection } = options;
        const { pack } = workingPack;
        // #1140: a measure used in place of the one asked for is recorded, never silent
        const declared =
          substitution && shortLine(substitution.asked) && shortLine(substitution.used)
            ? {
                asked: shortLine(substitution.asked),
                used: shortLine(substitution.used),
                ...(substitution.basis && shortLine(substitution.basis) ? { basis: shortLine(substitution.basis) } : {}),
              }
            : null;
        try {
          // Checks 1 to 3: nothing is sent
          const checked = checkStatement({ sql, discoveryService, connection, sources: options.groundingSettings.sources, pack });
          Object.assign(checks, checked.checks);
          if (!checked.ok) return reject(checked.rejection.code, checked.rejection.relations, checked.rejection.message);
          for (const name of checked.datasets) workingPack.used.add(name.toLowerCase());

          // Checks 4 and 5: nothing is sent
          const { datasets, relationships } = checked;
          const answer = checkAnswer({ sql, measures, datasets, relationships, connection, pack, metricConformance: submit.guards.metricConformance?.enabled === true });
          Object.assign(checks, answer.checks);
          if (answer.rejection) return reject(answer.rejection.code, answer.rejection.names, answer.rejection.message);

          // The source changes guard, before the statement is sent and again when it fails
          let broken: CannotAnswerArtifact | null = null;
          const needsBroken = async (error: string | null) => {
            broken = (await submit.sourceChanges?.({ sql, datasets, relationships }, error)) ?? null;
            return broken !== null;
          };
          if (await needsBroken(null)) return refuse(broken!);

          // Checks 6 and 7
          const ran = await runStatement({
            sql,
            discoveryService,
            connection,
            maxRows: submit.rowCap,
            bounds,
            ...(submit.onExecuted ? { onExecuted: submit.onExecuted } : {}),
            ...(submit.onFailure ? { onFailure: submit.onFailure } : {}),
            ...(submit.sourceChanges ? { refuse: (_sql, error) => needsBroken(error) } : {}),
          });
          if (!ran.ok) {
            if (broken) return refuse(broken);
            return reject(ran.code, ran.relations, ran.code === 'limit_reached' ? LIMIT_MESSAGE : ran.message);
          }
          const { result } = ran.outcome;
          rows = { rowCount: result.rowCount, truncated: result.truncated === true };

          // Checks 8 and 9
          const examined = await withinRun(bounds, () =>
            examineResult({
              sql,
              result,
              datasets: pack.datasets.filter((d) => datasets.includes(d.name)),
              pack,
              groupByColumns: answer.groupByColumns,
              connection,
              discoveryService,
              guards: submit.guards,
              denyPatterns: options.denyPatterns,
              today: submit.today,
              todayZone: submit.todayZone,
              maxRows: submit.rowCap,
              ...(submit.onProbeExecuted ? { onExecuted: submit.onProbeExecuted } : {}),
            }),
          ).catch((error): ResultExamination => {
            // The rows are there: the finding keeps them, and says that this check did not finish
            if (!isStopped(error)) logger.warn(`Investigation tool submit could not check a result for ontology ${options.ontologyId}: ${error instanceof Error ? error.constructor.name : 'error'}`);
            return { outcome: 'inconclusive', emptyFilters: [], probe: null, periodCoverage: null };
          });
          checks.emptyResult = examined.outcome;
          if (examined.emptyFilters.length > 0 && !emptyFilterReturned) {
            emptyFilterReturned = true;
            return reject(
              'empty_filter',
              examined.emptyFilters,
              'The result is empty: no row matches the filter on these columns alone. Look up the stored values and correct the filter. If the filter is right, submit the same statement again.',
            );
          }
          return accept({
            kind: 'statement',
            sql,
            measures,
            assumptions,
            datasets,
            relationships,
            answer,
            checks,
            result,
            emptyResultProbe: examined.probe,
            periodCoverage: submit.periodFromQuestion === false ? asAssumedPeriod(examined.periodCoverage) : examined.periodCoverage,
            ...(declared ? { substitution: declared } : {}),
          });
        } catch (error) {
          logger.warn(`Investigation tool submit failed for ontology ${options.ontologyId}: ${error instanceof Error ? error.constructor.name : 'error'}`);
          return reject('execution_failed', [], 'The statement could not be checked or run.');
        }
      },
      {
        name: 'submit',
        description:
          'Finish. Give the one read-only SELECT that answers the sub-question, or `cannotAnswer` with the reason. ' +
          'When the measure asked for does not exist but your calls showed one close to it, name it in `cannotAnswer.nearest`; leave that out when nothing close exists. ' +
          'The statement is checked and run. When it is not accepted you get the reason: correct it and submit again.',
        schema: submitSchema,
      },
    );
  }
}
