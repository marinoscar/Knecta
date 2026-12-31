/**
 * What the jobs of a new semantic model from a file have in common, a workbook
 * (XL.6) or a YAML or JSON document (OSL.14).
 */
import { HttpException } from '@nestjs/common';
import { ExcelJobError, type ExcelJob, type ExcelJobSubject } from '../../excel-jobs/excel-job';
import type { ModelWorkbookReport } from './model-report';

/** The width of `excel_jobs.new_model_name`; a model's name may be longer. */
const MAX_JOB_NAME = 200;
/** Any name: the jobs of new models are told apart by their person. */
export const ANY_NEW_MODEL: ExcelJobSubject = { newModelName: '' };

export const subjectOf = (name: string): { newModelName: string } => ({ newModelName: Array.from(name).slice(0, MAX_JOB_NAME).join('') });

/** Each step the creation says it starts ends the one before. */
export function stepsOf(job: ExcelJob) {
  let running: 'check_document' | 'look_up_tables' | 'save' | null = null;
  const end = async () => {
    if (running) await job.stepEnded(running, 'done');
    running = null;
  };
  return {
    end,
    start: async (step: 'check_document' | 'look_up_tables' | 'save') => {
      await end();
      await job.stepStarted(step);
      running = step;
    },
  };
}

export function refusalOf(error: unknown): { code: string | undefined; details: Record<string, unknown> } {
  const body = error instanceof HttpException ? (error.getResponse() as { code?: string; details?: Record<string, unknown> }) : null;
  return { code: body?.code, details: body?.details ?? {} };
}

export function unmappedOf(details: Record<string, unknown>): NonNullable<ModelWorkbookReport['unmapped']> {
  const names = (details.names ?? []) as { name: string; databases: string[]; datasets: string[] }[];
  const unnamed = (details.unnamed ?? []) as string[];
  return [
    ...names.map(({ name, databases, datasets }) => ({ key: name, datasets, databases })),
    ...(unnamed.length > 0 ? [{ key: '', datasets: unnamed, databases: [] }] : []),
  ];
}

/** A source name that covers several databases, as the problem of a report. */
export function severalDatabasesProblem({ key, databases }: { key: string; databases: string[] }) {
  return {
    severity: 'error' as const,
    code: 'SOURCE_SEVERAL_DATABASES',
    sheet: null,
    row: null,
    column: null,
    message: `The source “${key}” covers ${databases.length} databases and cannot become one; let it keep its databases.`,
  };
}

/** A refusal of the new model as the code of the job; anything else (a slow write, a stop) as it is. */
export function newModelJobError(error: unknown): unknown {
  if (!(error instanceof HttpException)) return error;
  if (refusalOf(error).code === 'IMPORT_TOO_LARGE') return new ExcelJobError('workbook_too_large');
  // 422 of the document, a connection that is gone (404), a name taken meanwhile (409)
  return [404, 409, 422].includes(error.getStatus()) ? new ExcelJobError('import_refused') : error;
}
