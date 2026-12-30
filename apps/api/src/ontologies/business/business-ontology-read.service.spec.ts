import { load } from 'js-yaml';
import { semanticModelExportFileName } from '../../semantic-models/export-file-name';
import { BusinessOntologyReadService, businessExportFileName, serializeDocument } from './business-ontology-read.service';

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

describe('BusinessOntologyReadService.existingConceptNames (DIAG2.3, #545)', () => {
  it('returns the names that are concepts of the ontology, reading names only', async () => {
    const findMany = jest.fn().mockResolvedValue([{ name: 'Customer' }]);
    const service = new BusinessOntologyReadService({ ontologyConcept: { findMany } } as any);
    await expect(service.existingConceptNames('o1', ['Customer', 'Ghost'])).resolves.toEqual(['Customer']);
    expect(findMany).toHaveBeenCalledWith({
      where: { ontologyId: 'o1', name: { in: ['Customer', 'Ghost'] } },
      select: { name: true },
    });
    await expect(service.existingConceptNames('o1', [])).resolves.toEqual([]);
    expect(findMany).toHaveBeenCalledTimes(1);
  });
});

describe('BusinessOntologyReadService.exportMapping references (#766)', () => {
  const exportWith = (semanticModelName: string | null, semanticModel: unknown, format: 'yaml' | 'json') => {
    const service = new BusinessOntologyReadService({} as any);
    jest.spyOn(service, 'loadLayer').mockResolvedValue({
      ontology: { id: 'o1', name: 'Sales onto', description: null, semanticModelName, semanticModel },
      document: { version: '0.3.0.dev0', name: 'Sales onto', concepts: [] },
      mappings: [],
    } as any);
    return service.exportMapping('o1', format, async () => true);
  };

  it.each(['yaml', 'json'] as const)('names the %s downloads, and the semantic model by the name inside its export', async (format) => {
    const doc = await exportWith('Sales (row)', { semantic_model: [{ name: 'sales_inner', datasets: [] }] }, format);
    expect(doc.ontology_ref).toEqual({ name: 'Sales onto', iri: `./Sales_onto.ontology.${format}` });
    expect(doc.semantic_model_ref).toEqual({ name: 'sales_inner', iri: `./Sales_row.ossie-0.3.${format}` });
    expect(load(serializeDocument(doc, format).body)).toEqual(doc);
  });

  it('without a stored model refers by name alone, with no iri', async () => {
    const doc = await exportWith(null, undefined, 'yaml');
    expect(doc.semantic_model_ref).toEqual({ name: 'Sales onto' });
    expect(doc.ontology_ref.iri).toBe('./Sales_onto.ontology.yaml');
  });
});

describe('export file names (#766)', () => {
  it('keep only safe characters and never start hidden or climb a folder', () => {
    expect(semanticModelExportFileName(' ../Ventas año: 2026/Q1 ', '0.3', 'yaml')).toBe('Ventas_a_o_2026_Q1.ossie-0.3.yaml');
    expect(businessExportFileName(' ../Ventas año: 2026/Q1 ', 'mapping', 'json')).toBe('Ventas_a_o_2026_Q1.mapping.json');
    expect(semanticModelExportFileName('sales', '0.1.1', 'json')).toBe('sales.json');
  });

  it('fall back to a fixed stem when nothing safe remains', () => {
    expect(semanticModelExportFileName('///', '0.3', 'yaml')).toBe('semantic_model.ossie-0.3.yaml');
    expect(businessExportFileName('...', 'ontology', 'yaml')).toBe('ontology.ontology.yaml');
  });
});
