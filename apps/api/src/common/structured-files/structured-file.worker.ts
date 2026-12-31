/**
 * The process that reads uploaded YAML or JSON documents, started by
 * `structured-file-process.ts`. Parsing a large document is synchronous work
 * that would stop every request in the API process. One question, one answer.
 */
import { writeFileSync } from 'fs';
import { CORE_SCHEMA, load } from 'js-yaml';
import type { StructuredFileError } from './structured-file-process';

export type StructuredFileCode = StructuredFileError['code'];
export type StructuredReply = { type: 'result'; documents: unknown[] } | { type: 'error'; code: StructuredFileCode };

/** Values of all documents together, repeated aliases counted each time: a few lines of YAML cannot stand for millions. */
const MAX_VALUES = 3_000_000;
const MAX_DEPTH = 100;

function assertSize(documents: unknown[]): void {
  let values = 0;
  const visit = (value: unknown, depth: number): void => {
    if (++values > MAX_VALUES || depth > MAX_DEPTH) throw new RangeError('too complex');
    if (value !== null && typeof value === 'object' && !(value instanceof Date)) {
      for (const item of Object.values(value)) visit(item, depth + 1);
    }
  };
  documents.forEach((d) => visit(d, 0));
}

const parent = process.ppid;

function reply(message: StructuredReply): void {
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

process.on('message', (request: { files: Uint8Array[]; formats?: ('yaml' | 'json')[] }) => {
  let documents: unknown[];
  try {
    const decoder = new TextDecoder('utf-8', { fatal: true });
    documents = request.files.map((bytes, i) => {
      const text = decoder.decode(bytes);
      const format = request.formats?.[i];
      if (format === 'json') return JSON.parse(text);
      // With a format given a date-like text stays a text, as a semantic model import reads it
      return format ? load(text, { schema: CORE_SCHEMA }) : load(text);
    });
  } catch (error) {
    reply({ type: 'error', code: error instanceof RangeError ? 'document_too_complex' : 'document_unreadable' });
    return;
  }
  try {
    assertSize(documents);
    reply({ type: 'result', documents });
  } catch {
    reply({ type: 'error', code: 'document_too_complex' });
  }
});
