import { importSuiteBusinessLayer, parseBusinessLayer, unmappedEntityConcepts, type BusinessLayerImporter } from './business-layer';

describe('suite business layer (DA4.17)', () => {
  const person = { id: 'user-1', roles: ['admin'] };
  const ontologyText = `name: t\nconcepts:\n  - name: Store\n    type: EntityType\n  - name: Survey\n    type: EntityType\n  - name: StoreId\n    type: ValueType\n`;
  const mappingText = `concept_mappings:\n  - concept: Store\n`;

  it('parses both documents and lists unmapped entity concepts', () => {
    const layer = parseBusinessLayer(ontologyText, mappingText);
    expect(layer.ontology.concepts).toHaveLength(3);
    expect(unmappedEntityConcepts(layer)).toEqual(['Survey']);
  });

  it('names the file that is not a document', () => {
    expect(() => parseBusinessLayer('name: t', mappingText, 'Suite x')).toThrow(/Suite x: business-ontology\.yaml/);
    expect(() => parseBusinessLayer(ontologyText, 'a: 1', 'Suite x')).toThrow(/business-mapping\.yaml/);
  });

  it('imports through the business import (mode replace, as the given user) and returns counts only', async () => {
    const layer = parseBusinessLayer(ontologyText, mappingText);
    const importer: BusinessLayerImporter = {
      importPackLayer: jest.fn().mockResolvedValue({ added: [{ name: 'Store' }], changed: [], removed: [{ name: 'Seeded' }], problems: [] }),
    };
    const log = jest.fn();
    await expect(importSuiteBusinessLayer(importer, 'onto-1', person, layer, log)).resolves.toEqual({ added: 1, changed: 0, removed: 1 });
    expect(importer.importPackLayer).toHaveBeenCalledWith('onto-1', { ontology: layer.ontology, mapping: layer.mapping }, person);
    expect(log.mock.calls[0][0]).not.toMatch(/Store|Seeded/);
  });

  it('fails the operation when the import refuses the documents', async () => {
    const layer = parseBusinessLayer(ontologyText, mappingText);
    const importer: BusinessLayerImporter = { importPackLayer: jest.fn().mockRejectedValue(new Error('422')) };
    await expect(importSuiteBusinessLayer(importer, 'onto-1', person, layer)).rejects.toThrow('422');
  });
});
