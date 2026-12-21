import { Annotation } from '@langchain/langgraph';
import { OSIDataset, OSIRelationship, OSIMetric, OSIAIContext } from './osi/types';
import { ForeignKeyInfo } from '../../connections/drivers/driver.interface';
import { RelationshipCandidate } from './types/relationship-candidate';
import type { FailedTable, RunDescribeReport, RunPhaseReport, RunReviewReport, RunValidationReport } from './report/run-report';
import type { TableProfile } from './profile/table-profile';
import type { ProposedRelationship } from './relationships/relationship-proposals';
import type { RelationshipOutcome, RunRelationshipsDetail } from './relationships/relationship-outcome';
import type { MetricOutcome, ProposedMetric } from './metrics/metric-checks';
import type { MetricsProposalReport } from './report/run-report';

export const AgentState = Annotation.Root({
  // Input context
  connectionId: Annotation<string>,
  userId: Annotation<string>,
  databaseName: Annotation<string>,
  selectedSchemas: Annotation<string[]>,
  selectedTables: Annotation<string[]>,   // format: "schema.table"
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
  foreignKeys: Annotation<ForeignKeyInfo[]>({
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

  // Generated model
  semanticModel: Annotation<Record<string, unknown> | null>({
    reducer: (_, next) => next,
    default: () => null,
  }),

  // SMQ.2: structural validation and quality review outcome (validate_model)
  validation: Annotation<RunValidationReport | null>({
    reducer: (_, next) => next,
    default: () => null,
  }),
  review: Annotation<RunReviewReport | null>({
    reducer: (_, next) => next,
    default: () => null,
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
  // Ossie schema result of the stored document (SMQ.4), set by validate_model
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
