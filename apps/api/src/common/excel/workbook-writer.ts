/**
 * Writes a Knecta workbook from a plain description (XL.2, #1259). `exceljs`
 * writes it; `jszip` adds what that library leaves out, the calculated column
 * of a table. It is synchronous work for the most part: run it through
 * `WorkbookProcess`, never on the API's thread.
 *
 * Stored text is always a string cell. A formula is built from the constants of
 * the description only, never from stored text.
 */
import * as ExcelJS from 'exceljs';
import JSZip = require('jszip');
import { textForCell } from './cell-text';
import * as look from './workbook.look';
import {
  CHECK_HEADER,
  ID_HEADER,
  LISTS_SHEET,
  MAX_FILE_BYTES,
  MAX_ROWS,
  MAX_TOTAL_ROWS,
  META_SHEET,
  WorkbookError,
  type ColumnSpec,
  type SheetSpec,
  type WorkbookInput,
} from './workbook.types';

const { COLOR, FIRST_ROW, HEADER_ROW, ROW_HEIGHT, TEXT } = look;

type Sheet = WorkbookInput['sheets'][number];

/** `dataValidations` is left out of the typings of `exceljs`; it takes a range. */
type RangedSheet = ExcelJS.Worksheet & {
  dataValidations: { add(range: string, validation: ExcelJS.DataValidation): void };
};

const argb = (color: string) => ({ argb: `FF${color}` });
const solid = (color: string): ExcelJS.Fill => ({ type: 'pattern', pattern: 'solid', fgColor: argb(color), bgColor: argb(color) });
const font = (more: Partial<ExcelJS.Font> = {}): Partial<ExcelJS.Font> => ({ ...look.FONT, color: argb(COLOR.ink), ...more });
const thin = (color: string): Partial<ExcelJS.Border> => ({ style: 'thin', color: argb(color) });

/** A literal of an Excel formula. */
const quoted = (text: string) => `"${text.replace(/"/g, '""')}"`;

/** `_x0041_` in a text means a character to Excel; this keeps the text as it is. */
const literal = (text: string) => text.replace(/_(?=x[0-9A-Fa-f]{4}_)/g, '_x005F_');

/** A string cell, never a formula; nothing for no text. */
function put(cell: ExcelJS.Cell, text: string | null | undefined): string {
  const clean = textForCell(text ?? '');
  if (clean !== '') cell.value = literal(clean);
  return clean;
}

function columnLetter(column: number): string {
  let letters = '';
  for (let left = column; left > 0; left = Math.floor((left - 1) / 26)) {
    letters = String.fromCharCode(65 + ((left - 1) % 26)) + letters;
  }
  return letters;
}

/** `$B$6:$B$2005` on a sheet, as a defined name takes it. */
const rangeOn = (sheet: string, column: number, from: number, to: number) => {
  const letter = columnLetter(column);
  return `'${sheet.replace(/'/g, "''")}'!$${letter}$${from}:$${letter}$${to}`;
};

const lastListRow = (rows: number) => Math.max(look.SPARE_ROWS_END, HEADER_ROW + rows);

function assertWithinLimits(input: WorkbookInput): void {
  const rows = input.sheets.map((sheet) => sheet.rows.length);
  if (rows.some((count) => count > MAX_ROWS) || rows.reduce((a, b) => a + b, 0) > MAX_TOTAL_ROWS) {
    throw new WorkbookError('workbook_too_large');
  }
}

/** Row 1 and 2 of every sheet, as wide as `width` columns. */
function addSheet(book: ExcelJS.Workbook, name: string, title: string, subtitle: string, tab: string, width: number): ExcelJS.Worksheet {
  const sheet = book.addWorksheet(name, {
    properties: { tabColor: argb(tab) },
    views: [{ showGridLines: false }],
    pageSetup: { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0, margins: look.PAGE_MARGINS },
    headerFooter: { oddFooter: look.FOOTER },
  });
  const rows = [
    [1, title, ROW_HEIGHT.title, font({ size: 16, bold: true, color: argb(COLOR.white) })],
    [2, subtitle, ROW_HEIGHT.subtitle, font({ color: argb(COLOR.subtitle) })],
  ] as const;
  for (const [row, text, height, style] of rows) {
    for (let column = 1; column <= width; column++) sheet.getCell(row, column).fill = solid(COLOR.petrolDark);
    const cell = sheet.getCell(row, 1);
    put(cell, text);
    cell.font = style;
    cell.alignment = { vertical: 'middle', indent: 1 };
    sheet.getRow(row).height = height;
  }
  return sheet;
}

/** A column header inside a structured reference: Excel escapes these with an apostrophe. */
const inReference = (header: string) => header.replace(/['#[\]]/g, "'$&");

/**
 * The nested `IF`s of the Check column. A row with nothing in any column, such
 * as the one of an empty table, stays blank.
 */
const checkFormula = (spec: SheetSpec) => {
  const checks = spec.check.reduceRight((rest, { when, message }) => `IF(${when},${quoted(message)},${rest})`, quoted(TEXT.ok));
  const blank = spec.columns.map((column) => `${spec.table}[[#This Row],[${inReference(column.header)}]]=""`).join(',');
  return `IF(AND(${blank}),"",${checks})`;
};

/** How many lines of text a cell of this width shows. */
function linesOf(text: string, column: ColumnSpec): number {
  const perLine = Math.max(Math.floor(column.width * (column.code ? 1 : 1.05)), 1);
  return text.split('\n').reduce((sum, line) => sum + Math.max(Math.ceil(line.length / perLine), 1), 0);
}

function addDataSheet(book: ExcelJS.Workbook, { spec, rows }: Sheet): void {
  const headers = [CHECK_HEADER, ...spec.columns.map((column) => column.header), ID_HEADER];
  const width = headers.length;
  const sheet = addSheet(book, spec.name, spec.title, spec.subtitle, COLOR.petrol, width);
  sheet.views = [{ state: 'frozen', xSplit: 1 + spec.frozenColumns, ySplit: HEADER_ROW, showGridLines: false }];
  sheet.pageSetup.printTitlesRow = `${HEADER_ROW}:${HEADER_ROW}`;

  const legend = sheet.getCell(3, 1);
  legend.value = TEXT.legend;
  legend.font = font({ size: 9, italic: true, color: argb(COLOR.muted) });
  legend.alignment = { vertical: 'middle', indent: 1 };
  sheet.getRow(3).height = ROW_HEIGHT.legend;
  sheet.getRow(4).height = ROW_HEIGHT.gap;

  // A table needs a data row
  const count = Math.max(rows.length, 1);
  sheet.addTable({
    name: spec.table,
    displayName: spec.table,
    ref: `A${HEADER_ROW}`,
    headerRow: true,
    totalsRow: false,
    style: { theme: look.TABLE_STYLE, showRowStripes: false },
    columns: headers.map((name) => ({ name, filterButton: true })),
    rows: Array.from({ length: count }, () => headers.map(() => null)),
  });

  const columnStyle = (color: string, help: string, index: number) => {
    const cell = sheet.getCell(HEADER_ROW, index);
    cell.font = font({ bold: true, color: argb(COLOR.white) });
    cell.fill = solid(color);
    cell.alignment = { horizontal: 'left', vertical: 'middle', wrapText: true, indent: 1 };
    cell.border = { right: thin(COLOR.white) };
    cell.note = { texts: [{ text: help }] };
  };
  columnStyle(look.HEADER_COLOR.information, TEXT.checkHelp, 1);
  spec.columns.forEach((column, index) => columnStyle(look.HEADER_COLOR[column.kind], column.help, index + 2));
  columnStyle(look.HEADER_COLOR.optional, TEXT.idHelp, width);
  sheet.getRow(HEADER_ROW).height = ROW_HEIGHT.header;

  sheet.getColumn(1).width = look.CHECK_WIDTH;
  spec.columns.forEach((column, index) => (sheet.getColumn(index + 2).width = column.width));
  sheet.getColumn(width).width = look.ID_WIDTH;
  sheet.getColumn(width).hidden = true;

  const styleOf = (more: Partial<ExcelJS.Font>, code = false): Partial<ExcelJS.Style> => ({
    font: code ? { ...look.CODE_FONT, color: argb(COLOR.ink), ...more } : font(more),
    alignment: { horizontal: 'left', vertical: 'top', wrapText: true, indent: 1 },
    border: { right: thin(COLOR.line), bottom: thin(COLOR.line) },
  });
  const styles = [
    styleOf({}),
    ...spec.columns.map((column, index) => styleOf(index === 0 ? { bold: true } : {}, column.code)),
    styleOf({ color: argb(COLOR.muted) }),
  ];

  const formula = checkFormula(spec);
  for (let index = 0; index < count; index++) {
    const row = sheet.getRow(FIRST_ROW + index);
    const values = rows[index];
    for (let column = 1; column <= width; column++) row.getCell(column).style = styles[column - 1];
    let lines = 1;
    let filled = false;
    spec.columns.forEach((column, at) => {
      const text = put(row.getCell(at + 2), values?.cells[column.key]);
      if (!text) return;
      filled = true;
      lines = Math.max(lines, linesOf(text, column));
    });
    row.getCell(1).value = { formula, result: filled ? TEXT.ok : '' };
    put(row.getCell(width), values?.id);
    row.height = Math.min(Math.max(ROW_HEIGHT.min, ROW_HEIGHT.line * lines + ROW_HEIGHT.padding), ROW_HEIGHT.max);
  }

  const end = lastListRow(rows.length);
  spec.columns.forEach((column, index) => {
    if (!column.list) return;
    const letter = columnLetter(index + 2);
    (sheet as RangedSheet).dataValidations.add(`${letter}${FIRST_ROW}:${letter}${end}`, {
      type: 'list',
      formulae: [column.list.name],
      allowBlank: true,
      showErrorMessage: column.list.strict,
      errorTitle: TEXT.listErrorTitle,
      // Excel takes 225 characters
      error: TEXT.listError + column.help.slice(0, 150),
    });
  });

  sheet.addConditionalFormatting({
    ref: `A${FIRST_ROW}:A${end}`,
    rules: [
      {
        type: 'expression',
        priority: 1,
        formulae: [`$A${FIRST_ROW}=${quoted(TEXT.ok)}`],
        style: { font: { bold: true, color: argb(COLOR.ok) }, fill: solid(COLOR.okFill) },
      },
      {
        type: 'expression',
        priority: 2,
        formulae: [`LEN($A${FIRST_ROW})>2`],
        style: { font: { bold: true, color: argb(COLOR.error) }, fill: solid(COLOR.errorFill) },
      },
    ],
  });
}

/** The header of a column by its key; a description that names none is a mistake in code. */
function columnOf(sheet: Sheet | undefined, key: string): { index: number; header: string } {
  const index = sheet?.spec.columns.findIndex((column) => column.key === key) ?? -1;
  if (index < 0) throw new Error(`No column "${key}" in the workbook`);
  return { index: index + 2, header: sheet!.spec.columns[index].header };
}

function addStartSheet(book: ExcelJS.Workbook, input: WorkbookInput): void {
  const { start, sheets } = input;
  const last = look.START_WIDTHS.length;
  const sheet = addSheet(book, TEXT.startSheet, start.title, start.subtitle, COLOR.copper, last);
  sheet.pageSetup.fitToHeight = 1;
  look.START_WIDTHS.forEach((width, index) => (sheet.getColumn(index + 1).width = width));

  let row = 4;
  const heading = (title: string) => {
    for (let column = 2; column <= last; column++) sheet.getCell(row, column).border = { bottom: { style: 'medium', color: argb(COLOR.copper) } };
    const cell = sheet.getCell(row, 2);
    cell.value = title;
    cell.font = font({ size: 12, bold: true, color: argb(COLOR.petrolDark) });
  };
  /** A label, and a text over the other three columns. */
  const line = (label: string, text: string, labelFont: Partial<ExcelJS.Font>, height: number) => {
    row++;
    const [first, second] = [sheet.getCell(row, 2), sheet.getCell(row, 3)];
    put(first, label);
    put(second, text);
    first.font = labelFont;
    second.font = font();
    first.alignment = { vertical: 'top', wrapText: true };
    second.alignment = { vertical: 'top', wrapText: true };
    sheet.mergeCells(row, 3, row, last);
    sheet.getRow(row).height = height;
  };

  heading(TEXT.howTo);
  start.steps.forEach(([title, text], index) => line(`${index + 1}.  ${title}`, text, font({ bold: true }), 32));

  row += 2;
  heading(TEXT.contents);
  row++;
  TEXT.contentsHeaders.forEach((header, index) => {
    const cell = sheet.getCell(row, index + 2);
    cell.value = header;
    cell.font = font({ bold: true, color: argb(COLOR.white) });
    cell.fill = solid(COLOR.petrol);
    cell.alignment = { indent: 1, horizontal: index < 2 ? 'left' : 'center' };
  });

  const first = row + 1;
  for (const entry of sheets) {
    const { spec, rows, description, countColumn } = entry;
    row++;
    const counted = columnOf(entry, countColumn).header;
    const filled = rows.filter((values) => textForCell(values.cells[countColumn] ?? '') !== '').length;

    const link = `#'${spec.name.replace(/'/g, "''")}'!A${HEADER_ROW}`;
    sheet.getCell(row, 2).value = { formula: `HYPERLINK(${quoted(link)},${quoted(spec.name)})`, result: spec.name };
    sheet.getCell(row, 2).font = font({ bold: true, color: argb(COLOR.petrol), underline: 'single' });
    put(sheet.getCell(row, 3), description);
    sheet.getCell(row, 3).font = font();
    sheet.getCell(row, 4).value = { formula: `COUNTA(${spec.table}[${counted}])`, result: filled };
    sheet.getCell(row, 4).font = font();
    sheet.getCell(row, 5).value = { formula: `SUMPRODUCT(--(LEN(${spec.table}[${CHECK_HEADER}])>2))`, result: 0 };
    sheet.getCell(row, 5).font = font({ bold: true });
    for (let column = 2; column <= last; column++) {
      const cell = sheet.getCell(row, column);
      cell.border = { bottom: thin(COLOR.line) };
      cell.alignment =
        column < 4 ? { indent: 1, vertical: 'middle', wrapText: column === 3 } : { horizontal: 'center', vertical: 'middle' };
    }
    sheet.getRow(row).height = 22;
  }

  row++;
  const sum = sheets.length > 0 ? `SUM(E${first}:E${row - 1})` : '0';
  sheet.getCell(row, 2).value = TEXT.ready;
  sheet.getCell(row, 2).font = font({ bold: true });
  sheet.getCell(row, 3).value = {
    formula: `IF(${sum}=0,${quoted(TEXT.readyYes)},${quoted(TEXT.readyNo[0])}&${sum}&${quoted(TEXT.readyNo[1])})`,
    result: TEXT.readyYes,
  };
  sheet.getCell(row, 3).font = font({ bold: true });
  sheet.mergeCells(row, 3, row, last);
  for (const column of [2, 3]) {
    sheet.getCell(row, column).fill = solid(COLOR.soft);
    sheet.getCell(row, column).alignment = { indent: 1, vertical: 'middle', wrapText: true };
  }
  sheet.getRow(row).height = 30;

  if (sheets.length > 0) {
    sheet.addConditionalFormatting({
      ref: `E${first}:E${row - 1}`,
      rules: [
        {
          type: 'expression',
          priority: 1,
          formulae: [`E${first}>0`],
          style: { font: { bold: true, color: argb(COLOR.error) }, fill: solid(COLOR.errorFill) },
        },
        { type: 'expression', priority: 2, formulae: [`E${first}=0`], style: { font: { bold: true, color: argb(COLOR.ok) } } },
      ],
    });
  }

  row += 2;
  heading(TEXT.about);
  for (const [label, text] of start.facts) {
    line(label, text, font({ color: argb(COLOR.muted) }), Math.min(16 * (1 + Math.floor(text.length / 90)) + 2, ROW_HEIGHT.max));
  }
}

/** The hidden sheets of the fixed lists and the facts about the file, and the defined names of all lists. */
function addHiddenSheets(book: ExcelJS.Workbook, input: WorkbookInput): void {
  const lists = book.addWorksheet(LISTS_SHEET, { state: 'hidden' });
  let column = 0;
  for (const [name, list] of Object.entries(input.lists)) {
    if (Array.isArray(list)) {
      column++;
      list.forEach((value, index) => put(lists.getCell(index + 1, column), value));
      book.definedNames.add(rangeOn(LISTS_SHEET, column, 1, Math.max(list.length, 1)), name);
    } else {
      const sheet = input.sheets.find((entry) => entry.spec.key === list.sheet);
      const { index } = columnOf(sheet, list.column);
      book.definedNames.add(rangeOn(sheet!.spec.name, index, FIRST_ROW, lastListRow(sheet!.rows.length)), name);
    }
  }

  const meta = book.addWorksheet(META_SHEET, { state: 'hidden' });
  Object.entries({ format: input.format, ...input.meta }).forEach(([key, value], index) => {
    put(meta.getCell(index + 1, 1), key);
    put(meta.getCell(index + 1, 2), value);
  });
}

const xmlText = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Order worksheet elements and make Check a calculated column so new rows inherit its formula. */
async function finishWorkbook(bytes: Buffer, specs: SheetSpec[]): Promise<Buffer> {
  const zip = await JSZip.loadAsync(bytes);
  // ExcelJS puts the drawing for header notes last. SpreadsheetML requires
  // legacyDrawing before tableParts, or Excel can repair the sheet on open.
  for (const file of zip.file(/^xl\/worksheets\/sheet\d+\.xml$/)) {
    const xml = await file.async('string');
    const ordered = xml.replace(/(<tableParts\b[^>]*>.*?<\/tableParts>)(<legacyDrawing\b[^>]*\/>)/, '$2$1');
    if (ordered !== xml) zip.file(file.name, ordered);
  }
  const formulas = new Map(specs.map((spec) => [spec.table, checkFormula(spec)]));
  for (const file of zip.file(/^xl\/tables\/table\d+\.xml$/)) {
    // The library also writes the words of a totals row, which these tables do not have
    const xml = (await file.async('string')).replace(/ totalsRow(Label="Total"|Function="none")/g, '');
    const formula = formulas.get(/<table [^>]*?\bname="([^"]*)"/.exec(xml)?.[1] ?? '');
    const changed = xml.replace(
      /<tableColumn id="1"([^>]*?)\s*\/>/,
      (_all, attributes: string) =>
        `<tableColumn id="1"${attributes}><calculatedColumnFormula>${xmlText(formula ?? '')}</calculatedColumnFormula></tableColumn>`,
    );
    if (formula === undefined || changed === xml) throw new Error('A table of the workbook has no Check column to calculate');
    zip.file(file.name, changed);
  }
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

export async function writeWorkbook(input: WorkbookInput): Promise<Buffer> {
  assertWithinLimits(input);
  const book = new ExcelJS.Workbook();
  book.creator = TEXT.author;
  addStartSheet(book, input);
  for (const sheet of input.sheets) addDataSheet(book, sheet);
  addHiddenSheets(book, input);
  const written = Buffer.from(await book.xlsx.writeBuffer());
  const bytes = await finishWorkbook(written, input.sheets.map((sheet) => sheet.spec));
  if (bytes.length > MAX_FILE_BYTES) throw new WorkbookError('workbook_too_large');
  return bytes;
}
