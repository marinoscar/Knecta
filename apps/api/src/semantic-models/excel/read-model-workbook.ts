/** The uploaded file of a check or an import job, read as a semantic model workbook (#1262, #1263). */
import type { WorkbookProcess } from '../../common/excel/workbook-process';
import type { ReadWorkbook } from '../../common/excel/workbook.types';
import { ExcelJobError, type ExcelJob, type ExcelJobFile } from '../../excel-jobs/excel-job';
import { modelSheetSpecs } from './model-workbook';

export async function readModelWorkbook(job: ExcelJob, workbooks: WorkbookProcess): Promise<{ file: ExcelJobFile; workbook: ReadWorkbook }> {
  const file = await job.readFile();
  const workbook = await workbooks.read(file.bytes, Object.values(modelSheetSpecs()), job.signal, job.info.userId);
  // Before the sheets: an ontology workbook has a sheet of the same name
  if (workbook.meta.format?.startsWith('knecta.ontology.')) throw new ExcelJobError('workbook_wrong_kind');
  if (Object.keys(workbook.sheets).length === 0) throw new ExcelJobError('workbook_not_knecta');
  return { file, workbook };
}
