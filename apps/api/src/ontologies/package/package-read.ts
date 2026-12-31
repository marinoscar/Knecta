/**
 * Reads an uploaded package (OSL.11, #1514). The file is not trusted: its size
 * unpacked, the number and the names of its entries are checked before an entry
 * is unpacked, and nothing is ever written to disk. Pure; the API runs it in a
 * process of its own (`package-process.ts`). A failure is a code and nothing
 * else: a message could quote the file.
 */
import { createHash } from 'crypto';
import { inflateRawSync } from 'zlib';
import { assertUnpackedSize } from '../../common/excel/zip-sizes';
import {
  PACKAGE_ENTRIES,
  PACKAGE_FORMAT,
  PACKAGE_MAX_ENTRIES,
  PACKAGE_MAX_UNPACKED_BYTES,
  packageManifestSchema,
  type PackageManifest,
} from './package-format';

export const PACKAGE_READ_CODES = [
  'PACKAGE_UNREADABLE',
  'PACKAGE_TOO_LARGE',
  'PACKAGE_ENTRY_REFUSED',
  'PACKAGE_VERSION_UNSUPPORTED',
  'PACKAGE_DAMAGED',
  'PACKAGE_TOO_COMPLEX',
  'PACKAGE_READ_TOO_SLOW',
  'PACKAGE_READER_STOPPED',
] as const;
export type PackageReadCode = (typeof PACKAGE_READ_CODES)[number];

export class PackageReadError extends Error {
  constructor(readonly code: PackageReadCode) {
    super(`The package could not be read: ${code}`);
    this.name = 'PackageReadError';
  }
}

export interface PackageContent {
  manifest: PackageManifest;
  ontology: Record<string, unknown>;
  mapping: Record<string, unknown> | null;
  semanticModel: Record<string, unknown> | null;
}

/** Values of all documents together, and how deep one may go. */
const MAX_VALUES = 3_000_000;
const MAX_DEPTH = 100;

const END_OF_DIRECTORY = Buffer.from([0x50, 0x4b, 0x05, 0x06]);
const ENTRY_HEADER = 0x02014b50;
const LOCAL_HEADER = 0x04034b50;
const NAMES: ReadonlySet<string> = new Set(Object.values(PACKAGE_ENTRIES));

const fail = (code: PackageReadCode): never => {
  throw new PackageReadError(code);
};

/** A zip archive starts with a local file header. */
export const looksLikeZip = (bytes: Buffer): boolean => bytes.length >= 22 && bytes.readUInt32LE(0) === LOCAL_HEADER;

/** The entries of the archive by name, each unpacked. */
export function readEntries(bytes: Buffer, limit = PACKAGE_MAX_UNPACKED_BYTES): Map<string, Buffer> {
  if (!looksLikeZip(bytes)) fail('PACKAGE_UNREADABLE');
  const end = bytes.lastIndexOf(END_OF_DIRECTORY, bytes.length - 4);
  if (end < 0 || end + 22 > bytes.length) fail('PACKAGE_UNREADABLE');
  if (bytes.readUInt16LE(end + 10) > PACKAGE_MAX_ENTRIES) fail('PACKAGE_ENTRY_REFUSED');
  try {
    assertUnpackedSize(bytes, limit);
  } catch (error) {
    fail((error as { code?: string }).code === 'workbook_too_large' ? 'PACKAGE_TOO_LARGE' : 'PACKAGE_UNREADABLE');
  }

  const entries = new Map<string, Buffer>();
  let left = limit;
  try {
    let at = bytes.readUInt32LE(end + 16);
    for (let n = bytes.readUInt16LE(end + 10); n > 0; n--) {
      if (bytes.readUInt32LE(at) !== ENTRY_HEADER) fail('PACKAGE_UNREADABLE');
      const flags = bytes.readUInt16LE(at + 8);
      const method = bytes.readUInt16LE(at + 10);
      const packed = bytes.readUInt32LE(at + 20);
      const size = bytes.readUInt32LE(at + 24);
      const nameLength = bytes.readUInt16LE(at + 28);
      const local = bytes.readUInt32LE(at + 42);
      const name = bytes.toString('utf8', at + 46, at + 46 + nameLength);
      at += 46 + nameLength + bytes.readUInt16LE(at + 30) + bytes.readUInt16LE(at + 32);

      // Encrypted, a folder, a path, another name or the same name twice
      if ((flags & 0x41) !== 0 || !NAMES.has(name) || entries.has(name)) fail('PACKAGE_ENTRY_REFUSED');
      if (method !== 0 && method !== 8) fail('PACKAGE_UNREADABLE');
      if (size > left) fail('PACKAGE_TOO_LARGE');
      if (bytes.readUInt32LE(local) !== LOCAL_HEADER) fail('PACKAGE_UNREADABLE');
      const localName = bytes.readUInt16LE(local + 26);
      // Another reader could go by this name: both have to be the same
      if (bytes.toString('utf8', local + 30, local + 30 + localName) !== name) fail('PACKAGE_ENTRY_REFUSED');
      const data = local + 30 + localName + bytes.readUInt16LE(local + 28);
      if (data + packed > bytes.length) fail('PACKAGE_UNREADABLE');
      const raw = bytes.subarray(data, data + packed);
      const content = method === 0 ? raw : inflateRawSync(raw, { maxOutputLength: Math.max(left, 1) });
      if (content.length !== size) fail('PACKAGE_DAMAGED');
      left -= content.length;
      entries.set(name, content);
    }
  } catch (error) {
    if (error instanceof PackageReadError) throw error;
    fail((error as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE' ? 'PACKAGE_TOO_LARGE' : 'PACKAGE_UNREADABLE');
  }
  return entries;
}

function jsonObject(bytes: Buffer, code: PackageReadCode = 'PACKAGE_UNREADABLE'): Record<string, unknown> {
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch (error) {
    fail(error instanceof RangeError ? 'PACKAGE_TOO_COMPLEX' : code);
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) fail(code);
  return value as Record<string, unknown>;
}

function assertSize(documents: unknown[]): void {
  let values = 0;
  const visit = (value: unknown, depth: number): void => {
    if (++values > MAX_VALUES || depth > MAX_DEPTH) fail('PACKAGE_TOO_COMPLEX');
    if (value !== null && typeof value === 'object') for (const item of Object.values(value)) visit(item, depth + 1);
  };
  documents.forEach((document) => visit(document, 0));
}

/** The manifest and the documents of a package, each as the manifest says it is. */
export function readPackage(bytes: Buffer): PackageContent {
  const entries = readEntries(bytes);
  const manifestBytes = entries.get(PACKAGE_ENTRIES.manifest) ?? fail('PACKAGE_UNREADABLE');
  const given = jsonObject(manifestBytes);
  if (typeof given.format === 'string' && given.format !== PACKAGE_FORMAT) fail('PACKAGE_VERSION_UNSUPPORTED');
  const parsed = packageManifestSchema.safeParse(given);
  if (!parsed.success) fail('PACKAGE_UNREADABLE');
  const manifest = parsed.data!;

  const rest = [...entries.keys()].filter((name) => name !== PACKAGE_ENTRIES.manifest);
  if (rest.length !== Object.keys(manifest.files).length) fail('PACKAGE_DAMAGED');
  for (const name of rest) {
    const content = entries.get(name)!;
    const facts = Object.prototype.hasOwnProperty.call(manifest.files, name) ? manifest.files[name] : undefined;
    if (!facts || facts.bytes !== content.length || facts.sha256 !== createHash('sha256').update(content).digest('hex')) fail('PACKAGE_DAMAGED');
  }
  const has = (name: string) => entries.has(name);
  if (!has(PACKAGE_ENTRIES.ontology) || has(PACKAGE_ENTRIES.semanticModel) !== (manifest.semanticModel !== null)) fail('PACKAGE_DAMAGED');
  if (has(PACKAGE_ENTRIES.mapping) && !has(PACKAGE_ENTRIES.semanticModel)) fail('PACKAGE_DAMAGED');

  const read = (name: string) => (has(name) ? jsonObject(entries.get(name)!) : null);
  const content = {
    manifest,
    ontology: read(PACKAGE_ENTRIES.ontology)!,
    mapping: read(PACKAGE_ENTRIES.mapping),
    semanticModel: read(PACKAGE_ENTRIES.semanticModel),
  };
  assertSize([content.ontology, content.mapping, content.semanticModel]);
  return content;
}
