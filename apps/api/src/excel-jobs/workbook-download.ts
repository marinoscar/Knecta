import type { FastifyReply } from 'fastify';
import type { ExcelJobFile } from './excel-job';

export const XLSX_CONTENT_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/** Sends a workbook as an attachment. It holds content, so no cache keeps it. */
export function sendWorkbook(reply: FastifyReply, file: ExcelJobFile): void {
  const name = file.name.replace(/[^\x20-\x7e]|["\\]/g, '_');
  reply
    .header('Content-Type', XLSX_CONTENT_TYPE)
    .header('Content-Disposition', `attachment; filename="${name}"`)
    .header('Cache-Control', 'no-store')
    .send(file.bytes);
}
