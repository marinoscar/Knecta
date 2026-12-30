import { Annotation } from '@langchain/langgraph';
import { OSIDataset, OSIRelationship, OSIMetric, OSIAIContext } from './osi/types';
import { ForeignKeyInfo } from '../../connections/drivers/driver.interface';
import { RelationshipCandidate } from './types/relationship-candidate';
import type { FailedTable, RunDescribeReport, RunPhaseReport, RunReviewReport, RunValidationReport } from './report/run-report';
import type { TableProfile } from './profile/table-profile';
import type { ProposedRelationship } from './relationships/relationship-proposals';
import type { RelationshipOutcome, RunRelationshipsDetail } from './relationships/relationship-outcome';
import type { MetricOutcome, ProposedMetric } from './metrics/metric-checks';
import type { MetricsProposalReport, RunRepairsReport } from './report/run-report';
import type { VerifyFinding } from './verify/verify-findings';
import type { RegenerationContext } from '../regeneration/regeneration-types';
import type { RunSource, RunTable } from '../sources/run-sources';
import type { SourceScope } from '../sources/dataset-source';
import type { RunEvidenceReport } from '../evidence/collect-run-evidence';
import type { HistoryRead } from '../evidence/history-claims';
import type { ObservedUsage } from '../evidence/observed-usage';
import type { GivenCall, GivenSection } from '../context/given-context';
import type { RunCallContext } from '../context/run-call-context';
import type { DomainProposal } from './nodes/suggest-domains';

export const AgentState = Annotation.Root({
  // Input context
  userId: Annotation<string>,
  // #644: the sources of the model the run stores, and the source and database of each table
  sources: Annotation<RunSource[]>({
    reducer: (_, next) => next,
    default: () => [],
  }),
  tables: Annotation<RunTable[]>({
    reducer: (_, next) => next,
    default: () => [],
  }),
  // The names of `tables` ("schema.table"), as progress and the report show them
  selectedTables: Annotation<string[]>,
  runId: Annotation<string>,

  // User-provided context
  modelName: Annotation<string | null>({
    reducer: (_, next) => next,
    default: () => null,
  }),
  instructions: Annotation<string | null>({
    reducer: (_, next) => next,
    default: () => null,
  }),
  // SCE.5: what each model call reads of the context (`read_context`); without it the calls read `instructions`
  context: Annotation<RunCallContext | null>({
    reducer: (_, next) => next,
    default: () => null,
  }),
  osiSpecText: Annotation<string>({
    reducer: (_, next) => next,
    default: () => '',
  }),

  // SMQ.6: evidence per selected table (profile_tables). Holds sample values
  // and min/max for the describe prompt: never logged or written to the report.
  tableProfiles: Annotation<TableProfile[]>({
    reducer: (_, next) => next,
    default: () => [],
  }),

  // SMQ.6: describe_datasets counters and the fields left for review
  describeReport: Annotation<RunDescribeReport | null>({
    reducer: (_, next) => next,
    default: () => null,
  }),

  // Per-table results (profile_tables and describe_datasets)
  datasets: Annotation<OSIDataset[]>({
    reducer: (_, next) => next,
    default: () => [],
  }),
  foreignKeys: Annotation<(ForeignKeyInfo & SourceScope)[]>({
    reducer: (_, next) => next,
    default: () => [],
  }),
  tableMetrics: Annotation<OSIMetric[][]>({
    reducer: (_, next) => next,
    default: () => [],
  }),
  failedTables: Annotation<string[]>({
    reducer: (_, next) => next,
    default: () => [],
  }),

  // SMQ.2: why each failed table failed (reason code and short message)
  failedTableDetails: Annotation<FailedTable[]>({
    reducer: (_, next) => next,
    default: () => [],
  }),

  // Relationship discovery results (from discover_relationships node)
  relationshipCandidates: Annotation<RelationshipCandidate[]>({
    reducer: (_, next) => next,
    default: () => [],
  }),

  // SMQ.2: candidates rejected by the value-overlap check
  rejectedRelationshipCandidates: Annotation<number>({
    reducer: (_, next) => next,
    default: () => 0,
  }),

  // SMQ.7: junction (bridge) tables found among the candidates (`schema.table`)
  junctionTables: Annotation<string[]>({
    reducer: (_, next) => next,
    default: () => [],
  }),

  // SMQ.7: relationships to prove (picked candidates, declared keys, model proposals)
  relationshipProposals: Annotation<ProposedRelationship[]>({
    reducer: (_, next) => next,
    default: () => [],
  }),

  // SMQ.7: one outcome per proposal (prove_relationships): element rows and the report
  relationshipOutcomes: Annotation<RelationshipOutcome[]>({
    reducer: (_, next) => next,
    default: () => [],
  }),

  // SMQ.7: selection and proof counts for the run report
  relationshipDetail: Annotation<RunRelationshipsDetail | null>({
    reducer: (prev, next) => (next === null ? null : { ...(prev ?? {}), ...next }),
    default: () => null,
  }),

  // Model assembly results
  relationships: Annotation<OSIRelationship[]>({
    reducer: (_, next) => next,
    default: () => [],
  }),
  modelMetrics: Annotation<OSIMetric[]>({
    reducer: (_, next) => next,
    default: () => [],
  }),
  modelAiContext: Annotation<OSIAIContext | null>({
    reducer: (_, next) => next,
    default: () => null,
  }),

  // SMQ.8: propose_metrics answer and check_metrics outcomes (expressions in
  // memory only: never logged or written to the report)
  proposedMetrics: Annotation<ProposedMetric[]>({
    reducer: (_, next) => next,
    default: () => [],
  }),
  metricsProposal: Annotation<MetricsProposalReport | null>({
    reducer: (_, next) => next,
    default: () => null,
  }),
  metricOutcomes: Annotation<MetricOutcome[]>({
    reducer: (_, next) => next,
    default: () => [],
  }),

  // SMQ.19: suggest_domains result (new domains, domain per dataset, report);
  // assemble_model writes it into the document
  domainProposal: Annotation<DomainProposal | null>({
    reducer: (_, next) => next,
    default: () => null,
  }),

  // Generated model
  semanticModel: Annotation<Record<string, unknown> | null>({
    reducer: (_, next) => next,
    default: () => null,
  }),

  // SMQ.2: structural validation and review outcome (verify_model, SMQ.9)
  validation: Annotation<RunValidationReport | null>({
    reducer: (_, next) => next,
    default: () => null,
  }),
  review: Annotation<RunReviewReport | null>({
    reducer: (_, next) => next,
    default: () => null,
  }),

  // SMQ.9: findings of verify_model (with the reviewer's suggested fixes, in
  // memory only: never logged), how many verify passes ran, and the single
  // repair pass
  verifyFindings: Annotation<VerifyFinding[]>({
    reducer: (_, next) => next,
    default: () => [],
  }),
  verifyPasses: Annotation<number>({
    reducer: (_, next) => next,
    default: () => 0,
  }),
  repairAttempted: Annotation<boolean>({
    reducer: (_, next) => next,
    default: () => false,
  }),
  repairs: Annotation<RunRepairsReport | null>({
    reducer: (_, next) => next,
    default: () => null,
  }),

  // SMQ.16: set for a run that regenerates part of an existing model; null for a new model
  regeneration: Annotation<RegenerationContext | null>({
    reducer: (_, next) => next,
    default: () => null,
  }),
  // SMQ.16: the run's own partial document (datasets in scope, relationships
  // touching them, metrics when asked) before it was merged into the model
  regenerationGenerated: Annotation<Record<string, unknown> | null>({
    reducer: (_, next) => next,
    default: () => null,
  }),
  // SMQ.16: element ids (`kind:key`) whose content this run produced in the merged document
  regenerationOwned: Annotation<string[]>({
    reducer: (_, next) => next,
    default: () => [],
  }),

  // #644: milliseconds each step spent reading a source, added up per source key
  sourceDurations: Annotation<Record<string, number>>({
    reducer: (prev, next) => {
      const sum = { ...(prev ?? {}) };
      for (const [key, ms] of Object.entries(next ?? {})) sum[key] = (sum[key] ?? 0) + ms;
      return sum;
    },
    default: () => ({}),
  }),

  // SCE.13: what the run read from views, SQL files and query history, in counts; null when the step was skipped
  evidence: Annotation<RunEvidenceReport | null>({
    reducer: (_, next) => next,
    default: () => null,
  }),

  // SCE.15: how what the run read of the query histories joins its model (ids, table names and times)
  historyReads: Annotation<HistoryRead[]>({
    reducer: (_, next) => next,
    default: () => [],
  }),

  // SCE.14: the claims of the run, for candidates, prompts and provenance. Content: never logged or written to the report
  usage: Annotation<ObservedUsage[]>({
    reducer: (_, next) => next,
    default: () => [],
  }),
  // SCE.14: the context of the run and the tables each part names (ids and names, no text), for the provenance
  contextGiven: Annotation<GivenSection[]>({
    reducer: (_, next) => next,
    default: () => [],
  }),

  // SCE.14: what each model call that makes elements was given of it
  calls: Annotation<GivenCall[]>({
    reducer: (prev, next) => [...(prev ?? []), ...(next ?? [])],
    default: () => [],
  }),

  // SMQ.2: one entry per finished phase (appended by the phase wrapper in graph.ts)
  phases: Annotation<RunPhaseReport[]>({
    reducer: (prev, next) => [...(prev ?? []), ...(next ?? [])],
    default: () => [],
  }),

  // Token tracking
  tokensUsed: Annotation<{ prompt: number; completion: number; total: number }>({
    reducer: (_, next) => next,
    default: () => ({ prompt: 0, completion: 0, total: 0 }),
  }),

  // Run tracking
  semanticModelId: Annotation<string | null>({
    reducer: (_, next) => next,
    default: () => null,
  }),
  // Ossie schema result of the stored document (SMQ.4), set by verify_model
  specValidation: Annotation<{
    specVersion: string;
    valid: boolean;
    problems: Array<{ pointer: string; message: string }>;
    validatedAt: string;
  } | null>({
    reducer: (_, next) => next,
    default: () => null,
  }),
  error: Annotation<string | null>({
    reducer: (_, next) => next,
    default: () => null,
  }),
});

export type AgentStateType = typeof AgentState.State;
