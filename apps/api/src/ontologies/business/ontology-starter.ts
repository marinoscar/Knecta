/**
 * The starter files of a new ontology in YAML or JSON (OSD.6, #1294): the
 * example of the Excel template as an Ossie document. Pure: no database, no
 * logging.
 */
import { exampleLayer } from './excel/ontology-workbook';
import { serializeDocument } from './business-ontology-read.service';
import { KNECTA_ANNOTATION, OSSIE_SPEC_VERSION, type OntologyDocument } from './business.types';

/**
 * How to use the file: a comment in YAML, the description in JSON, which has no
 * comments. A Merge import stores a file's description, so it stays short.
 */
const HELP = [
  'Replace the examples with your own.',
  'A concept is a thing the business talks about. An attribute is something known about it.',
  'A relationship is a sentence between two concepts. A domain is a part of the business.',
  'Choose this file under Import on the ontology.',
];

const DESCRIPTION = 'Example ontology: customers, products and sales orders.';

function starterDocument(description: string): OntologyDocument {
  return {
    version: OSSIE_SPEC_VERSION,
    name: 'Example',
    description,
    annotations: {
      [KNECTA_ANNOTATION.domains]: [{ name: 'Sales', description: 'What we sell, and to whom.' }],
    },
    concepts: exampleLayer().ontology.concepts,
  };
}

export function ontologyStarter(format: 'yaml' | 'json'): { fileName: string; contentType: string; body: string } {
  const { body, contentType, extension } = serializeDocument(starterDocument(format === 'json' ? HELP.join(' ') : DESCRIPTION), format);
  const comment = format === 'yaml' ? `${HELP.map((line) => `# ${line}`).join('\n')}\n` : '';
  return { fileName: `knecta-ontology-starter.${extension}`, contentType, body: `${comment}${body}` };
}
