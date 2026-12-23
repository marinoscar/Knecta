import { BusinessOntologyReadService } from './business-ontology-read.service';

describe('BusinessOntologyReadService.getLayerVersion (DIAG2.1, #543)', () => {
  const findUnique = jest.fn();
  const service = new BusinessOntologyReadService({ ontologyBusinessModel: { findUnique } } as any);

  it('reads only the version of the layer', async () => {
    findUnique.mockResolvedValue({ version: 12 });
    await expect(service.getLayerVersion('o1')).resolves.toBe(12);
    expect(findUnique).toHaveBeenCalledWith({ where: { ontologyId: 'o1' }, select: { version: true } });
  });

  it('is 0 before the first write', async () => {
    findUnique.mockResolvedValue(null);
    await expect(service.getLayerVersion('o1')).resolves.toBe(0);
  });
});
