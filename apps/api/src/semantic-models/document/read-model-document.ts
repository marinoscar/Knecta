/** The uploaded file of a check or an import job, read as a YAML or JSON semantic model document (OSL.14). */
import type { StructuredFileProcess } from '../../common/structured-files/structured-file-process';
import { ExcelJobError, type ExcelJob } from '../../excel-jobs/excel-job';

/** Most values of a document a job takes: a 10 MB export of a model fits. A request takes fewer. */
export const MAX_DOCUMENT_JOB_VALUES = 1_500_000;
/** A table listing that has not answered by then ends the job `source_unavailable`. */
export const LISTING_LIMIT_MS = 3 * 60 * 1000;

export interface ModelDocumentFile {
  document: Record<string, unknown>;
  fileName: string;
  format: 'yaml' | 'json';
}

export const formatOf = (fileName: string): 'yaml' | 'json' => (/\.json$/i.test(fileName) ? 'json' : 'yaml');

/** Parsed outside the API process, so that a large file holds up no request. */
export async function readModelDocument(job: ExcelJob, files: StructuredFileProcess): Promise<ModelDocumentFile> {
  const { bytes, name } = await job.readFile();
  const format = formatOf(name);
  const [document] = await files.read([bytes], job.signal, job.info.userId, [format]);
  if (typeof document !== 'object' || document === null || Array.isArray(document)) throw new ExcelJobError('document_unreadable');
  return { document: document as Record<string, unknown>, fileName: name, format };
}
