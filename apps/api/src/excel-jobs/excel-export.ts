/**
 * What an export of either subject shares: the three steps of its job
 * (`read_content`, `write_workbook`, `store_file`) and the download of a blank
 * template. The subject gives the content; nothing here knows it.
 */
import { WorkbookProcess } from '../common/excel/workbook-process';
import type { WorkbookInput } from '../common/excel/workbook.types';
import type { ExcelJob, ExcelJobCounts, ExcelJobFile } from './excel-job';

export interface ExcelExportContent {
  workbook: WorkbookInput;
  /** The name of the download. */
  fileName: string;
  /** The model or layer version the content was read at. */
  version: number;
  /** Numbers only; kept with the job. */
  counts: ExcelJobCounts;
}

/**
 * The `work` of an export for `ExcelJobsService.start`. `read` gives the
 * content, `stored` runs once the workbook is kept (the audit). The workbook
 * is written in a process of its own.
 */
export function excelExportWork<C extends ExcelExportContent>(
  workbooks: WorkbookProcess,
  read: () => Promise<C>,
  stored: (content: C) => Promise<unknown>,
): (job: ExcelJob, signal: AbortSignal) => Promise<void> {
  return async (job, signal) => {
    await job.stepStarted('read_content');
    const content = await read();
    job.record({ subjectVersion: content.version, fileVersion: content.version, counts: content.counts });
    await job.stepEnded('read_content', 'done');

    await job.stepStarted('write_workbook');
    const bytes = await workbooks.write(content.workbook, signal, job.info.userId);
    await job.stepEnded('write_workbook', 'done');

    await job.stepStarted('store_file');
    await job.storeFile({ bytes, name: content.fileName });
    await job.stepEnded('store_file', 'done');
    await stored(content);
  };
}

/** A blank template: the same bytes every time, written on the first request and kept. */
export class WorkbookTemplate {
  private bytes: Promise<Buffer> | null = null;

  constructor(
    private readonly name: string,
    private readonly build: () => WorkbookInput,
  ) {}

  async file(workbooks: WorkbookProcess): Promise<ExcelJobFile> {
    this.bytes ??= workbooks.write(this.build()).catch((error: unknown) => {
      // The next request tries again
      this.bytes = null;
      throw error;
    });
    return { bytes: await this.bytes, name: this.name };
  }
}
