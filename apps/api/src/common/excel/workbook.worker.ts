/**
 * The process that writes or reads one workbook, started by
 * `workbook-process.ts`. Both are synchronous work that would stop every
 * request in the API process, and a file that needs too much memory would end
 * it. Here it ends this one only. One question, one answer.
 */
import { writeFileSync } from 'fs';
import { readWorkbook } from './workbook-reader';
import { writeWorkbook } from './workbook-writer';
import { WorkbookError, type ReadWorkbook, type SheetSpec, type WorkbookErrorCode, type WorkbookInput } from './workbook.types';

export type WorkbookRequest =
  | { type: 'write'; input: WorkbookInput }
  | { type: 'read'; bytes: Uint8Array; specs: SheetSpec[] };

export interface WorkbookResults {
  write: Uint8Array;
  read: ReadWorkbook;
}

export type WorkbookReply =
  | { type: 'result'; result: WorkbookResults[keyof WorkbookResults] }
  /** A code only: a message could quote the file. */
  | { type: 'error'; code: WorkbookErrorCode };

async function answer(request: WorkbookRequest): Promise<WorkbookResults[keyof WorkbookResults]> {
  if (request.type === 'write') return writeWorkbook(request.input);
  const { bytes } = request;
  return readWorkbook(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), request.specs);
}

const parent = process.ppid;

function reply(message: WorkbookReply): void {
  if (process.ppid !== parent) process.exit();
  process.send?.(message);
}

process.on('disconnect', () => process.exit());

try {
  // When the container runs out of memory, the kernel is to end this process and not the API
  writeFileSync('/proc/self/oom_score_adj', '1000');
} catch {
  // Not Linux
}

process.on('message', async (request: WorkbookRequest) => {
  try {
    reply({ type: 'result', result: await answer(request) });
  } catch (error) {
    const unknown = request.type === 'read' ? 'workbook_unreadable' : 'workbook_process_stopped';
    reply({ type: 'error', code: error instanceof WorkbookError ? error.code : unknown });
  }
});
