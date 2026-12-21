/**
 * A minimal, read-only ZIP reader for public pack archives (BM.21, #258).
 *
 * Reads the central directory, then streams one entry at a time (stored or
 * deflated) from the file: nothing is extracted to disk, so an entry name can
 * never write outside the pack folder (no path traversal), and a 1 GB dump is
 * never held in memory. ZIP64 archives are refused with a clear error.
 */
import * as fs from 'fs';
import { createInflateRaw } from 'zlib';
import type { Readable } from 'stream';
import { StringDecoder } from 'string_decoder';

export interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  size: number;
  localHeaderOffset: number;
}

const EOCD_SIG = 0x06054b50;
const CEN_SIG = 0x02014b50;
const LOC_SIG = 0x04034b50;

function readAt(fd: number, position: number, length: number): Buffer {
  const buf = Buffer.alloc(length);
  let read = 0;
  while (read < length) {
    const n = fs.readSync(fd, buf, read, length - read, position + read);
    if (n === 0) break;
    read += n;
  }
  return buf.subarray(0, read);
}

export class ZipReader {
  private constructor(
    readonly file: string,
    readonly entries: ZipEntry[],
  ) {}

  static open(file: string): ZipReader {
    const fd = fs.openSync(file, 'r');
    try {
      const size = fs.fstatSync(fd).size;
      const tailLength = Math.min(size, 0xffff + 22);
      const tail = readAt(fd, size - tailLength, tailLength);
      let eocd = -1;
      for (let i = tail.length - 22; i >= 0; i--) {
        if (tail.readUInt32LE(i) === EOCD_SIG) {
          eocd = i;
          break;
        }
      }
      if (eocd < 0) throw new Error(`${file} is not a ZIP archive (no end of central directory)`);
      const count = tail.readUInt16LE(eocd + 10);
      const cdSize = tail.readUInt32LE(eocd + 12);
      const cdOffset = tail.readUInt32LE(eocd + 16);
      if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
        throw new Error(`${file} is a ZIP64 archive, which this reader does not support`);
      }
      const cd = readAt(fd, cdOffset, cdSize);
      const entries: ZipEntry[] = [];
      let p = 0;
      for (let i = 0; i < count; i++) {
        if (cd.readUInt32LE(p) !== CEN_SIG) throw new Error(`${file}: corrupt central directory`);
        const method = cd.readUInt16LE(p + 10);
        const compressedSize = cd.readUInt32LE(p + 20);
        const uncompressed = cd.readUInt32LE(p + 24);
        const nameLength = cd.readUInt16LE(p + 28);
        const extraLength = cd.readUInt16LE(p + 30);
        const commentLength = cd.readUInt16LE(p + 32);
        const localHeaderOffset = cd.readUInt32LE(p + 42);
        if (compressedSize === 0xffffffff || uncompressed === 0xffffffff || localHeaderOffset === 0xffffffff) {
          throw new Error(`${file} has ZIP64 entries, which this reader does not support`);
        }
        const name = cd.toString('utf8', p + 46, p + 46 + nameLength);
        entries.push({ name, method, compressedSize, size: uncompressed, localHeaderOffset });
        p += 46 + nameLength + extraLength + commentLength;
      }
      return new ZipReader(file, entries);
    } finally {
      fs.closeSync(fd);
    }
  }

  find(name: string): ZipEntry | undefined {
    return this.entries.find((e) => e.name === name);
  }

  /** Entry names without directories and without macOS resource forks. */
  files(): ZipEntry[] {
    return this.entries.filter((e) => !e.name.endsWith('/') && !e.name.startsWith('__MACOSX/'));
  }

  /** A stream of the entry's uncompressed bytes. */
  stream(entry: ZipEntry): Readable {
    const fd = fs.openSync(this.file, 'r');
    let header: Buffer;
    try {
      header = readAt(fd, entry.localHeaderOffset, 30);
    } finally {
      fs.closeSync(fd);
    }
    if (header.readUInt32LE(0) !== LOC_SIG) throw new Error(`${this.file}: corrupt local header of ${entry.name}`);
    const start = entry.localHeaderOffset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28);
    if (entry.compressedSize === 0) {
      return fs.createReadStream(this.file, { start, end: start - 1 });
    }
    const raw = fs.createReadStream(this.file, { start, end: start + entry.compressedSize - 1 });
    if (entry.method === 0) return raw;
    if (entry.method === 8) {
      const inflate = createInflateRaw();
      raw.on('error', (e) => inflate.destroy(e));
      return raw.pipe(inflate);
    }
    raw.destroy();
    throw new Error(`${this.file}: ${entry.name} uses compression method ${entry.method}, which this reader does not support`);
  }

  async readText(name: string): Promise<string> {
    const entry = this.find(name);
    if (!entry) throw new Error(`${this.file} has no ${name}`);
    const chunks: Buffer[] = [];
    for await (const chunk of this.stream(entry)) chunks.push(chunk as Buffer);
    return Buffer.concat(chunks).toString('utf8').replace(/^\uFEFF/, '');
  }

  async *lines(name: string): AsyncIterable<string> {
    const entry = this.find(name);
    if (!entry) throw new Error(`${this.file} has no ${name}`);
    yield* streamLines(this.stream(entry));
  }
}

/** Lines of a UTF-8 stream, without their line ends. */
export async function* streamLines(stream: AsyncIterable<Buffer | string>): AsyncIterable<string> {
  const decoder = new StringDecoder('utf8');
  let rest = '';
  let first = true;
  for await (const chunk of stream) {
    let text = rest + (typeof chunk === 'string' ? chunk : decoder.write(chunk));
    if (first) {
      text = text.replace(/^\uFEFF/, '');
      first = false;
    }
    const parts = text.split('\n');
    rest = parts.pop() ?? '';
    for (const line of parts) yield line.endsWith('\r') ? line.slice(0, -1) : line;
  }
  rest += decoder.end();
  if (rest) yield rest.endsWith('\r') ? rest.slice(0, -1) : rest;
}
