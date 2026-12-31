import { createHash } from 'crypto';
import JSZip = require('jszip');
import { PackageReadError, readPackage, readEntries } from '../package-read';

const ontology = JSON.stringify({ version: '0.3.0.dev0', name: 'Ventas', concepts: [] });

async function zipOf(entries: Record<string, string>, manifest: object = {}): Promise<Buffer> {
  const zip = new JSZip();
  const files: Record<string, object> = {};
  for (const [name, value] of Object.entries(entries)) {
    zip.file(name, value);
    files[name] = { bytes: Buffer.byteLength(value), sha256: createHash('sha256').update(value).digest('hex') };
  }
  zip.file(
    'manifest.json',
    JSON.stringify({
      format: 'knecta.package/v1',
      exportedAt: '2026-12-01T00:00:00.000Z',
      ontology: { id: 'a', name: 'Ventas', layerVersion: 1, concepts: 0 },
      semanticModel: null,
      files,
      notIncluded: [],
      ...manifest,
    }),
  );
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

const codeOf = (read: () => unknown) => {
  try {
    read();
  } catch (error) {
    return (error as PackageReadError).code;
  }
  return 'read';
};

describe('reading a package (#1514)', () => {
  it('returns the documents of a package that is as its manifest says', async () => {
    const content = readPackage(await zipOf({ 'ontology.json': ontology }));
    expect(content).toMatchObject({ ontology: { name: 'Ventas' }, mapping: null, semanticModel: null });
  });

  it('refuses what is not one', async () => {
    expect(codeOf(() => readPackage(Buffer.from('text, and not an archive of any kind')))).toBe('PACKAGE_UNREADABLE');
    expect(codeOf(() => readEntries(Buffer.alloc(64)))).toBe('PACKAGE_UNREADABLE');
    const cut = (await zipOf({ 'ontology.json': ontology })).subarray(0, 40);
    expect(codeOf(() => readPackage(cut))).toBe('PACKAGE_UNREADABLE');
  });

  it('refuses another name, a folder and too many entries', async () => {
    for (const name of ['other.json', 'sub/ontology.json']) {
      const bytes = await zipOf({ 'ontology.json': ontology, [name]: '{}' });
      expect(codeOf(() => readPackage(bytes))).toBe('PACKAGE_ENTRY_REFUSED');
    }
    const many = await zipOf(Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`${i}.json`, '{}'])));
    expect(codeOf(() => readPackage(many))).toBe('PACKAGE_ENTRY_REFUSED');
  });

  it('stops at the unpacked limit', async () => {
    const bytes = await zipOf({ 'ontology.json': 'a'.repeat(5000) });
    expect(codeOf(() => readEntries(bytes, 1000))).toBe('PACKAGE_TOO_LARGE');
  });

  it('refuses another version, a changed entry, a mapping without a model and nesting without end', async () => {
    expect(codeOf(() => readPackage(Buffer.alloc(0)))).toBe('PACKAGE_UNREADABLE');
    const other = await zipOf({ 'ontology.json': ontology }, { format: 'knecta.package/v2' });
    expect(codeOf(() => readPackage(other))).toBe('PACKAGE_VERSION_UNSUPPORTED');
    const damaged = await zipOf({ 'ontology.json': ontology }, { files: { 'ontology.json': { bytes: Buffer.byteLength(ontology), sha256: '0'.repeat(64) } } });
    expect(codeOf(() => readPackage(damaged))).toBe('PACKAGE_DAMAGED');
    const lone = await zipOf({ 'ontology.json': ontology, 'mapping.json': '{}' });
    expect(codeOf(() => readPackage(lone))).toBe('PACKAGE_DAMAGED');
    const deep = await zipOf({ 'ontology.json': `{"a":${'['.repeat(200)}${']'.repeat(200)}}` });
    expect(codeOf(() => readPackage(deep))).toBe('PACKAGE_TOO_COMPLEX');
  });
});
