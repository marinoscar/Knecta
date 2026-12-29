/**
 * What is stored of a file that Knecta read into a part of a generation
 * context (SCE.3, #1337), beside its text. Pure. Content like the text: a file
 * name is never logged or audited.
 */
import { Prisma } from '@prisma/client';
import type { DocumentReadCode } from '../../common/documents/document.types';

export const CONTEXT_READ_STATUSES = ['read', 'partial', 'unreadable'] as const;
export type ContextReadStatus = (typeof CONTEXT_READ_STATUSES)[number];

/** Files of one semantic model, with those the person has uploaded and not saved yet. */
export const MAX_CONTEXT_FILES = 50;

export interface ContextFileFacts {
  fileName: string;
  mime: string | null;
  bytes: number | null;
  sha256: string | null;
  /** Null while the file is read. */
  readStatus: ContextReadStatus | null;
  /** Why nothing of it could be read. */
  readCode: DocumentReadCode | null;
  /** The rest is null for a text type, but for `chars`. A PDF that cannot be read has `pages` when they were counted. */
  pages: number | null;
  pagesWithoutText: number | null;
  chars: number | null;
  /** The offset in the text where each page starts. */
  pageStarts: number[] | null;
}

export const CONTEXT_FILE_SELECT = {
  fileName: true,
  mime: true,
  bytes: true,
  sha256: true,
  readStatus: true,
  readCode: true,
  pages: true,
  pagesWithoutText: true,
  chars: true,
  pageStarts: true,
} as const satisfies Prisma.SemanticModelContextPartSelect;

export type ContextFileColumns = Prisma.SemanticModelContextPartGetPayload<{ select: typeof CONTEXT_FILE_SELECT }>;

/** Null for a typed text, and for a file whose text the browser read. */
export function factsOf(row: ContextFileColumns): ContextFileFacts | null {
  if (!row.fileName) return null;
  const { fileName, mime, bytes, sha256, readStatus, readCode, pages, pagesWithoutText, chars, pageStarts } = row;
  return { fileName, mime, bytes, sha256, readStatus, readCode: readCode as DocumentReadCode | null, pages, pagesWithoutText, chars, pageStarts: pageStarts as number[] | null };
}

/** What a response shows of the file of a part; all null for a part without one. */
export type ContextFileView = { [K in Exclude<keyof ContextFileFacts, 'sha256' | 'pageStarts'>]: ContextFileFacts[K] | null };

export function fileView(columns: ContextFileColumns): ContextFileView {
  const { fileName, mime, bytes, readStatus, readCode, pages, pagesWithoutText, chars } = columns;
  return { fileName, mime, bytes, readStatus, readCode: readCode as DocumentReadCode | null, pages, pagesWithoutText, chars };
}

/** The columns of a part; `null` empties them. */
export const toFileColumns = (facts: ContextFileFacts | null) => ({
  fileName: facts?.fileName ?? null,
  mime: facts?.mime ?? null,
  bytes: facts?.bytes ?? null,
  sha256: facts?.sha256 ?? null,
  readStatus: facts?.readStatus ?? null,
  readCode: facts?.readCode ?? null,
  pages: facts?.pages ?? null,
  pagesWithoutText: facts?.pagesWithoutText ?? null,
  chars: facts?.chars ?? null,
  pageStarts: facts?.pageStarts ?? Prisma.DbNull,
});

/** The same file, read with the same result. */
export const sameFile = (a: ContextFileFacts | null, b: ContextFileFacts | null): boolean =>
  a === null || b === null ? a === b : a.sha256 === b.sha256 && a.fileName === b.fileName && a.readStatus === b.readStatus && a.readCode === b.readCode;
