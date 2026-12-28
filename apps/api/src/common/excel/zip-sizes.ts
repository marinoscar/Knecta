/**
 * What a zip archive unpacks to, measured before the spreadsheet library sees it
 * (#1279). The library unpacks every entry into memory outside the V8 heap, so
 * the memory limit of the reader process does not stop a small file that unpacks
 * to gigabytes. The sizes an archive declares can lie, so each entry is unpacked
 * here, one at a time, never past what is left of the limit.
 *
 * The entries are found the way the library finds them (SheetJS 0.18.5
 * `parse_zip`): the last end record, its count of entries on this disk, the
 * central directory, then the local header of each entry. Anything the two
 * could read differently is refused (#1282).
 */
import { inflateRawSync } from 'zlib';
import { MAX_UNPACKED_BYTES, WorkbookError } from './workbook.types';

const END_OF_DIRECTORY = Buffer.from([0x50, 0x4b, 0x05, 0x06]);
/** More than a workbook has; each entry costs a header to read and an inflate. */
const MAX_ENTRIES = 1_000;

/**
 * A part of an Apple iWork file. By this name the library reads the archive as
 * a Numbers file and unpacks the part a second time, past any size measured
 * here (#1282). A workbook has none.
 */
const isIworkPart = (name: string) => name.toLowerCase().replace(/[\\/]+/g, '/').endsWith('.iwa');

/**
 * Throws `workbook_too_large`, or `workbook_unreadable` for an archive that
 * cannot be walked, gives two counts of its entries, or holds an iWork part.
 */
export function assertUnpackedSize(bytes: Buffer, limit = MAX_UNPACKED_BYTES): void {
  let left = limit;
  const take = (size: number) => {
    left -= size;
    if (left < 0) throw new WorkbookError('workbook_too_large');
  };
  try {
    const end = bytes.lastIndexOf(END_OF_DIRECTORY, bytes.length - 4);
    if (end < 0) throw new WorkbookError('workbook_unreadable');
    // The library walks the count of this disk (offset 8), not the total (10)
    const entries = bytes.readUInt16LE(end + 8);
    if (entries !== bytes.readUInt16LE(end + 10)) throw new WorkbookError('workbook_unreadable');
    if (entries > MAX_ENTRIES) throw new WorkbookError('workbook_too_large');
    let at = bytes.readUInt32LE(end + 16);
    for (let entry = 0; entry < entries; entry++) {
      const local = bytes.readUInt32LE(at + 42);
      at += 46 + bytes.readUInt16LE(at + 28) + bytes.readUInt16LE(at + 30) + bytes.readUInt16LE(at + 32);

      const method = bytes.readUInt16LE(local + 8);
      const packed = bytes.readUInt32LE(local + 18);
      // The library sets this much aside before it unpacks
      const declared = bytes.readUInt32LE(local + 22);
      const nameLength = bytes.readUInt16LE(local + 26);
      // The library names an entry by its local header, not by the directory
      if (isIworkPart(bytes.toString('latin1', local + 30, local + 30 + nameLength))) {
        throw new WorkbookError('workbook_unreadable');
      }
      const data = local + 30 + nameLength + bytes.readUInt16LE(local + 28);
      let size: number;
      if (method === 0) size = Math.min(packed, Math.max(bytes.length - data, 0));
      else if (method === 8) size = inflateRawSync(bytes.subarray(data), { maxOutputLength: Math.max(left, 1) }).length;
      else throw new WorkbookError('workbook_unreadable');
      take(Math.max(size, declared));
    }
  } catch (error) {
    if (error instanceof WorkbookError) throw error;
    if ((error as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE') throw new WorkbookError('workbook_too_large');
    throw new WorkbookError('workbook_unreadable');
  }
}
