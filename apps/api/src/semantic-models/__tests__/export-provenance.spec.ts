/**
 * #1348: where an element comes from is display data of its row. No export holds
 * it: neither the Ossie documents nor the Excel workbook. The hash of a model
 * takes the document only, so no row can reach it.
 */
import JSZip from 'jszip';
import { writeWorkbook } from '../../common/excel/workbook-writer';
import { extractElements } from '../elements/element-document';
import { SemanticModelExcelService } from '../excel/semantic-model-excel.service';
import { SemanticModelsService } from '../semantic-models.service';

jest.setTimeout(60_000);

const VIEW = 'sales.vw_marker_7f3a';
const PROVENANCE = [{ kind: 'view', viewName: VIEW }];
const LEAK = /vw_marker_7f3a|provenance/i;

const DOCUMENT = {
  version: '0.1.1',
  semantic_model: [
    {
      name: 'shop',
      datasets: [
        {
          name: 'orders',
          source: 'db.public.orders',
          fields: [{ name: 'total', expression: { dialects: [{ dialect: 'ANSI_SQL', expression: 'total' }] } }],
        },
      ],
      metrics: [{ name: 'revenue', expression: { dialects: [{ dialect: 'ANSI_SQL', expression: 'SUM(orders.total)' }] } }],
    },
  ],
};

const SOURCE = { key: 'c-db', connectionId: 'c1', databaseName: 'db', connection: { name: 'c', dbType: 'postgresql' } };

/** The model with a row per element, each with provenance; handed out to whoever asks for the rows. */
function database() {
  const elements = extractElements(DOCUMENT).map((e, at) => ({
    id: `row-${at}`,
    kind: e.kind,
    key: e.key,
    inModel: true,
    provenance: PROVENANCE,
  }));
  const model = {
    id: 'm1',
    name: 'Shop',
    description: null,
    status: 'ready',
    model: DOCUMENT,
    modelVersion: 3,
    connectionId: 'c1',
    databaseName: 'db',
    connection: SOURCE.connection,
    sources: [SOURCE],
    elements,
  };
  const prisma: any = {
    semanticModel: { findUnique: async () => model, findUniqueOrThrow: async () => model },
    semanticModelRun: { findFirst: async () => null, findMany: async () => [] },
    semanticModelElement: { findMany: jest.fn(async () => elements) },
    auditEvent: { create: async () => ({}) },
    ontology: { count: async () => 0 },
    $transaction: async (work: (tx: unknown) => unknown) => work(prisma),
  };
  return { prisma, elements };
}

describe('exports of a model whose element rows have provenance', () => {
  it.each(['0.1.1', '0.3'] as const)('the %s YAML holds none of it', async (spec) => {
    const { prisma } = database();

    const { body } = await new SemanticModelsService(prisma).exportDocument('m1', { format: 'yaml', spec });

    expect(body).toContain('revenue');
    expect(body).not.toMatch(LEAK);
  });

  it('the Excel workbook holds none of it, in any part of the file', async () => {
    const { prisma, elements } = database();
    let written: Buffer | undefined;
    const jobs = {
      start: async ({ work }: any) => {
        const job = {
          info: { userId: 'u1' },
          record: () => undefined,
          stepStarted: async () => undefined,
          stepEnded: async () => undefined,
          storeFile: async (file: { bytes: Buffer }) => void (written = file.bytes),
        };
        await work(job, new AbortController().signal);
      },
    };
    const service = new SemanticModelExcelService(
      prisma,
      jobs as never,
      { write: writeWorkbook } as never,
      { ensureRows: async () => ({ status: 'ready' }) } as never,
      { sourcesOf: async () => [SOURCE] } as never,
    );

    await service.export('m1', 'u1');

    const zip = await JSZip.loadAsync(written!);
    const parts = await Promise.all(Object.values(zip.files).map(async (file) => `${file.name}\n${file.dir ? '' : await file.async('string')}`));
    const all = parts.join('\n');
    // The rows did reach the export: their ids are in the workbook
    expect(prisma.semanticModelElement.findMany).toHaveBeenCalled();
    expect(all).toContain(elements.find((e) => e.key === 'revenue')!.id);
    expect(all).not.toMatch(LEAK);
  });
});
