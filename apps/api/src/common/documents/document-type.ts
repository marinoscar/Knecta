/** What an uploaded file is, by its first bytes and its name (SCE.3, #1337). */
import type { DocumentFormat } from './document.types';

export interface DocumentType {
  format: DocumentFormat;
  /** `sql` is also a source of evidence, not only of context. */
  kind: 'file' | 'sql';
  mime: string;
}

const TEXT_TYPES: Readonly<Record<string, DocumentType>> = {
  '.md': { format: 'text', kind: 'file', mime: 'text/markdown' },
  '.txt': { format: 'text', kind: 'file', mime: 'text/plain' },
  '.csv': { format: 'text', kind: 'file', mime: 'text/csv' },
  '.yaml': { format: 'text', kind: 'file', mime: 'application/yaml' },
  '.yml': { format: 'text', kind: 'file', mime: 'application/yaml' },
  '.json': { format: 'text', kind: 'file', mime: 'application/json' },
  '.sql': { format: 'text', kind: 'sql', mime: 'application/sql' },
};
const PDF: DocumentType = { format: 'pdf', kind: 'file', mime: 'application/pdf' };

export const DOCUMENT_EXTENSIONS = ['.pdf', ...Object.keys(TEXT_TYPES)];

/** As many of the first bytes as tell a PDF, whose header need not be the very first ones. */
export const DOCUMENT_HEAD_BYTES = 1024;

/**
 * A PDF is told by its header, whatever the name says. The text types look
 * alike, so the name tells them apart; whether the content is text at all is
 * for the reader to say (`NOT_TEXT`). Null for anything else: also for a file
 * named .pdf that is none.
 */
export function documentTypeOf(name: string, head: Uint8Array): DocumentType | null {
  if (Buffer.from(head.buffer, head.byteOffset, Math.min(head.byteLength, DOCUMENT_HEAD_BYTES)).includes('%PDF-')) return PDF;
  const extension = /\.[^.]+$/.exec(name.trim().toLowerCase())?.[0] ?? '';
  return Object.hasOwn(TEXT_TYPES, extension) ? TEXT_TYPES[extension] : null;
}
