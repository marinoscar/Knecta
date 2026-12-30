/** The graph follows a saved workbook import, whatever fails after the save (#1279). */
import { BusinessOntologyService } from '../business-ontology.service';
import { body, composed, layerOf, sheetsOf, workbookOf } from '../excel/__tests__/fixtures';

it('refreshes the graph when the progress write after the save fails', async () => {
  const layer = layerOf(composed(body('Product')));
  const sheets = sheetsOf(layer);
  sheets.concepts[0].cells.description = 'What we sell.';
  const refreshProjection = jest.fn();
  const service = Object.assign(Object.create(BusinessOntologyService.prototype), {
    write: async (_id: string, _options: unknown, change: (stored: unknown) => Promise<unknown>) => {
      await change({ ...layer, model: { version: 1 } });
      return { dryRun: false, diff: { added: [], changed: ['Product'], removed: [] }, problems: [], layerVersion: 2 };
    },
    audit: async () => undefined,
    prisma: { semanticModel: { findUnique: async () => null } },
    refreshProjection,
  }) as BusinessOntologyService;
  const onStep = async (step: string) => {
    if (step === 'update_graph') throw new Error('progress not written');
  };

  await expect(
    service.importWorkbook('o1', { workbook: workbookOf(sheets), mode: 'merge', fileName: 'a.xlsx', dryRun: false, onStep }, 1, 'u1', async () => true),
  ).rejects.toThrow('progress not written');

  expect(refreshProjection).toHaveBeenCalledWith('o1', ['Product']);
});
