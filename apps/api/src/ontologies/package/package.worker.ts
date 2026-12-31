/**
 * The process that reads an uploaded package, started by `package-process.ts`.
 * Unpacking and parsing up to 60 MB is synchronous work that would stop every
 * request in the API process. One question, one answer.
 */
import { writeFileSync } from 'fs';
import { PackageReadError, readPackage, type PackageContent, type PackageReadCode } from './package-read';

export type PackageReply = { type: 'result'; content: PackageContent } | { type: 'error'; code: PackageReadCode };

const parent = process.ppid;

function reply(message: PackageReply): void {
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

process.on('message', (request: { file: Uint8Array }) => {
  try {
    const { buffer, byteOffset, byteLength } = request.file;
    reply({ type: 'result', content: readPackage(Buffer.from(buffer, byteOffset, byteLength)) });
  } catch (error) {
    reply({ type: 'error', code: error instanceof PackageReadError ? error.code : 'PACKAGE_UNREADABLE' });
  }
});
