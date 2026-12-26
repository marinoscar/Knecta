/**
 * The Ontology Doctor (epic #565; design record docs/research/ontology-doctor.md):
 * typed calls for `/api/ontologies/:id/doctor`. Reading needs
 * `ontologies:read`, starting and cancelling a run `ontologies:write`.
 *
 * A finding holds names, codes, counts and type names only: never a data
 * value, question text or SQL. The types mirror `doctor.types.ts` of the API.
 */
import type { JobProgressView } from '../types/jobProgress';
import { api, ApiError } from './api';

export type DoctorTier = 'quick' | 'full';
export type DoctorTrigger = 'manual' | 'schedule' | 'model_change' | 'rebuild';
export type DoctorRunStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
export type DoctorVerdict = 'healthy' | 'needs_attention' | 'needs_treatment';

/** Worst first, as the API orders findings. */
export const DOCTOR_SEVERITIES = ['breaking', 'degraded', 'inconclusive', 'info'] as const;
export type DoctorSeverity = (typeof DOCTOR_SEVERITIES)[number];

/** The layers in the order they are examined. */
export const DOCTOR_LAYERS = ['warehouse', 'semantic_model', 'business_ontology', 'verified_queries'] as const;
export type DoctorLayer = (typeof DOCTOR_LAYERS)[number];

export type DoctorLayerStatus = 'ok' | 'issues' | 'inconclusive' | 'skipped';

export interface DoctorLayerSummary {
  layer: DoctorLayer;
  status: DoctorLayerStatus;
  /** Tables, elements, concepts or queries really checked. */
  checked: number;
  /** `code` or `code:<count>`. */
  notes?: string[];
  /** Its open findings that no other finding explains. */
  openFindings?: DoctorCounts;
}

export const DOCTOR_FINDING_CODES = [
  'table_removed',
  'column_removed',
  'column_type_changed',
  'table_unreadable',
  'catalog_unsupported_engine',
  'connection_unavailable',
  'new_table',
  'new_column',
  'query_table_removed',
  'query_dry_run_failed',
  'query_dry_run_inconclusive',
  'query_not_read_only',
  'query_unreadable',
  'query_column_missing',
  'query_column_type_changed',
  'query_new_column',
  'model_schema_invalid',
  'model_rule_broken',
  'metric_unresolved',
  'computed_field_unresolved',
  'relationship_check_failed',
  'metric_check_failed',
  'relationship_check_inconclusive',
  'metric_check_inconclusive',
  'ontology_not_ready',
  'ontology_out_of_date',
  'concept_mapping_broken',
  'projection_stale',
  'value_index_field_failed',
  'graph_out_of_sync',
  'graph_unreachable',
  'verified_query_will_fail',
  'verified_query_disabled',
  'relationship_proof_failed',
  'relationship_orphan_rows',
  'relationship_proof_inconclusive',
  'metric_dry_run_failed',
  'metric_dry_run_inconclusive',
  'metric_null_for_groups',
  'verified_query_dry_run_failed',
  'verified_query_dry_run_inconclusive',
  'query_key_not_unique',
  'query_key_inconclusive',
  'examination_incomplete',
] as const;
export type DoctorFindingCode = (typeof DOCTOR_FINDING_CODES)[number];

export type DoctorSubjectKind =
  | 'table'
  | 'column'
  | 'dataset'
  | 'field'
  | 'relationship'
  | 'metric'
  | 'concept'
  | 'verified_query'
  | 'ontology';

export interface DoctorSubject {
  kind: DoctorSubjectKind;
  /** column and field: `dataset.name`; metric: `name` or `dataset::name`; verified query: its id. */
  key: string;
  dataset?: string;
  field?: string;
  source?: string;
}

export interface DoctorRef {
  kind: DoctorSubjectKind;
  key: string;
  name: string;
}

export interface DoctorAffects {
  fields: DoctorRef[];
  relationships: DoctorRef[];
  metrics: DoctorRef[];
  concepts: DoctorRef[];
  verifiedQueries: DoctorRef[];
  valueIndexFields: DoctorRef[];
}

export type TreatmentAction =
  | 'remap_field'
  | 'remove_field'
  | 'remove_dataset'
  | 'edit_field'
  | 'edit_metric'
  | 'edit_model'
  | 'edit_query'
  | 'choose_key'
  | 'regenerate_datasets'
  | 'add_tables'
  | 'review_relationship'
  | 'rebuild_ontology'
  | 'open_concept_mapping'
  | 'edit_verified_query'
  | 'revalidate_verified_query'
  | 'refresh_value_index'
  | 'grant_read_access'
  | 'change_query_input'
  | 'test_connection'
  | 'open_model_validation'
  | 'rerun_checkup'
  | 'none';

export interface TreatmentOption {
  action: TreatmentAction;
  params: Record<string, string | string[]>;
}

export interface Treatment extends TreatmentOption {
  alternatives: TreatmentOption[];
}

export type DoctorEvidence = Record<string, number | string | boolean | string[]>;

export interface DoctorFinding {
  id: string;
  fingerprint: string;
  code: DoctorFindingCode;
  severity: DoctorSeverity;
  layer: DoctorLayer;
  subject: DoctorSubject;
  /** Business concepts it belongs to; [] is the whole ontology. */
  concepts: string[];
  affects: DoctorAffects;
  evidence: DoctorEvidence;
  causedBy: string | null;
  carriedFromRunId: string | null;
  carriedFromCheckedAt: string | null;
  treatment: Treatment;
  firstSeenAt: string;
  /** In force now, on a finding of the latest completed run; `byUserId` is null once that user was deleted. */
  acknowledged: { until: string; byUserId: string | null } | null;
  /** The completed run before this one does not have it. */
  isNew?: boolean;
  /** Findings this one explains; they are not listed on their own. */
  foldedCount: number;
}

export type DoctorCounts = Record<DoctorSeverity, number>;

export interface DoctorRunSummary {
  id: string;
  tier: DoctorTier;
  trigger: DoctorTrigger;
  status: DoctorRunStatus;
  verdict: DoctorVerdict | null;
  counts: DoctorCounts;
  layers: DoctorLayerSummary[];
  errorCode: string | null;
  /** `{ id: null, name: "Schedule" }` for a scheduled run; null for another automatic run, and once the person was deleted. */
  startedBy: { id: string | null; name: string } | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  durationMs: number | null;
  affectedConcepts: number;
  /** The steps, kept when the run ends; null for a run recorded before runs kept them. Absent in a fixture only. */
  progress?: JobProgressView | null;
}

export interface DoctorLiveRun {
  runId: string;
  tier: DoctorTier;
  trigger: DoctorTrigger;
  status: DoctorRunStatus;
  progress: JobProgressView | null;
  startedAt: string | null;
}

export interface DoctorOverview {
  enabled: boolean;
  /** The latest completed run. */
  latest: DoctorRunSummary | null;
  /** The newest ended run, when it failed after `latest`. */
  previousFailure: { runId: string; tier?: DoctorTier; errorCode: string | null; finishedAt: string | null } | null;
  live: DoctorLiveRun | null;
  nextRunAt?: string | null;
}

export interface DoctorFindingGroup {
  /** null: the whole ontology. */
  concept: string | null;
  domain: string | null;
  count: number;
}

export interface DoctorFindingPage {
  items: DoctorFinding[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  counts: DoctorCounts;
  /** Of the concepts of this page's `items` only; each count covers every page. */
  groups: DoctorFindingGroup[];
}

export interface DoctorFindingDetailResponse extends DoctorFinding {
  folded: DoctorFinding[];
  domain: string | null;
  resolved: { verifiedQueries: { id: string; question: string }[]; concepts: { name: string; domain: string | null }[] };
}

export interface DoctorRunPage {
  items: DoctorRunSummary[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface DoctorFindingQuery {
  severity?: DoctorSeverity[];
  layer?: DoctorLayer;
  /** A concept name, or `~whole` for the findings of the whole ontology. */
  concept?: string;
  acknowledged?: boolean;
  page?: number;
  pageSize?: number;
}

/** Findings read at a time; "Show more" reads the next page. */
export const DOCTOR_FINDINGS_PAGE_SIZE = 50;

const base = (ontologyId: string) => `/ontologies/${ontologyId}/doctor`;

export function getDoctorOverview(ontologyId: string): Promise<DoctorOverview> {
  return api.get<DoctorOverview>(base(ontologyId));
}

export function startDoctorRun(ontologyId: string, tier: DoctorTier): Promise<{ runId: string; status: 'queued' }> {
  return api.post<{ runId: string; status: 'queued' }>(`${base(ontologyId)}/runs`, { tier });
}

export function cancelDoctorRun(ontologyId: string, runId: string): Promise<{ runId: string; status: 'cancelling' }> {
  return api.post<{ runId: string; status: 'cancelling' }>(`${base(ontologyId)}/runs/${runId}/cancel`);
}

export function listDoctorRuns(ontologyId: string, page = 1, pageSize = 50): Promise<DoctorRunPage> {
  return api.get<DoctorRunPage>(`${base(ontologyId)}/runs?page=${page}&pageSize=${pageSize}`);
}

export function getDoctorRun(ontologyId: string, runId: string): Promise<DoctorRunSummary & { progress: JobProgressView | null }> {
  return api.get<DoctorRunSummary & { progress: JobProgressView | null }>(`${base(ontologyId)}/runs/${runId}`);
}

export function listDoctorFindings(ontologyId: string, runId: string, query: DoctorFindingQuery = {}): Promise<DoctorFindingPage> {
  const params = new URLSearchParams();
  for (const s of query.severity ?? []) params.append('severity', s);
  if (query.layer) params.set('layer', query.layer);
  if (query.concept !== undefined) params.set('concept', query.concept);
  if (query.acknowledged !== undefined) params.set('acknowledged', String(query.acknowledged));
  params.set('page', String(query.page ?? 1));
  params.set('pageSize', String(query.pageSize ?? DOCTOR_FINDINGS_PAGE_SIZE));
  return api.get<DoctorFindingPage>(`${base(ontologyId)}/runs/${runId}/findings?${params.toString()}`);
}

export function getDoctorFinding(ontologyId: string, runId: string, findingId: string): Promise<DoctorFindingDetailResponse> {
  return api.get<DoctorFindingDetailResponse>(`${base(ontologyId)}/runs/${runId}/findings/${findingId}`);
}

/** Leaves a finding of the latest completed run out of the verdict and the counts for 1 to 30 days. */
export function acknowledgeDoctorFinding(ontologyId: string, fingerprint: string, days: number): Promise<{ fingerprint: string; until: string }> {
  return api.put<{ fingerprint: string; until: string }>(`${base(ontologyId)}/acknowledgements/${encodeURIComponent(fingerprint)}`, { days });
}

export function removeDoctorAcknowledgement(ontologyId: string, fingerprint: string): Promise<void> {
  return api.delete<void>(`${base(ontologyId)}/acknowledgements/${encodeURIComponent(fingerprint)}`);
}

/** Words for an acknowledgement that could not be changed. */
export function acknowledgementErrorMessage(err: unknown): string {
  if (err instanceof ApiError && err.status === 404) return 'The latest check-up no longer lists this finding.';
  return err instanceof Error ? err.message : 'The acknowledgement could not be changed.';
}

/** The check-ups of one ontology that start by themselves (OD.13). */
export interface DoctorScheduleSwitches {
  quickEnabled: boolean;
  fullEnabled: boolean;
  onChangeEnabled: boolean;
  emailEnabled: boolean;
}

export interface DoctorSchedule extends DoctorScheduleSwitches {
  /** Whether this deployment can send email. */
  emailAvailable: boolean;
  /** The times are system settings, the same for every ontology: `HH:mm` in its zone. */
  quickTime: string;
  quickTimeZone: string;
  /** 0 is Sunday, a weekday in `fullTimeZone`. */
  fullWeekday: number;
  fullTime: string;
  fullTimeZone: string;
  /** null: none is planned. */
  nextQuickAt: string | null;
  nextFullAt: string | null;
}

export function getDoctorSchedule(ontologyId: string): Promise<DoctorSchedule> {
  return api.get<DoctorSchedule>(`${base(ontologyId)}/schedule`);
}

/** Takes all four switches. */
export function putDoctorSchedule(ontologyId: string, switches: DoctorScheduleSwitches): Promise<DoctorSchedule> {
  return api.put<DoctorSchedule>(`${base(ontologyId)}/schedule`, switches);
}

/** One of the two schedules of all ontologies, as stored (TZ.9, #1159). */
export interface DoctorGlobalScheduleEntry {
  /** `HH:mm` in `timeZone`. */
  time: string;
  timeZone: string;
  /** `default`: nobody has set this schedule. */
  source: 'default' | 'set';
  changedBy: { id: string; displayName: string | null } | null;
  changedAt: string | null;
  nextRunAt: string;
  utcTime: string;
}

export interface DoctorGlobalSchedule {
  enabled: boolean;
  quick: DoctorGlobalScheduleEntry;
  /** `weekday` 0 is Sunday, in `timeZone`. */
  full: DoctorGlobalScheduleEntry & { weekday: number; utcWeekday: number };
}

/** When a schedule that is not saved yet would run next. */
export interface DoctorSchedulePreview {
  nextRunAt: string;
  utcTime: string;
  utcWeekday: number;
  /** A clock change moves the next run (`skipped`) or its clock time occurs twice (`repeated`). */
  adjusted: 'none' | 'skipped' | 'repeated';
}

/** Needs `system_settings:read`. */
export function getGlobalDoctorSchedule(): Promise<DoctorGlobalSchedule> {
  return api.get<DoctorGlobalSchedule>('/ontology-doctor/schedule');
}

/** Saves nothing. `weekday` absent: every day. */
export function previewDoctorSchedule(time: string, timeZone: string, weekday?: number): Promise<DoctorSchedulePreview> {
  const query = new URLSearchParams({ time, timeZone });
  if (weekday !== undefined) query.set('weekday', String(weekday));
  return api.get<DoctorSchedulePreview>(`/ontology-doctor/schedule/preview?${query.toString()}`);
}

/** Words for a run that could not be started or cancelled, by the API's code. */
export function doctorErrorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.code === 'DOCTOR_RUNNING') return 'A check-up of this ontology is already running.';
    if (err.code === 'ONTOLOGY_BUILDING') return 'The ontology is being built. Run the check-up when it is ready.';
    if (err.code === 'DOCTOR_DISABLED') return 'The Doctor is switched off in Administration.';
    if (err.code === 'DOCTOR_NOT_LIVE') return 'This check-up has already ended.';
  }
  return err instanceof Error ? err.message : 'The check-up could not be started.';
}
