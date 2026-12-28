/**
 * Files a person really makes (#1268): a Knecta export, edited and saved by
 * LibreOffice (`libreoffice/edit.py`), read by the real reader process and
 * laid over the model it was exported from.
 */
import JSZip = require('jszip');
import { readFileSync } from 'fs';
import { join } from 'path';
import { WorkbookProcess } from '../../../common/excel/workbook-process';
import { overlayModel, type ModelOverlayResult } from '../model-overlay';
import { modelSheetSpecs } from '../model-workbook';
import { SOURCES, document, ids } from './libreoffice/shop.document';

jest.setTimeout(120_000);

const bytesOf = (name: string) => readFileSync(join(__dirname, 'libreoffice', `${name}.xlsx`));
const read = (name: string) => new WorkbookProcess().read(bytesOf(name), Object.values(modelSheetSpecs()));

async function laid(name: string, mode: 'merge' | 'replace' = 'replace') {
  const stored = document();
  const workbook = await read(name);
  const result = overlayModel({ stored, ids: ids(), sources: SOURCES, databaseType: 'postgresql', workbook, mode });
  return { workbook, result };
}

const changes = (result: ModelOverlayResult) => result.changes.map((c) => [c.kind, c.change, c.key]);
const fieldOf = (result: ModelOverlayResult, dataset: string, name: string): any =>
  (result.document as any).semantic_model[0].datasets
    .find((d: any) => d.name === dataset)
    .fields.find((f: any) => f.name === name);
const partOf = async (name: string, part: RegExp) => {
  const zip = await JSZip.loadAsync(bytesOf(name));
  return Promise.all(zip.file(part).map((file) => file.async('string')));
};

describe('a file saved by LibreOffice', () => {
  it.each(['merge', 'replace'] as const)('changes nothing when nothing was edited (%s)', async (mode) => {
    expect((await partOf('resaved', /^docProps\/app\.xml$/))[0]).toContain('LibreOffice');

    const { workbook, result } = await laid('resaved', mode);

    expect(workbook.meta).toMatchObject({ format: expect.stringMatching(/^knecta\.semantic/) });
    expect(result.problems).toEqual([]);
    expect(result.changes).toEqual([]);
  });

  it('changes nothing for sorted rows, also those a filter hides', async () => {
    expect((await partOf('sorted-filtered', /^xl\/worksheets\/sheet\d+\.xml$/)).join('')).toContain('hidden="true"');

    const { workbook, result } = await laid('sorted-filtered');

    const names = workbook.sheets.fields.rows.map((row) => row.cells.field);
    expect(names).toHaveLength(5);
    expect(names).toEqual([...names].sort().reverse());
    expect(result.problems).toEqual([]);
    expect(result.changes).toEqual([]);
  });

  it('finds columns by their header after they were moved, and leaves an added one alone', async () => {
    const { result } = await laid('columns-moved');

    expect(result.problems).toEqual([]);
    expect(changes(result)).toEqual([['field', 'changed', 'orders.total']]);
    expect(fieldOf(result, 'orders', 'total').description).toBe('Amount with tax.');
    expect(JSON.stringify(result.document)).not.toContain('note ');
  });

  it('removes a row deleted in the middle in Replace only', async () => {
    expect((await laid('row-deleted', 'merge')).result.changes).toEqual([]);

    const { result } = await laid('row-deleted');

    expect(changes(result)).toEqual([['field', 'removed', 'orders.customer_id']]);
    // A relationship joins columns, not fields: it stays
    expect(result.problems).toEqual([]);
  });

  it('takes the second row with one Knecta ID as a new one', async () => {
    const { workbook, result } = await laid('row-copied');

    const copies = workbook.sheets.fields.rows.filter((row) => ['total', 'total_net'].includes(row.cells.field!));
    expect(copies.map((row) => row.id)).toEqual([copies[0].id, copies[0].id]);
    expect(result.problems).toEqual([]);
    expect(changes(result)).toEqual([['field', 'added', 'orders.total_net']]);
    expect(fieldOf(result, 'orders', 'total').description).toBe('Amount.');
  });

  it('finds the header after the title rows were deleted', async () => {
    const started = Date.now();
    const { workbook, result } = await laid('title-rows-deleted');

    // LibreOffice leaves every sheet reaching row 1,048,576; walking those rows took over 20 s
    expect(Date.now() - started).toBeLessThan(10_000);

    expect(Math.min(...workbook.sheets.fields.rows.map((row) => row.row))).toBe(2);
    expect(result.problems).toEqual([]);
    expect(result.changes).toEqual([]);
  });

  it('removes nothing for a sheet that was deleted', async () => {
    const { workbook, result } = await laid('sheet-deleted');

    expect(workbook.sheets.metrics).toBeUndefined();
    expect(result.problems).toEqual([]);
    expect(result.changes).toEqual([]);
  });

  it('takes a number, a date and the result of a formula typed into text cells as text', async () => {
    const { result } = await laid('typed-values');

    expect(result.problems).toEqual([]);
    expect(fieldOf(result, 'orders', 'total').description).toBe('1234.5');
    expect(fieldOf(result, 'orders', 'id').description).toBe('2026-12-28');
    expect(fieldOf(result, 'orders', 'customer_id').label).toBe('Buyer 2');
    expect(JSON.stringify(result.document)).not.toContain('(1+1)');
  });

  it('reads a link to another workbook as the value stored in the file, and follows nothing', async () => {
    expect(await partOf('external-link', /^xl\/externalLinks\/externalLink\d+\.xml$/)).toHaveLength(1);

    const { result } = await laid('external-link');

    expect(fieldOf(result, 'orders', 'total').description).toBe('Text of another workbook');
    expect(changes(result)).toEqual([['field', 'changed', 'orders.total']]);
    expect(JSON.stringify(result.document)).not.toContain('file:');
  });
});
