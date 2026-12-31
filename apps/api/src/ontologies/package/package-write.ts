/** Writes the file of an ontology package (`package-format.ts`). Pure: it reads nothing. */
import { createHash } from 'crypto';
// Older CommonJS export (`export =`); no esModuleInterop needed
import JSZip = require('jszip');
import { yieldToEventLoop } from '../../common/utils/yield-to-event-loop';
import { ExcelJobError } from '../../excel-jobs/excel-job';
import {
  PACKAGE_ENTRIES,
  PACKAGE_FORMAT,
  PACKAGE_MAX_BYTES,
  PACKAGE_MAX_UNPACKED_BYTES,
  PACKAGE_NOT_INCLUDED,
  type PackageManifest,
} from './package-format';

export interface PackageContent {
  exportedAt: Date;
  ontology: PackageManifest['ontology'];
  semanticModel: PackageManifest['semanticModel'];
  documents: {
    ontology: unknown;
    /** Null when no concept has data. */
    mapping: unknown | null;
    /** Null without a semantic model. */
    semanticModel: unknown | null;
  };
}

function readme(content: PackageContent): string {
  const { ontology, semanticModel, documents } = content;
  const lines = [
    'Knecta ontology package',
    '',
    `Ontology: ${ontology.name}`,
    `Exported: ${content.exportedAt.toISOString()}`,
    '',
    'What is in it',
    `  ${PACKAGE_ENTRIES.ontology}: the business concepts (Apache Ossie 0.3 ontology).`,
    ...(documents.mapping ? [`  ${PACKAGE_ENTRIES.mapping}: where the concepts find their data (Ossie mapping).`] : []),
    ...(semanticModel
      ? [`  ${PACKAGE_ENTRIES.semanticModel}: the semantic model "${semanticModel.name}" (Apache Ossie 0.1.1).`]
      : ['  There is no semantic model: this ontology has none.']),
    `  ${PACKAGE_ENTRIES.manifest}: versions, sizes and checksums.`,
    '',
    'How to use it',
    '  Import the whole .knecta.zip file into Knecta and choose your own connections,',
    '  or import each JSON document on its own.',
    '',
    'What is not in it',
    ...Object.values(PACKAGE_NOT_INCLUDED).map((text) => `  - ${text}`),
  ];
  return `${lines.join('\n')}\n`;
}

/** The `.knecta.zip`. A package the import would refuse for its size ends the job with `package_too_large`. */
export async function writePackage(content: PackageContent): Promise<Buffer> {
  const entries: [string, Buffer][] = [];
  const documents: [string, unknown][] = [
    [PACKAGE_ENTRIES.ontology, content.documents.ontology],
    [PACKAGE_ENTRIES.mapping, content.documents.mapping],
    [PACKAGE_ENTRIES.semanticModel, content.documents.semanticModel],
  ];
  for (const [name, document] of documents) {
    if (document === null) continue;
    await yieldToEventLoop();
    entries.push([name, Buffer.from(`${JSON.stringify(document, null, 2)}\n`)]);
  }
  entries.push([PACKAGE_ENTRIES.readme, Buffer.from(readme(content))]);

  const manifest: PackageManifest = {
    format: PACKAGE_FORMAT,
    exportedAt: content.exportedAt.toISOString(),
    ontology: content.ontology,
    semanticModel: content.semanticModel,
    files: Object.fromEntries(
      entries.map(([name, bytes]) => [name, { sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length }]),
    ),
    notIncluded: Object.keys(PACKAGE_NOT_INCLUDED),
  };
  entries.unshift([PACKAGE_ENTRIES.manifest, Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`)]);
  if (entries.reduce((sum, [, bytes]) => sum + bytes.length, 0) > PACKAGE_MAX_UNPACKED_BYTES) {
    throw new ExcelJobError('package_too_large');
  }

  const zip = new JSZip();
  for (const [name, bytes] of entries) zip.file(name, bytes);
  const file = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  if (file.length > PACKAGE_MAX_BYTES) throw new ExcelJobError('package_too_large');
  return file;
}
