import { load } from 'js-yaml';
import { exampleLayer, ontologyRows, ontologyTemplate } from './excel/ontology-workbook';
import { ontologyStarter } from './ontology-starter';

const yaml = ontologyStarter('yaml');
const json = ontologyStarter('json');
const fromYaml = load(yaml.body) as any;
const fromJson = JSON.parse(json.body);

describe('ontology starter files (#1294)', () => {
  it('names the files and their types', () => {
    expect([yaml.fileName, yaml.contentType]).toEqual(['knecta-ontology-starter.yaml', 'application/yaml; charset=utf-8']);
    expect([json.fileName, json.contentType]).toEqual(['knecta-ontology-starter.json', 'application/json; charset=utf-8']);
  });

  it('describes the same ontology in both, apart from the description', () => {
    const { description: a, ...restYaml } = fromYaml;
    const { description: b, ...restJson } = fromJson;
    expect(restYaml).toEqual(restJson);
    expect([fromYaml.version, fromYaml.name]).toEqual(['0.3.0.dev0', 'Example']);
    expect(fromYaml.annotations['knecta:domains']).toEqual([{ name: 'Sales', description: expect.any(String) }]);
    expect(a.length).toBeLessThan(80);
    expect(b.length).toBeLessThan(320);
  });

  it('has the concepts of the Excel template', () => {
    expect(fromYaml.concepts).toEqual(exampleLayer().ontology.concepts);
    const rows = ontologyRows({ ontology: {}, document: fromYaml, concepts: fromYaml.concepts.map((document: any) => ({ id: '', document, mapping: null })) });
    for (const { spec, rows: templateRows } of ontologyTemplate().sheets) {
      const key = spec.key as keyof typeof rows;
      const cells = (list: { cells: unknown }[]) => list.map((row) => JSON.stringify(row.cells)).sort();
      expect(cells(rows[key])).toEqual(cells(templateRows));
    }
  });

  it('starts the YAML with a comment that says what the words mean and where to import', () => {
    const comment = yaml.body.split('\n').filter((line) => line.startsWith('#'));
    expect(yaml.body.startsWith('# Replace the examples with your own.')).toBe(true);
    const text = comment.map((line) => line.slice(2)).join(' ');
    expect(fromJson.description).toBe(text);
    for (const word of ['concept', 'attribute', 'relationship', 'domain', 'Import']) expect(text).toContain(word);
  });
});
