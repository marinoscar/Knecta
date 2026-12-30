/**
 * Receives an uploaded file (SCE.3, #1337). It goes to a temporary file as it
 * arrives, so that 50 MB are never in the memory of the API, and lives there
 * until it is read.
 */
import { BadRequestException, PayloadTooLargeException, UnprocessableEntityException } from '@nestjs/common';
import { createHash } from 'crypto';
import type { FastifyRequest } from 'fastify';
import { rmSync } from 'fs';
import { mkdtemp, open, readdir, rm, stat } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { DOCUMENT_EXTENSIONS, DOCUMENT_HEAD_BYTES, documentTypeOf, type DocumentType } from './document-type';
import { MAX_PDF_BYTES, MAX_TEXT_FILE_BYTES } from './document.types';

const PREFIX = 'knecta-document-';
const LEFT_OVER_MS = 24 * 60 * 60 * 1000;
const MB = 1024 * 1024;
export const MAX_FILE_NAME = 500;

/** Of the files that are not removed yet. A process that is stopped takes them along. */
const directories = new Set<string>();
const removeAll = () => directories.forEach((directory) => rmSync(directory, { recursive: true, force: true }));

export interface UploadedDocument {
  /** Where the bytes are, until `remove`. */
  path: string;
  name: string;
  type: DocumentType;
  bytes: number;
  sha256: string;
  /** Deletes the bytes. Never rejects. */
  remove: () => Promise<void>;
}

/** The name without a folder, and without what PostgreSQL does not store. */
const nameOf = (sent: string | undefined): string =>
  [...(sent ?? '').split(/[\\/]/).pop()!.replace(/[\p{Cc}\p{Surrogate}]/gu, '').trim()].slice(-MAX_FILE_NAME).join('');

const unsupported = () =>
  new UnprocessableEntityException({ code: 'UNSUPPORTED_TYPE', message: `Knecta reads files of these types: ${DOCUMENT_EXTENSIONS.join(', ')}` });

const tooLarge = (maxBytes: number) =>
  new PayloadTooLargeException({
    code: 'PAYLOAD_TOO_LARGE',
    message: `The file is larger than ${maxBytes / MB} MB`,
    details: { maxMb: maxBytes / MB },
  });

/**
 * The file in the multipart field `file`. 400 without one, 413 over the limit
 * of its type, 422 `UNSUPPORTED_TYPE`. A refused file is received to its end:
 * a client that still sends would not read the answer.
 */
export async function receiveDocument(req: FastifyRequest, { maxPdfBytes }: { maxPdfBytes: number }): Promise<UploadedDocument> {
  if (!req.isMultipart?.()) throw new BadRequestException('Send the file as multipart/form-data, in the field file');
  const part = await req.file({ throwFileSizeLimit: false, limits: { fileSize: Math.max(MAX_PDF_BYTES, MAX_TEXT_FILE_BYTES), files: 1 } });
  if (!part || part.fieldname !== 'file') {
    part?.file.resume();
    throw new BadRequestException('No file provided in the field file');
  }

  const name = nameOf(part.filename);
  const directory = await mkdtemp(join(tmpdir(), PREFIX));
  const path = join(directory, 'file');
  if (directories.size === 0) process.once('exit', removeAll);
  directories.add(directory);
  const remove = async () => {
    await rm(directory, { recursive: true, force: true }).catch(() => undefined);
    directories.delete(directory);
    if (directories.size === 0) process.off('exit', removeAll);
  };
  try {
    const out = await open(path, 'wx', 0o600);
    let type: DocumentType | null = null;
    let bytes = 0;
    let refusal: Error | null = null;
    const hash = createHash('sha256');
    /** The first bytes, until there are enough to tell the type. */
    let head: Buffer | null = Buffer.alloc(0);
    const limitOf = (known: DocumentType) => (known.format === 'pdf' ? Math.min(maxPdfBytes, MAX_PDF_BYTES) : MAX_TEXT_FILE_BYTES);
    const decide = () => {
      type = documentTypeOf(name, head!);
      head = null;
      if (!type) refusal = unsupported();
    };
    try {
      for await (const chunk of part.file as AsyncIterable<Buffer>) {
        if (refusal) continue;
        bytes += chunk.length;
        if (head) {
          head = Buffer.concat([head, chunk]);
          if (head.length >= DOCUMENT_HEAD_BYTES) decide();
        }
        if (type && bytes > limitOf(type)) refusal = tooLarge(limitOf(type));
        if (refusal) continue;
        hash.update(chunk);
        await out.writeFile(chunk);
      }
    } finally {
      await out.close();
    }
    if (head) decide();
    if (!refusal && part.file.truncated) refusal = tooLarge(limitOf(type!));
    if (refusal) throw refusal;
    return { path, name: name || 'file', type: type!, bytes, sha256: hash.digest('hex'), remove };
  } catch (error) {
    await remove();
    // The client stopped sending
    if (part.file.errored) throw new BadRequestException('The file did not arrive whole');
    throw error;
  }
}

/** Deletes the files of processes that ended before they could; one that is still to be read is never that old. */
export async function removeLeftoverDocuments(): Promise<number> {
  const root = tmpdir();
  let removed = 0;
  for (const name of await readdir(root)) {
    if (!name.startsWith(PREFIX)) continue;
    const path = join(root, name);
    const modified = await stat(path).then((s) => s.mtimeMs, () => null);
    if (modified === null || Date.now() - modified < LEFT_OVER_MS) continue;
    await rm(path, { recursive: true, force: true });
    removed++;
  }
  return removed;
}
