/**
 * Every word of the Excel screens (epic #1257): the steps, the job codes, the
 * row problems, the kinds of element. A code is never shown; an unknown one
 * gets a plain sentence. An ontology passes its own words (`ONTOLOGY_STEPS`,
 * `ONTOLOGY_CODES`) over these.
 */
import { ApiError } from '../../services/api';
import type { ExcelJob, ExcelJobKind, ExcelRowChange, ExcelRowProblem, ExcelKindCounts, ExcelReport } from '../../services/excelWorkbooks';
import type { JobProgressStep, JobProgressView } from '../../types/jobProgress';
import { isJobLive } from '../../types/jobProgress';
import type { ProgressStep } from '../../ui';

export const n = (value: number): string => value.toLocaleString('en-US');
export const plural = (value: number, one: string, many = `${one}s`): string => `${n(value)} ${value === 1 ? one : many}`;

export interface ExcelStepWords {
  title: string;
  detail?: string;
  /** What the count of the step counts: "Done · 165 items". */
  unit?: string;
}

export const EXCEL_STEPS: Record<string, ExcelStepWords> = {
  read_content: { title: 'Read the semantic model', detail: 'Tables, fields, relationships, metrics and domains', unit: 'item' },
  write_workbook: { title: 'Write the workbook', detail: 'Sheets, drop-down lists and checks' },
  store_file: { title: 'Keep it ready for you', detail: 'Kept for 24 hours' },
  read_file: { title: 'Read the workbook', detail: 'Five sheets', unit: 'row' },
  check_rows: { title: 'Check each row', detail: 'Names, lists and required cells', unit: 'row' },
  check_document: { title: 'Check the whole model', detail: 'Everything fits together' },
  look_up_tables: { title: 'Look up the tables', detail: 'On your connections, by name only', unit: 'table' },
  compare: { title: 'Compare with the model', detail: 'What would be added, changed and removed' },
  save: { title: 'Save the changes' },
  update_graph: { title: 'Update the graph' },
  read_model: { title: 'Read the semantic model', detail: 'Tables, fields, relationships and metrics', unit: 'table' },
  write_package: { title: 'Write the package', detail: 'One file with the ontology, its data links and its semantic model' },
};

/** The steps of an ontology that are worded unlike the semantic model's. */
/** Said beside "Download a blank template" of an ontology, which comes with example rows. */
export const TEMPLATE_EXAMPLES = 'The template has example rows, such as Sales order, Customer and Product. Replace them with your own.';

export const ONTOLOGY_STEPS: Record<string, ExcelStepWords> = {
  read_content: { title: 'Read the ontology', detail: 'Domains, concepts, attributes and relationships', unit: 'item' },
  read_file: { title: 'Read the workbook', detail: 'Domains, concepts, attributes and relationships', unit: 'row' },
  check_document: { title: 'Check the whole ontology', detail: 'Everything fits together' },
  compare: { title: 'Compare with the ontology', detail: 'What would be added, changed and removed' },
};

/** The steps of a YAML or JSON ontology file. */
export const FILE_STEPS: Record<string, ExcelStepWords> = {
  read_file: { title: 'Read the file', detail: 'The ontology and its data links', unit: 'concept' },
  check_document: { title: 'Check each concept', detail: 'Names, attributes, relationships and rules', unit: 'concept' },
  check_links: { title: 'Check the data links', detail: 'Do they fit the semantic model?' },
  compare: { title: 'Compare with the ontology', detail: 'What would be added, changed and removed' },
};

/** The steps of a YAML or JSON semantic model. */
export const MODEL_FILE_STEPS: Record<string, ExcelStepWords> = {
  read_file: { title: 'Read the file', detail: 'Tables, fields, relationships, metrics and domains' },
  check_document: { title: 'Check the whole model', detail: 'Everything fits together' },
};

export const UNKNOWN_STEP = 'Work on the file';

export const stepWords = (key: string, overrides?: Record<string, ExcelStepWords>): ExcelStepWords =>
  (overrides && Object.prototype.hasOwnProperty.call(overrides, key) ? overrides[key] : undefined) ??
  (Object.prototype.hasOwnProperty.call(EXCEL_STEPS, key) ? EXCEL_STEPS[key] : { title: UNKNOWN_STEP });

export const excelStepTitle = (key: string, overrides?: Record<string, ExcelStepWords>): string => stepWords(key, overrides).title;

/** Codes of a failed job or step, and of the refusals of its routes. */
export const EXCEL_CODES: Record<string, string> = {
  workbook_unreadable: 'This file could not be read as an Excel workbook. Save it as .xlsx in Excel and choose it again.',
  workbook_too_large: 'The workbook is too large. A workbook of at most 10 MB can be read.',
  workbook_too_complex: 'The workbook is too complex to read. Remove extra formulas, styles and sheets, and try again.',
  workbook_process_stopped: 'Reading the workbook stopped unexpectedly. Try again.',
  workbook_too_slow: 'Reading the workbook took too long. Try a smaller workbook.',
  workbook_not_knecta: 'This is not a Knecta workbook: none of its sheets is known. Export the model or download the blank template.',
  workbook_wrong_kind: 'This workbook is for something else. Choose the workbook made for this page.',
  document_unreadable: 'This file could not be read as YAML or JSON. Check its format and choose it again.',
  document_too_complex: 'The file is too complex to read. Remove repeated references and try again.',
  document_process_stopped: 'Reading the file stopped unexpectedly. Try again.',
  document_too_slow: 'Reading the file took too long. Try a smaller file.',
  version_stale: 'The model changed after the check, so nothing was saved. Check the file again.',
  subject_deleting: 'It is being deleted, so nothing was saved.',
  source_unavailable: 'A connection could not be reached. Try again when it answers.',
  import_refused: 'Knecta refused the changes, so nothing was saved. Check the file again.',
  write_too_slow: 'Saving took too long, so nothing was saved. Try again.',
  package_too_large: 'The package would be larger than 20 MB, so it was not made.',
  package_model_no_access: 'You cannot use the data model behind this ontology, so you cannot export them together.',
  PACKAGE_MODEL_NO_ACCESS: 'You cannot use the data model behind this ontology, so you cannot export them together.',
  not_needed: 'Not needed this time.',
  internal: 'Something went wrong on our side. Try again.',
  interrupted: 'The work was interrupted before it ended. Try again.',
  token_budget_exceeded: 'You reached your daily AI budget. Try again tomorrow.',
  TOKEN_BUDGET_EXCEEDED: 'You reached your daily AI budget. Try again tomorrow.',
  EXCEL_JOB_NOT_FOUND: 'This work is no longer kept. Start it again.',
  EXCEL_JOB_NOT_RUNNING: 'It has already ended, or is saving and can no longer be stopped.',
  EXCEL_FILE_NOT_READY: 'The workbook is not ready to download. Export it again.',
  CHECK_NOT_COMPLETED: 'The check of this file has not finished.',
  CHECK_HAS_PROBLEMS: 'The file still has rows to fix.',
  WORKBOOK_OUTDATED: 'The model changed after this file was exported. Look at the changes and tick the box.',
  MODEL_VERSION_STALE: 'The model changed after the check, so nothing was saved. Check the file again.',
  RUN_IN_PROGRESS: 'A run is working on this model. Wait for it to end and try again.',
  MODEL_EMPTY: 'This model has nothing to export yet.',
  SEMANTIC_MODEL_DELETING: 'This model is being deleted.',
  SEMANTIC_MODEL_NAME_TAKEN: 'A semantic model already has this name. Choose another one.',
  EXCEL_JOB_RUNNING: 'A workbook of yours is still being worked on. Wait for it to end, or stop it.',
  SOURCE_NOT_DISCOVERABLE: 'The tables of this connection cannot be listed. Choose another connection.',
  QUERY_DATASETS_DISABLED: 'Tables from a query are switched off.',
  LAYER_VERSION_STALE: 'The ontology changed after the check, so nothing was saved. Check the file again.',
  ONTOLOGY_BUILDING: 'The ontology is being built. Try again when the build has ended.',
  ONTOLOGY_DELETING: 'This ontology is being deleted.',
  BUSINESS_MODEL_EMPTY: 'This ontology has no concepts to export yet. Download a blank template instead.',
};

/** The codes whose sentence names the semantic model, said of an ontology. */
export const ONTOLOGY_CODES: Record<string, string> = {
  workbook_not_knecta: 'This is not a Knecta workbook: none of its sheets is known. Export the ontology or download the blank template.',
  version_stale: EXCEL_CODES.LAYER_VERSION_STALE,
  WORKBOOK_OUTDATED: 'The ontology changed after this file was exported. Look at the changes and tick the box.',
};

/** The same of an ontology's YAML or JSON file. */
export const ONTOLOGY_FILE_CODES: Record<string, string> = {
  ...ONTOLOGY_CODES,
  EXCEL_JOB_RUNNING: 'A file of yours is still being worked on. Wait for it to end, or stop it.',
  WORKBOOK_OUTDATED: 'The ontology changed after this file was exported. Look at the changes and tick the box.',
  CHECK_HAS_PROBLEMS: 'The file still has problems to fix.',
};

export const MODEL_FILE_CODES: Record<string, string> = {
  EXCEL_JOB_RUNNING: 'A file of yours is still being worked on. Wait for it to end, or stop it.',
  CHECK_HAS_PROBLEMS: 'The file still has problems to fix.',
};

export const UNKNOWN_CODE = 'The work could not be finished. Try again.';

const sentenceOf = (code: string, overrides?: Record<string, string>): string | undefined => {
  if (overrides && Object.prototype.hasOwnProperty.call(overrides, code)) return overrides[code];
  return Object.prototype.hasOwnProperty.call(EXCEL_CODES, code) ? EXCEL_CODES[code] : undefined;
};

export const codeText = (code: string | null | undefined, overrides?: Record<string, string>): string =>
  (code ? sentenceOf(code, overrides) : undefined) ?? UNKNOWN_CODE;

/** What to say for a request that failed: the sentence of its code, else what the API said. */
export function errorText(err: unknown, overrides?: Record<string, string>): string {
  const code = (err as { code?: unknown } | null)?.code;
  const sentence = typeof code === 'string' ? sentenceOf(code, overrides) : undefined;
  if (sentence) return sentence;
  if (err instanceof ApiError && err.status === 413) return EXCEL_CODES.workbook_too_large;
  if (err instanceof ApiError && err.status === 429) return 'Too many tries in one minute. Wait a moment and try again.';
  return err instanceof Error && err.message ? err.message : UNKNOWN_CODE;
}

/** Why a job failed: the code of the job, else of its failed step. */
export const jobFailureText = ({ errorCode, steps }: JobProgressView, overrides?: Record<string, string>): string =>
  codeText(errorCode ?? steps.find((s) => s.state === 'failed')?.errorCode, overrides);

export const PROBLEM_CODES: Record<string, string> = {
  NAME_MISSING: 'This row has no name.',
  NAME_DUPLICATE: 'This name is used on another row.',
  CELL_REQUIRED: 'This cell must be filled in.',
  CELL_WAS_CUT: 'The text in this cell was cut because it is too long for Excel. Keep the whole text, or delete the cell.',
  UNKNOWN_DATASET: 'There is no table with this name.',
  UNKNOWN_DOMAIN: 'There is no domain with this name.',
  UNKNOWN_SOURCE_KEY: 'The model has no connection with this key.',
  SOURCE_SEVERAL_DATABASES: 'This source covers several databases and cannot become one. Choose its connection, and it keeps its databases.',
  COLUMN_COUNT_DIFFERS: 'The two column lists must have the same number of columns.',
  VALUE_NOT_ALLOWED: 'This value is not one of the choices in the list.',
  COLUMNS_MISSING: 'A column of this sheet is missing. Do not rename or delete columns.',
  SHEET_EMPTY: 'This sheet has no rows.',
  DOMAIN_NAME_INVALID: 'A domain needs a name, and cannot be called “Unassigned”.',
  DOMAINS_MERGED: 'Two domains become one.',
  NAME_TOO_LONG: 'This name is too long.',
  TEXT_TOO_LONG: 'The text in this cell is too long.',
  ONTOLOGY_INVALID: 'The ontology would not be valid with this row. Check it and try again.',
  OTHER_DIALECTS_REMOVED: 'The other SQL dialects of this expression are removed, because the workbook holds one.',
  FROM_ANOTHER_MODEL: 'This file was exported from another model, so names are used to match its rows.',
  UNKNOWN_CONCEPT: 'There is no concept with this name.',
  SEVERAL_DATASETS: 'A concept reads one table. Use fields of one table only.',
  ALREADY_CONNECTED: 'This concept is already connected to data. It is not changed.',
  NO_SEMANTIC_MODEL: 'This ontology has no semantic model, so data columns are not used.',
  UNKNOWN_FIELD: 'There is no field with this name.',
  UNKNOWN_RELATIONSHIP: 'There is no relationship with this name.',
  SCHEMA_INVALID: 'This value does not fit the format of a semantic model.',
  MODEL_INVALID: 'The model would not be valid with this row. Check its values.',
  FORMULA_NEEDS_EDIT: 'This metric formula may still use an old name. Check it.',
  ALREADY_IN_MODEL: 'The model already had this problem before this file.',
};

export const UNKNOWN_PROBLEM = 'This row has a problem. Check it and try again.';

/** The API's own sentence names the element and may suggest a close name; else ours. */
export const problemText = ({ code, message }: Pick<ExcelRowProblem, 'code' | 'message'>): string =>
  message?.trim() || (Object.prototype.hasOwnProperty.call(PROBLEM_CODES, code) ? PROBLEM_CODES[code] : UNKNOWN_PROBLEM);

export interface ExcelKindWords {
  label: string;
  one: string;
}

export const EXCEL_KINDS: Record<string, ExcelKindWords> = {
  model: { label: 'Model', one: 'model' },
  dataset: { label: 'Table', one: 'table' },
  field: { label: 'Field', one: 'field' },
  relationship: { label: 'Relationship', one: 'relationship' },
  metric: { label: 'Metric', one: 'metric' },
  domain: { label: 'Domain', one: 'domain' },
  concept: { label: 'Concept', one: 'concept' },
  attribute: { label: 'Attribute', one: 'attribute' },
};

export const kindWords = (kind: string): ExcelKindWords =>
  Object.prototype.hasOwnProperty.call(EXCEL_KINDS, kind) ? EXCEL_KINDS[kind] : { label: 'Item', one: 'item' };

const FIELD_WORDS: Record<string, string> = {
  name: 'Name',
  description: 'Description',
  synonyms: 'Synonyms',
  ai_context: 'Instructions for AI',
  instructions: 'Instructions for AI',
  expression: 'Expression',
  dataType: 'Data type',
  data_type: 'Data type',
  primary_key: 'Primary key',
  primaryKey: 'Primary key',
  unique_keys: 'Unique keys',
  source: 'Source',
  domain: 'Domain',
  label: 'Label',
  is_time: 'Time field',
  isTime: 'Time field',
  timeField: 'Time field',
  from: 'From table',
  to: 'To table',
  from_columns: 'From columns',
  fromColumns: 'From columns',
  to_columns: 'To columns',
  toColumns: 'To columns',
  formula: 'Formula',
  format: 'Format',
};

export const fieldWords = (field: string): string => {
  if (Object.prototype.hasOwnProperty.call(FIELD_WORDS, field)) return FIELD_WORDS[field];
  // A column header of the workbook is already what people call it
  if (/^[A-Z]/.test(field)) return field;
  const words = field.replace(/_/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
};

/** "Sales order › Order total" for a field (`dataset.field`); other keys as they are. */
export function elementName(kind: string, key: string): string {
  if (kind !== 'field' && kind !== 'attribute') return key;
  const dot = key.indexOf('.');
  return dot > 0 ? `${key.slice(0, dot)} › ${key.slice(dot + 1)}` : key;
}

const lastPart = (kind: string, key: string): string => (kind === 'field' || kind === 'attribute' ? key.slice(key.indexOf('.') + 1) : key);

/** "was “Total due”. 1 metric follows the new name", "Description, Synonyms", "New metric". */
export function changeDetail(change: ExcelRowChange): string {
  const kind = kindWords(change.kind).one;
  if (change.change === 'added') return `New ${kind}`;
  if (change.change === 'removed') return `Removed ${kind}`;
  const fields = change.fields.filter((f) => !(change.change === 'renamed' && f.toLowerCase() === 'name')).map(fieldWords).join(', ');
  if (change.change === 'changed') return fields || 'Changed';
  const parts: string[] = [];
  const was = change.previousTitle?.split(' › ').pop() ?? (change.previousKey ? lastPart(change.kind, change.previousKey) : null);
  if (was) parts.push(`was “${was}”`);
  const followers = [
    change.followed?.relationships ? plural(change.followed.relationships, 'relationship') : null,
    change.followed?.metrics ? plural(change.followed.metrics, 'metric') : null,
  ].filter((x): x is string => !!x);
  const total = (change.followed?.relationships ?? 0) + (change.followed?.metrics ?? 0);
  if (followers.length > 0) parts.push(`${followers.join(' and ')} ${total === 1 ? 'follows' : 'follow'} the new name`);
  if (fields) parts.push(fields);
  return parts.join('. ') || 'Renamed';
}

export const CHANGE_WORDS: Record<ExcelRowChange['change'], string> = { added: 'Added', changed: 'Changed', renamed: 'Renamed', removed: 'Removed' };

/** "Attribute “Start date” · Date", without the concept that heads the group. */
export function conceptChangeText(change: ExcelRowChange): { text: string; verb?: string } {
  const own = change.title?.split(' › ').pop() ?? change.key.split('/').pop() ?? change.key;
  const fields = change.fields.map(fieldWords).join(', ');
  if (change.kind === 'concept') return { text: change.fields.filter((f) => f !== 'Concept').map(fieldWords).join(', ') };
  if (change.kind === 'relationship') {
    const text = [`${change.concept ?? ''} ${own}`.trim(), change.change === 'changed' ? fields : null].filter(Boolean).join(' · ');
    return { text, verb: change.verb ?? undefined };
  }
  const was = change.change === 'renamed' ? change.previousTitle?.split(' › ').pop() : undefined;
  const rest = fieldsWithout(change, 'Attribute');
  return { text: [`Attribute “${own}”${was ? `, was “${was}”` : ''}`, change.valueKind, rest].filter(Boolean).join(' · ') };
}

const fieldsWithout = (change: ExcelRowChange, name: string): string =>
  change.change === 'added' || change.change === 'removed' ? '' : change.fields.filter((f) => f !== name).map(fieldWords).join(', ');

export type ExcelTotals = Omit<ExcelKindCounts, 'unchanged'> & { total: number };

/** Added, changed, renamed and removed over all kinds. */
export function totals(report: Pick<ExcelReport, 'counts' | 'changesTotal'> | null | undefined): ExcelTotals {
  const sum = { added: 0, changed: 0, renamed: 0, removed: 0 };
  for (const c of Object.values(report?.counts ?? {})) {
    sum.added += c.added ?? 0;
    sum.changed += c.changed ?? 0;
    sum.renamed += c.renamed ?? 0;
    sum.removed += c.removed ?? 0;
  }
  const total = sum.added + sum.changed + sum.renamed + sum.removed;
  return { ...sum, total: total || (report?.changesTotal ?? 0) };
}

/** "3 datasets and 1 metric" of what would be removed. */
export function removedByKind(counts: ExcelReport['counts']): string {
  const parts = Object.entries(counts ?? {})
    .filter(([, c]) => c.removed > 0)
    .map(([kind, c]) => plural(c.removed, kindWords(kind).one));
  if (parts.length < 2) return parts[0] ?? '';
  return `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

const STATE_TEXT: Record<string, string> = { waiting: 'Waiting', running: 'Working', done: 'Done', failed: 'Failed', skipped: 'Skipped' };

function stateText(step: JobProgressStep, unit: string | undefined): string {
  const counted = typeof step.done === 'number' && typeof step.total === 'number' && step.total > 0;
  if (step.state === 'running' && counted) return `${n(step.done!)} of ${n(step.total!)}`;
  if (step.state === 'done' && unit && typeof step.total === 'number' && step.total > 0) return `Done · ${plural(step.total, unit)}`;
  return STATE_TEXT[step.state] ?? '';
}

export function progressSteps(progress: JobProgressView, overrides?: Record<string, ExcelStepWords>): ProgressStep[] {
  return progress.steps.map((step) => {
    const words = stepWords(step.key, overrides);
    const counted = step.state === 'running' && !!step.total && step.done !== null;
    return {
      key: step.key,
      title: words.title,
      state: step.state,
      detail: words.detail,
      stateText: stateText(step, words.unit),
      percent: counted ? Math.round((step.done! / step.total!) * 100) : null,
    };
  });
}

/** "Step 2 of 5". */
export const stepOf = (progress: JobProgressView): string =>
  progress.status === 'queued' ? 'Waiting to start' : progress.stepCount > 0 ? `Step ${Math.max(1, progress.stepIndex)} of ${progress.stepCount}` : 'Running';

export const currentStepTitle = (progress: JobProgressView, overrides?: Record<string, ExcelStepWords>): string => {
  const step = progress.steps[progress.stepIndex - 1];
  return step ? excelStepTitle(step.key, overrides) : '';
};

export function elapsedText(progress: Pick<JobProgressView, 'startedAt'>, now = Date.now()): string {
  const seconds = Math.max(0, Math.round((now - new Date(progress.startedAt).getTime()) / 1000));
  if (!Number.isFinite(seconds)) return '';
  if (seconds < 60) return `running for ${seconds} s`;
  return `running for ${Math.floor(seconds / 60)} min ${seconds % 60} s`;
}

export const formatSize = (bytes: number): string =>
  bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

export const isExcelLive = (job: ExcelJob | null | undefined): boolean => !!job && isJobLive(job.progress);

export const JOB_NOUN: Record<ExcelJobKind, string> = { export: 'export', check: 'check', import: 'import' };
