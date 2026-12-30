import * as ExcelJS from 'exceljs';
import { once } from 'events';
import { PassThrough, type Readable } from 'stream';
import { literal, textForCell } from './cell-text';

/**
 * A plain sheet of text, written while its rows are read, for a download with
 * more rows than should be in memory. Every cell is a string cell, never a
 * formula. An error of `batches` breaks the download off.
 */
export function streamXlsx(sheetName: string, headers: readonly string[], batches: AsyncIterable<(string | null)[][]>): Readable {
  const out = new PassThrough();
  const write = async () => {
    const book = new ExcelJS.stream.xlsx.WorkbookWriter({ stream: out, useSharedStrings: false, useStyles: false });
    const sheet = book.addWorksheet(sheetName);
    const add = (cells: readonly (string | null)[]) => sheet.addRow(cells.map((text) => literal(textForCell(text ?? '')) || null)).commit();
    add(headers);
    for await (const rows of batches) {
      if (out.destroyed) return;
      rows.forEach(add);
      // Slower readers slow the database down, not fill the memory. A reader who left ends it
      if (out.writableNeedDrain) await Promise.race([once(out, 'drain'), once(out, 'close')]);
    }
    await book.commit();
  };
  write().catch((error: Error) => out.destroy(error));
  return out;
}
