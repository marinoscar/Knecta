/**
 * The files a person adds as context of a semantic model (SCE.3, #1337): what
 * they may be, how large, and what reading one can end with. The bytes, the
 * name and the text of a file are never logged or audited.
 */

const MB = 1024 * 1024;

/** The largest PDF the transport takes; `semanticModel.context.files.maxPdfMb` can only lower it. */
export const MAX_PDF_BYTES = 50 * MB;
/** The largest file of a text type. */
export const MAX_TEXT_FILE_BYTES = 20 * MB;
/** The most characters the text of one file can have: a small PDF can unpack to any size. */
export const MAX_DOCUMENT_CHARACTERS = 20 * MB;

export type DocumentFormat = 'pdf' | 'text';

/** Why nothing of a file can be used (`read_code`). */
export const DOCUMENT_READ_CODES = [
  /** No text in the file, for example a scanned PDF. */
  'NO_TEXT',
  /** The file asks for a password. */
  'ENCRYPTED',
  /** Over the size limit, or over the most characters a file can have. */
  'TOO_LARGE',
  'TOO_MANY_PAGES',
  'READ_TOO_SLOW',
  /** The reader ended without a result: a damaged file, one that needs too much memory, or an API that stopped. */
  'READER_STOPPED',
  'UNSUPPORTED_TYPE',
  /** A text type whose content is not text in UTF-8 or UTF-16. */
  'NOT_TEXT',
] as const;
export type DocumentReadCode = (typeof DOCUMENT_READ_CODES)[number];

/** A file that cannot be read. A code and a count only: a message could quote the file. */
export class DocumentReadError extends Error {
  /** `pages`: of a PDF, when they were counted before it failed. */
  constructor(
    readonly code: DocumentReadCode,
    readonly pages: number | null = null,
  ) {
    super(code);
  }
}

export interface DocumentLimits {
  maxPages: number;
}

/** The text of a file. The last three are null for a text type. */
export interface ReadDocument {
  text: string;
  pages: number | null;
  /** The offset in `text` where each page starts, in page order; a page without text starts where the next one does. */
  pageStarts: number[] | null;
  pagesWithoutText: number | null;
}
