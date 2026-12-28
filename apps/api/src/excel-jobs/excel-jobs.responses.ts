import { z } from 'zod';
import { JobProgressSchema } from '../common/jobs/job-progress.responses';
import { component, dateTime, openObject } from '../openapi/response-schema';

/** The 202 of a start and of a cancel. */
export const ExcelJobStartedSchema = component(
  'ExcelJobStarted',
  z.object({
    jobId: z.string(),
    progress: JobProgressSchema,
  }),
);

export const ExcelJobFileSchema = component(
  'ExcelJobFile',
  z.object({
    name: z.string(),
    size: z.number().int().describe('Bytes'),
    version: z.number().int().nullable().describe('The model or layer version in the workbook'),
    availableUntil: dateTime().describe('The file is deleted after this time'),
  }),
);

/** `ExcelJobView`. */
export const ExcelJobSchema = component(
  'ExcelJob',
  z.object({
    jobId: z.string(),
    kind: z.enum(['export', 'check', 'import']),
    progress: JobProgressSchema,
    report: openObject('The report of a check or an import (docs/specs/EXCEL-WORKBOOKS.md, "The report of a check").')
      .nullable()
      .describe('Null while the job runs, for an export, and when the job stored none'),
    file: ExcelJobFileSchema.nullable().describe('The workbook of a completed export; else null'),
    semanticModelId: z.string().optional().describe('Only of a job of a new model, once the model exists'),
  }),
);
