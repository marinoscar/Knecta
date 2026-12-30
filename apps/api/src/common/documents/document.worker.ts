/**
 * The process that reads one file, started by `document-process.ts`. It may
 * read files, but neither write one, nor start a process, nor load native code
 * (`--permission`), and it has no `fetch`. One question, one answer, with the
 * pages counted on the way.
 */
import { readDocument } from './document-reader';
import { DocumentReadError, type DocumentFormat, type DocumentLimits, type DocumentReadCode, type ReadDocument } from './document.types';

export interface DocumentRequest {
  path: string;
  format: DocumentFormat;
  limits: DocumentLimits;
}

export type DocumentReply =
  | { type: 'page'; page: number; pages: number }
  | { type: 'result'; result: ReadDocument }
  /** A code and a count only: a message could quote the file. */
  | { type: 'error'; code: DocumentReadCode; pages: number | null };

const parent = process.ppid;

function reply(message: DocumentReply): void {
  if (process.ppid !== parent) process.exit();
  process.send?.(message);
}

process.on('disconnect', () => process.exit());

// Everything is on the disk: nothing a file names is ever fetched
globalThis.fetch = () => Promise.reject(new Error('No network'));

process.on('message', async ({ path, format, limits }: DocumentRequest) => {
  try {
    reply({ type: 'result', result: await readDocument(path, format, limits, (page, pages) => reply({ type: 'page', page, pages })) });
  } catch (error) {
    const known = error instanceof DocumentReadError ? error : new DocumentReadError('READER_STOPPED');
    reply({ type: 'error', code: known.code, pages: known.pages });
  }
});
