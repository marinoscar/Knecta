import { z } from 'zod';
import { JobProgressSchema } from '../common/jobs/job-progress.responses';
import { component, dateTime, openObject, pageOf } from '../openapi/response-schema';

export const DataImportProgressSchema = component(
  'DataImportProgress',
  JobProgressSchema.extend({
    rowsDone: z.number().describe('Rows converted so far, of all tables'),
    sheetsWithoutData: z.number().describe('Sheets that made no table because they, or the chosen range, have no data. They do not make a run partial.'),
    unfitValues: z.number().describe('Values that the type of their column could not hold; they were left empty. The columns are in `outputTables` of the import.'),
    phase: z.enum(['parsing', 'converting', 'uploading', 'connecting']).nullable().describe('Deprecated: use `steps`'),
    tablesDone: z.number().describe('Deprecated: use `steps`'),
    tablesTotal: z.number().describe('Deprecated: use `steps`'),
    code: z.string().optional().describe('Deprecated: use `errorCode`'),
  }).describe('The progress of an import run: a job with the steps `parsing`, `converting`, `uploading` and `connecting`.'),
);

export const DataImportRunSchema = component(
  'DataImportRun',
  z.object({
    id: z.string(),
    status: z.enum(['pending', 'failed', 'completed', 'cancelled', 'parsing', 'converting', 'uploading', 'connecting']).describe('While it runs, the step it is in'),
    createdAt: dateTime(),
    updatedAt: dateTime(),
    createdByUserId: z.string().nullable(),
    progress: DataImportProgressSchema,
    errorMessage: z.string().nullable(),
    startedAt: dateTime().nullable(),
    completedAt: dateTime().nullable(),
    config: openObject('Import configuration as it was saved: CSV options, or the sheets of an Excel file.').nullable(),
    currentPhase: z.string().nullable(),
    importId: z.string(),
  }),
);

export const DataImportRunPageSchema = component(
  'DataImportRunPage',
  z.object({
    ...pageOf(DataImportRunSchema),
  }),
);

export const DetectedColumnSchema = component(
  'DetectedColumn',
  z.object({
    name: z.string(),
    detectedType: z.string(),
  }),
);

export const SheetPreviewSchema = component(
  'SheetPreview',
  z.object({
    columns: z.array(DetectedColumnSchema),
    rows: z.array(z.array(z.unknown())),
    totalRows: z.number(),
    detectedTypes: z.array(z.object({
      name: z.string(),
      type: z.string(),
    })),
  }),
);

const DetectedColumns = z.array(z.object({ name: z.string(), detectedType: z.string() }));

export const ImportParseResultSchema = component('ImportParseResult', z.union([
  z.object({ type: z.literal('csv'), detectedDelimiter: z.string(), detectedEncoding: z.string(), hasHeader: z.boolean(), columns: DetectedColumns, sampleRows: z.array(z.array(z.unknown())), rowCountEstimate: z.number() }),
  z.object({ type: z.literal('excel'), sheets: z.array(z.object({ name: z.string(), rowCount: z.number(), colCount: z.number(), hasMergedCells: z.boolean() })) }),
  z.object({
    type: z.enum(['csv', 'excel']), error: z.string(),
    errorCode: z.enum(['file_too_complex', 'file_reader_stopped', 'file_read_too_slow', 'file_unreadable']).optional()
      .describe('file_read_too_slow: the look into the file took over 40 seconds; the import can still run. Absent on older imports.'),
  }).describe('The file could not be read at upload. The import is kept.'),
]).describe('What was found in the file at upload: a CSV file with its columns, an Excel file with its sheets, or why it could not be read.'));

export const DataImportSchema = component('DataImport', z.object({
  id: z.string(), name: z.string(), sourceFileName: z.string(), sourceFileType: z.enum(['csv', 'excel']), sourceFileSizeBytes: z.number(),
  sourceStoragePath: z.string(), status: z.enum(['draft', 'pending', 'importing', 'ready', 'partial', 'failed']),
  config: openObject('Import configuration as it was saved: CSV options, or the sheets of an Excel file.').nullable(),
  parseResult: ImportParseResultSchema.nullable(),
  outputTables: z.array(z.object({ tableName: z.string(), sheetName: z.string().optional(), s3Key: z.string(), rowCount: z.number(), sizeBytes: z.number(), connectionId: z.string().optional(), columns: z.array(z.object({
    name: z.string(), type: z.string(),
    unfitValues: z.number().optional().describe('Values the type could not hold, left empty; absent when none'),
  })) })).nullable(),
  plannedTables: z.array(z.object({ tableName: z.string(), sheetName: z.string().optional().describe('Absent for a CSV file') })).nullable()
    .describe('The tables a run would make with the saved configuration, with their final names: when two sheets would give one name, the second gets a suffix (`_2`). Without a choice of sheets, all of them. A sheet known to have no data is left out; null when the sheets of the file are not known.'),
  totalRowCount: z.number().nullable(), totalSizeBytes: z.number().nullable(), errorMessage: z.string().nullable(),
  createdByUserId: z.string().nullable(), connectionId: z.string().nullable().describe('Also null when you have no access to the connection any more.'), createdAt: dateTime(), updatedAt: dateTime(),
}));

export const DataImportDetailSchema = component('DataImportDetail', DataImportSchema.extend({
  _count: z.object({ runs: z.number() }),
  connection: z.object({ id: z.string(), name: z.string(), dbType: z.string(), options: openObject('Options of the storage connection the import created. Null unless you are an administrator.').nullable() }).nullable()
    .describe('Null before the first run, and when you have no access to the connection any more.'),
  liveRun: DataImportRunSchema.nullable().describe('The pending or active run of the import, or null.'),
}));

export const DataImportPageSchema = component('DataImportPage', z.object({ ...pageOf(DataImportDetailSchema) }));
