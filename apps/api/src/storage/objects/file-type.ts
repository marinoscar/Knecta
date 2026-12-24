import { extname } from 'path';

/**
 * File type of an upload, determined from its content.
 *
 * Pure functions and one table. Nothing here reads a file, a stream or a
 * setting; the callers pass the leading bytes, the file name and the type the
 * client declared.
 *
 * How a type is determined:
 *  - `signature`: the leading bytes identify the format on their own (images,
 *    PDF, video). The name and the declared type are ignored.
 *  - `zip` / `cfb`: the leading bytes identify the container (a zip archive or
 *    an OLE compound file), and the extension says which format inside it
 *    (.xlsx, .xls, ...). The container is proven, the format inside is not.
 *  - `text`: the format has no signature. The leading bytes must be text (no
 *    NUL byte, unless a UTF-16 byte order mark opens the file), the extension
 *    names the format, and the declared type must agree with it.
 */

/** Bytes of content the detection needs. Callers pass at least this much when the file has it. */
export const FILE_TYPE_HEAD_BYTES = 8192;

type Family = 'signature' | 'zip' | 'cfb' | 'text';

interface FileTypeEntry {
  /** The type stored for the file. */
  mime: string;
  /** Extensions (lower case, with the dot); the first is the one used in storage keys. */
  extensions: string[];
  family: Family;
  /** Other types a client may declare for this format. */
  declaredAliases?: string[];
}

/** Declared types that say nothing about the format. */
const GENERIC_DECLARED = new Set(['', 'application/octet-stream', 'binary/octet-stream']);

export const FILE_TYPES: readonly FileTypeEntry[] = [
  // Images
  { mime: 'image/jpeg', extensions: ['.jpg', '.jpeg'], family: 'signature', declaredAliases: ['image/jpg', 'image/pjpeg'] },
  { mime: 'image/png', extensions: ['.png'], family: 'signature', declaredAliases: ['image/x-png'] },
  { mime: 'image/gif', extensions: ['.gif'], family: 'signature' },
  { mime: 'image/webp', extensions: ['.webp'], family: 'signature' },
  // Documents
  { mime: 'application/pdf', extensions: ['.pdf'], family: 'signature', declaredAliases: ['application/x-pdf'] },
  // Zip containers
  {
    mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    extensions: ['.xlsx'],
    family: 'zip',
  },
  {
    mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    extensions: ['.docx'],
    family: 'zip',
  },
  {
    mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    extensions: ['.pptx'],
    family: 'zip',
  },
  { mime: 'application/zip', extensions: ['.zip'], family: 'zip', declaredAliases: ['application/x-zip-compressed'] },
  // OLE compound files (Office 97-2003)
  { mime: 'application/vnd.ms-excel', extensions: ['.xls'], family: 'cfb', declaredAliases: ['application/excel', 'application/x-msexcel'] },
  { mime: 'application/msword', extensions: ['.doc'], family: 'cfb' },
  { mime: 'application/vnd.ms-powerpoint', extensions: ['.ppt'], family: 'cfb' },
  // Video
  { mime: 'video/mp4', extensions: ['.mp4', '.m4v'], family: 'signature' },
  { mime: 'video/quicktime', extensions: ['.mov'], family: 'signature' },
  { mime: 'video/webm', extensions: ['.webm'], family: 'signature' },
  { mime: 'video/x-msvideo', extensions: ['.avi'], family: 'signature', declaredAliases: ['video/avi', 'video/msvideo'] },
  // Text
  {
    mime: 'text/csv',
    extensions: ['.csv'],
    family: 'text',
    // Browsers on Windows with Excel installed declare a .csv as application/vnd.ms-excel.
    declaredAliases: ['application/csv', 'text/x-csv', 'text/comma-separated-values', 'text/plain', 'application/vnd.ms-excel'],
  },
  { mime: 'text/tab-separated-values', extensions: ['.tsv'], family: 'text', declaredAliases: ['text/plain'] },
  { mime: 'text/plain', extensions: ['.txt'], family: 'text' },
  { mime: 'application/json', extensions: ['.json'], family: 'text', declaredAliases: ['text/json', 'text/plain'] },
];

const BY_MIME = new Map(FILE_TYPES.map((entry) => [entry.mime, entry]));
const BY_EXTENSION = new Map(
  FILE_TYPES.flatMap((entry) => entry.extensions.map((ext) => [ext, entry] as const)),
);

export type FileTypeRefusal =
  /** The content is of no format in the table, and the extension names no text format. */
  | 'unknown_content'
  /** The content is a container (zip, compound file) and the extension names no format of that container. */
  | 'extension_mismatch'
  /** A text format whose leading bytes are not text. */
  | 'not_text'
  /** The declared type names another format than the extension (and, when known, the content). */
  | 'declared_mismatch'
  /** The extension names no format in the table (resumable init, where no content exists yet). */
  | 'unknown_extension';

export type FileTypeResult =
  | { ok: true; mimeType: string; extension: string }
  | { ok: false; reason: FileTypeRefusal };

/** The declared type without parameters (`text/csv; charset=utf-8` → `text/csv`), lower case. */
export function normalizeMimeType(value: string | undefined | null): string {
  return (value ?? '').split(';')[0].trim().toLowerCase();
}

function extensionOf(filename: string): string {
  return extname(filename ?? '').toLowerCase();
}

function startsWith(head: Buffer, bytes: number[], offset = 0): boolean {
  if (head.length < offset + bytes.length) return false;
  return bytes.every((byte, i) => head[offset + i] === byte);
}

function ascii(head: Buffer, start: number, end: number): string {
  return head.length >= end ? head.toString('latin1', start, end) : '';
}

/** ISO base media brands that are pictures, not video (HEIC, AVIF). */
const STILL_IMAGE_BRANDS = new Set(['heic', 'heix', 'hevc', 'hevx', 'mif1', 'msf1', 'avif', 'avis']);

/**
 * What the leading bytes say on their own: a type of the table, a container
 * family, or null when no signature matches.
 */
export function sniffSignature(head: Buffer): { mime: string } | { family: 'zip' | 'cfb' } | null {
  if (startsWith(head, [0xff, 0xd8, 0xff])) return { mime: 'image/jpeg' };
  if (startsWith(head, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return { mime: 'image/png' };
  const six = ascii(head, 0, 6);
  if (six === 'GIF87a' || six === 'GIF89a') return { mime: 'image/gif' };
  if (ascii(head, 0, 4) === 'RIFF') {
    const form = ascii(head, 8, 12);
    if (form === 'WEBP') return { mime: 'image/webp' };
    if (form === 'AVI ') return { mime: 'video/x-msvideo' };
    return null;
  }
  if (ascii(head, 0, 5) === '%PDF-') return { mime: 'application/pdf' };
  if (startsWith(head, [0x50, 0x4b, 0x03, 0x04])) return { family: 'zip' };
  if (startsWith(head, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) return { family: 'cfb' };
  if (ascii(head, 4, 8) === 'ftyp') {
    const brand = ascii(head, 8, 12);
    if (STILL_IMAGE_BRANDS.has(brand)) return null;
    return { mime: brand === 'qt  ' ? 'video/quicktime' : 'video/mp4' };
  }
  if (startsWith(head, [0x1a, 0x45, 0xdf, 0xa3])) {
    // EBML: WebM or Matroska. Only WebM is in the table; the doctype is in the header.
    return head.subarray(0, 64).includes('webm') ? { mime: 'video/webm' } : null;
  }
  return null;
}

/** Text as far as the leading bytes tell: no NUL byte, or UTF-16 with its byte order mark. */
export function looksLikeText(head: Buffer): boolean {
  if (startsWith(head, [0xff, 0xfe]) || startsWith(head, [0xfe, 0xff])) return true;
  return !head.includes(0);
}

function declaredAgrees(entry: FileTypeEntry, declared: string): boolean {
  return (
    GENERIC_DECLARED.has(declared) ||
    declared === entry.mime ||
    (entry.declaredAliases ?? []).includes(declared)
  );
}

function accepted(entry: FileTypeEntry): FileTypeResult {
  return { ok: true, mimeType: entry.mime, extension: entry.extensions[0] };
}

/**
 * The type of a file from its leading bytes, its name and its declared type.
 * `head` is the first FILE_TYPE_HEAD_BYTES of the content, or all of it when
 * the file is shorter.
 */
export function detectFileType(
  head: Buffer,
  filename: string,
  declaredType?: string | null,
): FileTypeResult {
  const sniffed = sniffSignature(head);
  const byExtension = BY_EXTENSION.get(extensionOf(filename));

  if (sniffed && 'mime' in sniffed) {
    return accepted(BY_MIME.get(sniffed.mime)!);
  }

  if (sniffed) {
    if (!byExtension || byExtension.family !== sniffed.family) {
      return { ok: false, reason: 'extension_mismatch' };
    }
    return accepted(byExtension);
  }

  // No signature: only a text format can be accepted.
  if (!byExtension || byExtension.family !== 'text') {
    return { ok: false, reason: 'unknown_content' };
  }
  if (!looksLikeText(head)) {
    return { ok: false, reason: 'not_text' };
  }
  if (!declaredAgrees(byExtension, normalizeMimeType(declaredType))) {
    return { ok: false, reason: 'declared_mismatch' };
  }
  return accepted(byExtension);
}

/**
 * The type a file claims before any content exists (resumable init): the
 * extension names the format, and the declared type must agree with it.
 * The content is checked against the result when the upload completes.
 */
export function resolveDeclaredFileType(
  filename: string,
  declaredType?: string | null,
): FileTypeResult {
  const byExtension = BY_EXTENSION.get(extensionOf(filename));
  if (!byExtension) {
    return { ok: false, reason: 'unknown_extension' };
  }
  if (!declaredAgrees(byExtension, normalizeMimeType(declaredType))) {
    return { ok: false, reason: 'declared_mismatch' };
  }
  return accepted(byExtension);
}

/**
 * Whether a type is on an allowed list. An entry is an exact type
 * (`application/pdf`), a whole family (`image/*`) or everything (`*` or
 * a slash between two stars).
 */
export function isMimeTypeAllowed(mimeType: string, allowed: readonly string[]): boolean {
  const type = normalizeMimeType(mimeType);
  return allowed.some((raw) => {
    const pattern = normalizeMimeType(raw);
    if (!pattern) return false;
    if (pattern === '*' || pattern === '*/*') return true;
    if (pattern.endsWith('/*')) return type.startsWith(pattern.slice(0, -1));
    return type === pattern;
  });
}
