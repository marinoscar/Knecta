/** #1263: the rows of a workbook as the document of a new model. */
import { readWorkbook } from '../../../common/excel/workbook-reader';
import { writeWorkbook } from '../../../common/excel/workbook-writer';
import type { ReadWorkbook } from '../../../common/excel/workbook.types';
import { checkDocument } from '../../interchange/import-document';
import { modelFromRows } from '../model-from-rows';
import { modelSheetSpecs, templateWorkbook } from '../model-workbook';

jest.setTimeout(120_000);

const template = async (): Promise<ReadWorkbook> => readWorkbook(await writeWorkbook(templateWorkbook()), Object.values(modelSheetSpecs()));
const definition = (document: unknown) => (document as any).semantic_model[0];

describe('modelFromRows', () => {
  it('makes a valid Ossie 0.1.1 document of the filled template, named by the request', async () => {
    const { document, problems, changes } = modelFromRows(await template(), 'Sales');
    expect(problems).toEqual([]);
    expect(checkDocument(document).errors).toEqual([]);
    expect(definition(document).name).toBe('Sales');
    expect(definition(document).datasets.map((d: any) => d.source)).toEqual([
      'adventureworks.main.salesorderheader',
      'adventureworks.main.salesorderdetail',
    ]);
    expect(changes.every((c) => c.change === 'added')).toBe(true);
  });

  it('keeps the Source key of a row for the choice of connections', async () => {
    const workbook = await template();
    workbook.sheets.datasets.rows[0].cells.sourceKey = 'shop';
    const { document, problems } = modelFromRows(workbook, 'Sales');
    expect(problems).toEqual([]);
    expect(JSON.stringify(definition(document).datasets[0].custom_extensions)).toContain('shop');
  });

  it('takes Knecta ids of another model as nothing: every row is new', async () => {
    const workbook = await template();
    workbook.sheets.datasets.rows[0].id = '8b0f2a4e-2f43-4a53-9d1c-3f5f7c1f9a10';
    expect(modelFromRows(workbook, 'Sales').problems).toEqual([]);
  });

  it('says that a file without a dataset makes no model', async () => {
    const workbook = await template();
    for (const sheet of Object.values(workbook.sheets)) sheet.rows = [];
    const { problems } = modelFromRows(workbook, 'Sales');
    expect(problems).toEqual([expect.objectContaining({ severity: 'error', code: 'SHEET_EMPTY', sheet: 'Datasets' })]);
  });
});
