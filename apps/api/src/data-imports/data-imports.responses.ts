import { z } from 'zod';
import { component, dateTime, openObject } from '../openapi/response-schema';

export const DataImportRunSchema = component(
  'DataImportRun',
  z.object({
    id: z.string(),
    status: z.enum(['pending', 'failed', 'completed', 'cancelled', 'parsing', 'converting', 'uploading', 'connecting']),
    createdAt: dateTime(),
    updatedAt: dateTime(),
    createdByUserId: z.string().nullable(),
    progress: openObject('Last recorded progress: `phase`, `tablesDone`, `tablesTotal`, `rowsDone`, and on a failed run `code` (`import_failed`, `no_table_converted`, `cancelled`, `interrupted`, `abandoned`). Runs of older versions have other keys.').nullable(),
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
    items: z.array(DataImportRunSchema),
    total: z.number(),
    page: z.number(),
    pageSize: z.number(),
    totalPages: z.number(),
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
  z.object({ type: z.enum(['csv', 'excel']), error: z.string() }).describe('The file could not be read by itself.'),
]).describe('What was found in the file at upload: a CSV file with its columns, an Excel file with its sheets, or an error.'));

export const DataImportSchema = component('DataImport', z.object({
  id: z.string(), name: z.string(), sourceFileName: z.string(), sourceFileType: z.enum(['csv', 'excel']), sourceFileSizeBytes: z.number(),
  sourceStoragePath: z.string(), status: z.enum(['draft', 'pending', 'importing', 'ready', 'partial', 'failed']),
  config: openObject('Import configuration as it was saved: CSV options, or the sheets of an Excel file.').nullable(),
  parseResult: ImportParseResultSchema.nullable(),
  outputTables: z.array(z.object({ tableName: z.string(), sheetName: z.string().optional(), s3Key: z.string(), rowCount: z.number(), sizeBytes: z.number(), connectionId: z.string().optional(), columns: z.array(z.object({ name: z.string(), type: z.string() })) })).nullable(),
  totalRowCount: z.number().nullable(), totalSizeBytes: z.number().nullable(), errorMessage: z.string().nullable(),
  createdByUserId: z.string().nullable(), connectionId: z.string().nullable(), createdAt: dateTime(), updatedAt: dateTime(),
}));

export const DataImportListItemSchema = component('DataImportListItem', DataImportSchema.extend({
  _count: z.object({ runs: z.number() }),
  connection: z.object({ id: z.string(), name: z.string(), dbType: z.string(), options: openObject('Options of the storage connection the import created.').nullable() }).nullable(),
}));

export const DataImportDetailSchema = component('DataImportDetail', DataImportListItemSchema.extend({
  liveRun: DataImportRunSchema.nullable().describe('The pending or active run of the import, or null.'),
}));

export const DataImportPageSchema = component('DataImportPage', z.object({ items: z.array(DataImportListItemSchema), total: z.number(), page: z.number(), pageSize: z.number(), totalPages: z.number() }));
