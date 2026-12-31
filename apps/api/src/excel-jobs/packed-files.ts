/**
 * Several uploaded files kept as the one file of a job (`excel_job_contents.file`):
 * a mapping document with its ontology document (OSL.8). The bytes are
 * `KPK1`, the length of the list, the list `[{ name, size }]` as JSON, then
 * the files one after the other.
 */
import type { ExcelJobFile } from './excel-job';

const MAGIC = Buffer.from('KPK1', 'latin1');

export function packFiles(files: readonly ExcelJobFile[]): Buffer {
  const list = Buffer.from(JSON.stringify(files.map(({ name, bytes }) => ({ name, size: bytes.length }))), 'utf8');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(list.length);
  return Buffer.concat([MAGIC, length, list, ...files.map((f) => f.bytes)]);
}

export function unpackFiles(packed: Buffer): ExcelJobFile[] {
  if (!packed.subarray(0, 4).equals(MAGIC)) throw new Error('Not packed files');
  let at = 8 + packed.readUInt32BE(4);
  const list = JSON.parse(packed.subarray(8, at).toString('utf8')) as { name: string; size: number }[];
  return list.map(({ name, size }) => ({ name, bytes: packed.subarray(at, (at += size)) }));
}
