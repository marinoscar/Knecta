import { createHash } from 'crypto';
import JSZip = require('jszip');
import { packageManifestSchema } from '../package-format';
import { packageModelDocument, packageTables } from '../package-model';
import { writePackage, type PackageContent } from '../package-write';

const SOURCES = [
  { key: 'main', connectionId: 'c1', connectionName: 'Ventas', dbType: 'postgresql', databaseName: 'ventas' },
  { key: 'crm', connectionId: 'c2', connectionName: 'Clientes', dbType: 'snowflake', databaseName: 'crm' },
];

const extension = (knecta: object) => [{ vendor_name: 'COMMON', data: JSON.stringify({ knecta }) }];
const MODEL = {
  version: '0.1.1',
  semantic_model: [
    {
      name: 'ventas',
      datasets: [
        {
          name: 'pedido',
          source: 'ventas.public.pedido',
          custom_extensions: extension({ source_key: 'main' }),
          fields: [
            { name: 'estado', custom_extensions: extension({ data_type: 'text', sample_data: ['oculto'] }) },
            { name: 'canal', ai_context: { data_type: 'text', sample_data: ['oculto'], synonyms: ['via'] } },
          ],
        },
        { name: 'cliente', source: 'crm.public.cliente', custom_extensions: extension({ source_key: 'crm' }) },
      ],
    },
  ],
};

const content = (over: Partial<PackageContent> = {}): PackageContent => ({
  exportedAt: new Date('2026-12-30T12:00:00Z'),
  ontology: { id: 'o1', name: 'Ventas', layerVersion: 3, concepts: 2 },
  semanticModel: null,
  documents: { ontology: { name: 'Ventas' }, mapping: null, semanticModel: null },
  ...over,
});

describe('Ontology package (OSL.10)', () => {
  it('keeps the model as stored but for the sample values, and leaves the stored one as it was', () => {
    const before = JSON.stringify(MODEL);
    const document = packageModelDocument(MODEL);
    const text = JSON.stringify(document);
    expect(text).not.toContain('oculto');
    expect(text).not.toContain('sample_data');
    expect(text).toContain('data_type');
    expect(text).toContain('via');
    expect(JSON.stringify(MODEL)).toBe(before);
  });

  it('counts the tables of each source', () => {
    const { tables, sources } = packageTables(MODEL, SOURCES);
    expect(tables).toBe(2);
    expect(sources).toEqual([
      { key: 'main', connectionName: 'Ventas', dbType: 'postgresql', databaseName: 'ventas', tables: 1 },
      { key: 'crm', connectionName: 'Clientes', dbType: 'snowflake', databaseName: 'crm', tables: 1 },
    ]);
  });

  it('writes a manifest that agrees with the entries, and no entry for what is absent', async () => {
    const zip = await JSZip.loadAsync(await writePackage(content()));
    expect(Object.keys(zip.files).sort()).toEqual(['README.txt', 'manifest.json', 'ontology.json']);
    const manifest = packageManifestSchema.parse(JSON.parse(await zip.files['manifest.json'].async('string')));
    for (const [name, facts] of Object.entries(manifest.files)) {
      const bytes = await zip.files[name].async('nodebuffer');
      expect(facts).toEqual({ bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') });
    }
    const readme = await zip.files['README.txt'].async('string');
    expect(readme).toContain('There is no semantic model');
    expect(readme).toContain('Verified questions');
  });

  it('refuses a package the import would refuse for its unpacked size', async () => {
    const documents = { ontology: { text: 'a'.repeat(61 * 1024 * 1024) }, mapping: null, semanticModel: null };
    await expect(writePackage(content({ documents }))).rejects.toMatchObject({ code: 'package_too_large' });
  });
});
