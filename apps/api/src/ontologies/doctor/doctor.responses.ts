import { z } from 'zod';
import { JobProgressSchema, JobStartedBySchema, JobStepSchema } from '../../common/jobs/job-progress.responses';
import { component, pageOf, deprecated } from '../../openapi/response-schema';

export const DoctorCountsSchema = component(
  'DoctorCounts',
  z.object({
    info: z.number(),
    inconclusive: z.number(),
    breaking: z.number(),
    degraded: z.number(),
  }),
);

export const DoctorLayerResultSchema = component(
  'DoctorLayerResult',
  z.object({
    openFindings: DoctorCountsSchema,
    layer: z.enum(['warehouse', 'semantic_model', 'business_ontology', 'verified_queries']),
    status: z.enum(['issues', 'ok', 'inconclusive', 'skipped']),
    checked: z.number().describe('How many things were really checked (tables, elements, concepts, queries).'),
    notes: z.array(z.string()).optional().describe('Codes, `code` or `code:<count>`; never a name, a data value, SQL or question text.'),
  }).describe('A layer with its open findings by severity: what the run stores and returns.'),
);

export const DoctorProgressSchema = component(
  'DoctorProgress',
  JobProgressSchema.extend({
    kind: z.string().describe('check_up_quick or check_up_full'),
    steps: z.array(JobStepSchema).describe('In order: loading, catalog, warehouse, semantic_model, business_ontology, verified_queries, proving_relationships, dry_running_metrics, dry_running_verified_queries, saving. A quick check-up has no proving_relationships, dry_running_metrics or dry_running_verified_queries, and only those three count items: keys of query datasets and relationships, metrics, verified queries.'),
    startedBy: JobStartedBySchema.nullable().describe('The person who started it; null for an automatic run'),
    errorCode: z.string().nullable().describe('Why the run failed: timeout, interrupted (its process stopped), internal_error or model_unreadable'),
    canCancel: z.boolean().describe('True while the run is live. Cancelling needs ontologies:write'),
    canRetry: z.boolean().describe('Always false: start a new check-up instead'),
  }).describe('The steps of a check-up, live or ended, with counts and percent.'),
);

/** `progress` of a run. */
const runProgress = () => DoctorProgressSchema.nullable().describe('Null for a run recorded before runs kept their steps.');

export const DoctorRunSummarySchema = component(
  'DoctorRunSummary',
  z.object({
    id: z.string(),
    tier: z.enum(['quick', 'full']),
    trigger: z.enum(['schedule', 'rebuild', 'manual', 'model_change']),
    status: z.enum(['failed', 'completed', 'cancelled', 'running', 'queued']),
    verdict: z.enum(['healthy', 'needs_attention', 'needs_treatment']).nullable(),
    counts: DoctorCountsSchema,
    layers: z.array(DoctorLayerResultSchema),
    errorCode: z.enum(['timeout', 'interrupted', 'internal_error', 'model_unreadable']).nullable(),
    startedBy: z.object({
      id: z.string().nullable(),
      name: z.string(),
    }).nullable().describe('The person who started it, or `Schedule` without an id; null for any other automatic run and once the person was deleted.'),
    createdAt: z.string(),
    startedAt: z.string().nullable(),
    finishedAt: z.string().nullable(),
    durationMs: z.number().nullable(),
    affectedConcepts: z.number(),
    progress: runProgress(),
  }),
);

export const DoctorOverviewSchema = component(
  'DoctorOverview',
  z.object({
    nextRunAt: z.string().nullable(),
    enabled: z.boolean(),
    latest: DoctorRunSummarySchema.nullable().describe('The latest completed run.'),
    previousFailure: z.object({
      runId: z.string(),
      tier: z.enum(['quick', 'full']),
      errorCode: z.enum(['timeout', 'interrupted', 'internal_error', 'model_unreadable']).nullable(),
      finishedAt: z.string().nullable(),
    }).nullable().describe('The newest ended run, when it failed after `latest`.'),
    live: z.object({
      runId: z.string(),
      tier: z.enum(['quick', 'full']),
      trigger: z.enum(['schedule', 'rebuild', 'manual', 'model_change']),
      status: z.enum(['failed', 'completed', 'cancelled', 'running', 'queued']),
      progress: runProgress(),
      startedAt: z.string().nullable(),
    }).nullable(),
  }),
);

export const DoctorRunStartedSchema = component(
  'DoctorRunStarted',
  z.object({
    runId: z.string(),
    status: z.literal('queued'),
  }),
);

export const DoctorRunPageSchema = component(
  'DoctorRunPage',
  z.object({
    ...pageOf(DoctorRunSummarySchema),
  }),
);

export const DoctorRunCancellingSchema = component(
  'DoctorRunCancelling',
  z.object({
    runId: z.string(),
    status: z.literal('cancelling'),
  }),
);

export const DoctorAcknowledgementSchema = component(
  'DoctorAcknowledgement',
  z.object({
    fingerprint: z.string(),
    until: z.string(),
  }),
);

export const DoctorScheduleSchema = component(
  'DoctorSchedule',
  z.object({
    emailAvailable: z.boolean().describe('Whether this deployment can send an email. When false, `emailEnabled` is stored and has no effect.'),
    quickTime: z.string().describe('HH:mm in quickTimeZone.'),
    quickTimeZone: z.string(),
    fullWeekday: z.number().describe('0 is Sunday; a weekday in fullTimeZone.'),
    fullTime: z.string().describe('HH:mm in fullTimeZone.'),
    fullTimeZone: z.string(),
    quickTimeUtc: deprecated(z.string().describe('The UTC clock of the next slot.'), 'Use quickTime and quickTimeZone.'),
    fullTimeUtc: deprecated(z.string().describe('The UTC clock of the next slot.'), 'Use fullTime and fullTimeZone.'),
    nextQuickAt: z.string().nullable().describe('Null when no quick check-up is scheduled.'),
    nextFullAt: z.string().nullable().describe('Null when no full examination is scheduled.'),
    quickEnabled: z.boolean(),
    fullEnabled: z.boolean(),
    onChangeEnabled: z.boolean(),
    emailEnabled: z.boolean(),
  }),
);

const globalScheduleShape = {
  time: z.string().describe('HH:mm in timeZone.'),
  timeZone: z.string(),
  source: z.enum(['default', 'set']).describe('`default`: nobody has set this schedule.'),
  changedBy: z
    .object({ id: z.string(), displayName: z.string().nullable() })
    .nullable()
    .describe('Null when no change is recorded or the account is gone.'),
  changedAt: z.string().nullable(),
  nextRunAt: z.string().describe('The next slot of the schedule; per ontology, the switches and runs still decide.'),
  utcTime: z.string().describe('The UTC clock of nextRunAt.'),
};

export const DoctorGlobalScheduleSchema = component(
  'DoctorGlobalSchedule',
  z.object({
    enabled: z.boolean(),
    quick: z.object(globalScheduleShape),
    full: z.object({
      ...globalScheduleShape,
      weekday: z.number().describe('0 is Sunday; a weekday in timeZone.'),
      utcWeekday: z.number().describe('The UTC weekday of nextRunAt.'),
    }),
  }),
);

export const DoctorSchedulePreviewSchema = component(
  'DoctorSchedulePreview',
  z.object({
    nextRunAt: z.string(),
    utcTime: z.string().describe('The UTC clock of nextRunAt.'),
    utcWeekday: z.number().describe('The UTC weekday of nextRunAt; 0 is Sunday.'),
    adjusted: z
      .enum(['none', 'skipped', 'repeated'])
      .describe('`skipped`: the clock time does not exist that day and the run is later; `repeated`: it occurs twice and runs the first time.'),
  }),
);

export const DoctorTreatmentOptionSchema = component(
  'DoctorTreatmentOption',
  z.object({
    action: z.enum(['none', 'remap_field', 'remove_field', 'remove_dataset', 'edit_field', 'edit_metric', 'edit_model', 'edit_query', 'choose_key', 'regenerate_datasets', 'add_tables', 'review_relationship', 'rebuild_ontology', 'open_concept_mapping', 'edit_verified_query', 'revalidate_verified_query', 'refresh_value_index', 'grant_read_access', 'change_query_input', 'test_connection', 'open_model_validation', 'rerun_checkup']),
    params: z.record(z.union([z.string(), z.array(z.string())])),
  }),
);

export const DoctorTreatmentSchema = component(
  'DoctorTreatment',
  z.object({
    alternatives: z.array(DoctorTreatmentOptionSchema),
    action: z.enum(['none', 'remap_field', 'remove_field', 'remove_dataset', 'edit_field', 'edit_metric', 'edit_model', 'edit_query', 'choose_key', 'regenerate_datasets', 'add_tables', 'review_relationship', 'rebuild_ontology', 'open_concept_mapping', 'edit_verified_query', 'revalidate_verified_query', 'refresh_value_index', 'grant_read_access', 'change_query_input', 'test_connection', 'open_model_validation', 'rerun_checkup']),
    params: z.record(z.union([z.string(), z.array(z.string())])),
  }),
);

export const DoctorSubjectSchema = component(
  'DoctorSubject',
  z.object({
    kind: z.enum(['table', 'ontology', 'dataset', 'field', 'relationship', 'metric', 'concept', 'verified_query', 'column']),
    key: z.string(),
    dataset: z.string().optional(),
    field: z.string().optional().describe('The field name, or the source column name of a `column` subject.'),
    source: z.string().optional().describe("The dataset's source table."),
    cause: z.string().optional().describe("What makes this finding another one than a finding of the same code on the same key: the stable cause, as codes and names (the tables that are gone, the reason and the engine's code of a failure, the rules that refuse a query). Part of the fingerprint when set (`findingFingerprint`); only the findings about a dataset query set it. Never text of the warehouse or of a query."),
  }).describe('What a finding is about. `key` is stable across runs (the fingerprint uses it) and matches the element key of `semantic_model_elements` where one exists: table = its source string; dataset, relationship, concept = the name; metric = the name, or `dataset::name` when it is declared on a dataset; column = `dataset.column`; field = `dataset.field`; verified query = its id; ontology = `ontology`, or for the graph check `graph` (not readable), `graph:physical` and `graph:business` (one finding per part). Build one with `doctorSubject`.'),
);

export const DoctorRefSchema = component(
  'DoctorRef',
  z.object({
    kind: z.enum(['table', 'ontology', 'dataset', 'field', 'relationship', 'metric', 'concept', 'verified_query', 'column']),
    key: z.string(),
    name: z.string(),
  }).describe('A dependent element. `name` of a verified query is its id: the question text is never stored.'),
);

export const DoctorAffectsSchema = component(
  'DoctorAffects',
  z.object({
    fields: z.array(DoctorRefSchema),
    relationships: z.array(DoctorRefSchema),
    metrics: z.array(DoctorRefSchema),
    concepts: z.array(DoctorRefSchema),
    verifiedQueries: z.array(DoctorRefSchema),
    valueIndexFields: z.array(DoctorRefSchema),
  }).describe('Everything that depends on a subject. Lists are deduplicated and sorted by key.'),
);

export const DoctorFindingSchema = component(
  'DoctorFinding',
  z.object({
    foldedCount: z.number().describe('How many findings are folded under this one.'),
    isNew: z.boolean().describe('The previous completed run does not have it. False without a previous run, and for a carried finding.'),
    id: z.string(),
    fingerprint: z.string().describe("sha256(code + '|' + subject.kind + ':' + subject.key), with '|' + subject.cause where the subject has one; stable across runs."),
    causedBy: z.string().nullable().describe('Fingerprint of the root finding that explains this one (folded).'),
    carriedFromRunId: z.string().nullable().describe('The full run a quick check-up carried this from.'),
    carriedFromCheckedAt: z.string().nullable().describe('Date of that full run.'),
    treatment: DoctorTreatmentSchema,
    firstSeenAt: z.string(),
    acknowledged: z.object({
      until: z.string(),
      byUserId: z.string().nullable(),
    }).nullable().describe('Set while an acknowledgement is in force; `byUserId` is null once that user was deleted.'),
    code: z.enum(['ontology_out_of_date', 'table_removed', 'column_removed', 'column_type_changed', 'table_unreadable', 'catalog_unsupported_engine', 'connection_unavailable', 'new_table', 'new_column', 'query_table_removed', 'query_dry_run_failed', 'query_dry_run_inconclusive', 'query_not_read_only', 'query_unreadable', 'query_column_missing', 'query_column_type_changed', 'query_new_column', 'model_schema_invalid', 'model_rule_broken', 'metric_unresolved', 'computed_field_unresolved', 'relationship_check_failed', 'metric_check_failed', 'relationship_check_inconclusive', 'metric_check_inconclusive', 'ontology_not_ready', 'concept_mapping_broken', 'projection_stale', 'value_index_field_failed', 'graph_out_of_sync', 'graph_unreachable', 'verified_query_will_fail', 'verified_query_disabled', 'relationship_proof_failed', 'relationship_orphan_rows', 'relationship_proof_inconclusive', 'metric_dry_run_failed', 'metric_dry_run_inconclusive', 'metric_null_for_groups', 'verified_query_dry_run_failed', 'verified_query_dry_run_inconclusive', 'query_key_not_unique', 'query_key_inconclusive', 'examination_incomplete']),
    severity: z.enum(['info', 'inconclusive', 'breaking', 'degraded']),
    layer: z.enum(['warehouse', 'semantic_model', 'business_ontology', 'verified_queries']),
    subject: DoctorSubjectSchema,
    concepts: z.array(z.string()).describe('Business concepts the finding belongs to, for grouping; [] = the whole ontology.'),
    affects: DoctorAffectsSchema,
    evidence: z.record(z.union([z.boolean(), z.string(), z.number(), z.array(z.string())])),
  }),
);

export const DoctorFindingPageSchema = component(
  'DoctorFindingPage',
  z.object({
    ...pageOf(DoctorFindingSchema),
    counts: DoctorCountsSchema.describe('Of the whole run, whatever the filters.'),
    groups: z.array(z.object({
      concept: z.string().nullable(),
      domain: z.string().nullable(),
      count: z.number(),
    })).describe("The concepts of this page's `items`, never those of the whole run: a run can touch thousands. Each count covers every page, under the severity, layer and acknowledged filters; a finding of two concepts counts in both."),
  }),
);

export const DoctorFindingDetailSchema = component(
  'DoctorFindingDetail',
  z.object({
    folded: z.array(DoctorFindingSchema),
    domain: z.string().nullable().describe('Domain of the first concept it belongs to.'),
    resolved: z.object({
      verifiedQueries: z.array(z.object({
        id: z.string(),
        question: z.string(),
      })),
      concepts: z.array(z.object({
        name: z.string(),
        domain: z.string().nullable(),
      })),
    }),
    foldedCount: z.number().describe('How many findings are folded under this one.'),
    isNew: z.boolean().describe('The previous completed run does not have it. False without a previous run, and for a carried finding.'),
    id: z.string(),
    fingerprint: z.string().describe("sha256(code + '|' + subject.kind + ':' + subject.key), with '|' + subject.cause where the subject has one; stable across runs."),
    causedBy: z.string().nullable().describe('Fingerprint of the root finding that explains this one (folded).'),
    carriedFromRunId: z.string().nullable().describe('The full run a quick check-up carried this from.'),
    carriedFromCheckedAt: z.string().nullable().describe('Date of that full run.'),
    treatment: DoctorTreatmentSchema,
    firstSeenAt: z.string(),
    acknowledged: z.object({
      until: z.string(),
      byUserId: z.string().nullable(),
    }).nullable().describe('Set while an acknowledgement is in force; `byUserId` is null once that user was deleted.'),
    code: z.enum(['ontology_out_of_date', 'table_removed', 'column_removed', 'column_type_changed', 'table_unreadable', 'catalog_unsupported_engine', 'connection_unavailable', 'new_table', 'new_column', 'query_table_removed', 'query_dry_run_failed', 'query_dry_run_inconclusive', 'query_not_read_only', 'query_unreadable', 'query_column_missing', 'query_column_type_changed', 'query_new_column', 'model_schema_invalid', 'model_rule_broken', 'metric_unresolved', 'computed_field_unresolved', 'relationship_check_failed', 'metric_check_failed', 'relationship_check_inconclusive', 'metric_check_inconclusive', 'ontology_not_ready', 'concept_mapping_broken', 'projection_stale', 'value_index_field_failed', 'graph_out_of_sync', 'graph_unreachable', 'verified_query_will_fail', 'verified_query_disabled', 'relationship_proof_failed', 'relationship_orphan_rows', 'relationship_proof_inconclusive', 'metric_dry_run_failed', 'metric_dry_run_inconclusive', 'metric_null_for_groups', 'verified_query_dry_run_failed', 'verified_query_dry_run_inconclusive', 'query_key_not_unique', 'query_key_inconclusive', 'examination_incomplete']),
    severity: z.enum(['info', 'inconclusive', 'breaking', 'degraded']),
    layer: z.enum(['warehouse', 'semantic_model', 'business_ontology', 'verified_queries']),
    subject: DoctorSubjectSchema,
    concepts: z.array(z.string()).describe('Business concepts the finding belongs to, for grouping; [] = the whole ontology.'),
    affects: DoctorAffectsSchema,
    evidence: z.record(z.union([z.boolean(), z.string(), z.number(), z.array(z.string())])),
  }),
);
