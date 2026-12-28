/** What is inside the file: the parts a person sees in Excel. */
import JSZip = require('jszip');
import * as XLSX from 'xlsx';
import { writeWorkbook } from '../workbook-writer';
import { COLOR } from '../workbook.look';
import { exampleInput, PARTS, THINGS } from './example';

let bytes: Buffer;
let files: Record<string, string>;
let book: string;
/** The XML of a sheet by its name. */
let sheets: Record<string, string>;

const unescape = (xml: string) =>
  xml.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const matching = (pattern: RegExp) => Object.keys(files).filter((name) => pattern.test(name)).map((name) => files[name]);

beforeAll(async () => {
  const input = exampleInput();
  input.lists.PartNames = { sheet: 'parts', column: 'part' };
  bytes = await writeWorkbook(input);
  const zip = await JSZip.loadAsync(bytes);
  files = Object.fromEntries(
    await Promise.all(zip.file(/\.(xml|vml|rels)$/).map(async (file) => [file.name, await file.async('string')])),
  );
  book = files['xl/workbook.xml'];
  const names = [...book.matchAll(/<sheet [^>]*?name="([^"]*)"/g)].map((match) => match[1]);
  sheets = Object.fromEntries(names.map((name, index) => [name, files[`xl/worksheets/sheet${index + 1}.xml`]]));
});

it('has Start here first and two hidden sheets', () => {
  expect(Object.keys(sheets)).toEqual(['Start here', 'Things', 'Parts of things', '_lists', '_knecta']);
  expect([...book.matchAll(/<sheet [^>]*?>/g)].map(([tag]) => /state="hidden"/.test(tag))).toEqual([false, false, false, true, true]);
});

it('has a table per sheet whose Check column is calculated', () => {
  const tables = matching(/^xl\/tables\/table\d+\.xml$/);
  expect(tables.map((xml) => /<table [^>]*?\bname="([^"]*)"/.exec(xml)![1])).toEqual([THINGS.table, PARTS.table]);
  expect(tables[0]).toContain('ref="A5:G13"');
  expect(tables[0]).toContain('name="TableStyleLight1"');
  expect(tables[0]).toContain('showRowStripes="0"');
  expect(unescape(/<tableColumn id="1" name="Check"><calculatedColumnFormula>(.*?)<\/calculatedColumnFormula>/.exec(tables[0])![1])).toBe(
    'IF(AND(tblThings[[#This Row],[Name]]="",tblThings[[#This Row],[Description]]="",tblThings[[#This Row],[Kind]]="",tblThings[[#This Row],[Formula]]="",tblThings[[#This Row],[Used by]]=""),"",IF(tblThings[[#This Row],[Name]]="","Name is missing",IF(COUNTIF(tblThings[Name],tblThings[[#This Row],[Name]])>1,"Name is used ""twice""","OK")))',
  );
  expect(tables[1]).toContain('<calculatedColumnFormula>');
});

it('leaves Check blank and counts nothing to fix for a sheet without rows', async () => {
  const input = exampleInput();
  input.sheets[1].rows = [];
  const read = XLSX.read(await writeWorkbook(input), { type: 'buffer' });

  expect(read.Sheets['Parts of things'].A6).toMatchObject({ f: expect.stringMatching(/^IF\(AND\(.*\),"",IF\(/) });
  expect(read.Sheets['Parts of things'].A6.v ?? '').toBe('');
  const start = Object.values(read.Sheets['Start here']) as XLSX.CellObject[];
  expect(start.filter((cell) => cell.f?.startsWith('SUMPRODUCT')).map((cell) => cell.v)).toEqual([0, 0]);
  expect(start.find((cell) => cell.f?.startsWith('IF('))?.v).toBe('Yes: no row needs fixing. Knecta checks everything again before it saves.');
});

it('writes the Check formula with its result, and text as text', () => {
  const read = XLSX.read(bytes, { type: 'buffer' });
  expect(read.Sheets.Things.A6).toMatchObject({ v: 'OK', f: expect.stringContaining('IF(') });
  for (const address of ['B7', 'B8', 'B9', 'B10', 'B11']) {
    expect(read.Sheets.Things[address].t).toBe('s');
    expect(read.Sheets.Things[address].f).toBeUndefined();
  }
  const start = read.Sheets['Start here'];
  const formulas = Object.values(start).flatMap((cell) => ((cell as XLSX.CellObject).f ? [(cell as XLSX.CellObject).f] : []));
  expect(formulas).toEqual(
    expect.arrayContaining(['COUNTA(tblThings[Name])', 'SUMPRODUCT(--(LEN(tblThings[Check])>2))', 'COUNTA(tblParts[Part])']),
  );
  const values = XLSX.utils.sheet_to_json<unknown[]>(start, { header: 1 }).flat();
  expect(values).toEqual(expect.arrayContaining(['=not a formula', 'Yes: no row needs fixing. Knecta checks everything again before it saves.']));
});

it('has defined names for the lists and the print titles', () => {
  const names = Object.fromEntries(
    [...book.matchAll(/<definedName name="([^"]*)"[^>]*>(.*?)<\/definedName>/g)].map((match) => [
      `${match[1]}${/localSheetId="(\d+)"/.exec(match[0])?.[1] ?? ''}`,
      unescape(match[2]),
    ]),
  );
  expect(names.Kinds).toBe("'_lists'!$A$1:$A$2");
  expect(names.ThingNames).toBe('Things!$B$6:$B$2005');
  expect(names.PartNames).toBe("'Parts of things'!$C$6:$C$2005");
  expect(names['_xlnm.Print_Titles1']).toMatch(/Things'?!\$5:\$5$/);
  expect(names['_xlnm.Print_Titles2']).toBe("'Parts of things'!$5:$5");
});

it('has frozen panes, no gridlines, tab colours, a print layout and a hidden Knecta ID', () => {
  const things = sheets.Things;
  expect(things).toMatch(/<pane xSplit="2" ySplit="5" topLeftCell="C6"[^>]*state="frozen"/);
  expect(sheets['Parts of things']).toMatch(/<pane xSplit="3" ySplit="5"/);
  expect(things).toContain('showGridLines="0"');
  expect(things).toContain(`<tabColor rgb="FF${COLOR.petrol}"/>`);
  expect(sheets['Start here']).toContain(`<tabColor rgb="FF${COLOR.copper}"/>`);
  expect(things).toMatch(/<pageSetup [^>]*orientation="landscape"/);
  expect(things).toMatch(/<pageSetup [^>]*fitToHeight="0"/);
  expect(things).toContain('fitToPage="1"');
  expect(unescape(things)).toContain('<oddFooter>&LKnecta&RPage &P of &N</oddFooter>');
  expect(things).toMatch(/<col min="7" max="7"[^>]*hidden="1"/);
});

it('places the header note drawing before tableParts on every data sheet as Excel requires', () => {
  for (const spec of [THINGS, PARTS]) {
    expect(sheets[spec.name]).toMatch(/<legacyDrawing\b[^>]*\/><tableParts\b/);
  }
});

it('has a note on every header', () => {
  const comments = matching(/^xl\/comments\d+\.xml$/);
  expect(comments).toHaveLength(2);
  expect([...comments[0].matchAll(/<comment ref="([A-Z]+\d+)"/g)].map((match) => match[1])).toEqual(
    ['A5', 'B5', 'C5', 'D5', 'E5', 'F5', 'G5'],
  );
  expect(unescape(comments[0])).toContain('Calculated. OK, or what to fix in this row.');
});

it('has the drop-downs, strict or not, and the colours of Check', () => {
  const validation = (xml: string, sqref: string) => new RegExp(`<dataValidation [^>]*sqref="${sqref}"[^>]*>.*?</dataValidation>`).exec(xml)?.[0];
  const kinds = validation(sheets.Things, 'D6:D2005')!;
  expect(kinds).toContain('type="list"');
  expect(kinds).toContain('showErrorMessage="1"');
  expect(kinds).toContain('<formula1>Kinds</formula1>');
  const names = validation(sheets['Parts of things'], 'B6:B2005')!;
  expect(names).toContain('<formula1>ThingNames</formula1>');
  expect(names).not.toContain('showErrorMessage');
  expect(sheets.Things).toContain('<conditionalFormatting sqref="A6:A2005">');
  expect(files['xl/styles.xml']).toContain(`FF${COLOR.errorFill}`);
});
