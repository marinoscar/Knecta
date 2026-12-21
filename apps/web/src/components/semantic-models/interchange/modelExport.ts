/**
 * The Export menu of the semantic model page (SMQ.15, SMQ.17): YAML or JSON,
 * in the stored Ossie 0.1.1 shape or the Ossie 0.3 development shape (export
 * only: storage stays 0.1.1). The download says what its headers say: a
 * document not valid against its schema, or 0.3 mappings that lost
 * information, come back as a warning to show.
 */
import {
  exportSemanticModel,
  type ExportSpec,
  type ExportedModelFile,
  type InterchangeFormat,
} from '../../../services/semanticModelInterchange';
import { saveFile } from '../../ontologies/business/downloads';

export interface ExportChoice {
  key: string;
  label: string;
  format: InterchangeFormat;
  spec: ExportSpec;
}

export const EXPORT_CHOICES: ExportChoice[] = [
  { key: 'yaml-0.1.1', label: 'YAML · Ossie 0.1.1', format: 'yaml', spec: '0.1.1' },
  { key: 'json-0.1.1', label: 'JSON · Ossie 0.1.1', format: 'json', spec: '0.1.1' },
  { key: 'yaml-0.3', label: 'YAML · Ossie 0.3 (development)', format: 'yaml', spec: '0.3' },
  { key: 'json-0.3', label: 'JSON · Ossie 0.3 (development)', format: 'json', spec: '0.3' },
];

export interface ExportOutcome {
  file: ExportedModelFile;
  severity: 'success' | 'warning';
  message: string;
}

/** The sentence after a download: what was saved, and anything the headers warn about. */
export function exportMessage(file: ExportedModelFile, choice: ExportChoice): Pick<ExportOutcome, 'severity' | 'message'> {
  const version = file.specVersion ?? choice.spec;
  const notes: string[] = [];
  if (file.specStatus === 'development') notes.push(`Ossie ${version} is a development version and may still change`);
  if (file.lossyMappings !== null && file.lossyMappings > 0) {
    notes.push(`${file.lossyMappings.toLocaleString('en-US')} ${file.lossyMappings === 1 ? 'mapping' : 'mappings'} could not carry all information portably`);
  }
  if (file.schemaValid === false) notes.push(`the document is not valid against the Ossie ${version} schema`);
  const saved = `Saved ${file.fileName}`;
  const lossy = (file.lossyMappings ?? 0) > 0 || file.schemaValid === false;
  return { severity: lossy ? 'warning' : 'success', message: notes.length ? `${saved}. Note: ${notes.join('; ')}.` : `${saved}.` };
}

/** Fetch one export and save it. */
export async function downloadModelExport(modelId: string, choice: ExportChoice): Promise<ExportOutcome> {
  const file = await exportSemanticModel(modelId, choice.format, choice.spec);
  saveFile(file);
  return { file, ...exportMessage(file, choice) };
}
