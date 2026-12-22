/**
 * The downloads of the business ontology (BO.11): one concept, or the whole
 * model (ontology, mapping, semantic model), as YAML or JSON.
 *
 * Concept, ontology and mapping come from the business export endpoints
 * (their Content-Disposition names the file). The semantic model comes from
 * its existing YAML export, and its JSON from `GET /api/semantic-models/:id`.
 */
import { exportSemanticModelYaml, getSemanticModel } from '../../../services/api';
import { exportBusiness, exportConcept, type ExportFormat, type ExportedFile } from '../../../services/businessOntology';
import { fileStem } from './conceptDetailModel';

export type DownloadScope = 'concept' | 'ontology' | 'mapping' | 'semantic_model';

export interface DownloadChoice {
  scope: DownloadScope;
  format: ExportFormat;
}

export interface DownloadContext {
  ontologyId: string;
  conceptName?: string | null;
  semanticModelId?: string | null;
}

const CONTENT_TYPE: Record<ExportFormat, string> = {
  yaml: 'application/yaml; charset=utf-8',
  json: 'application/json; charset=utf-8',
};

/** The file a choice downloads (text, name and content type). */
export async function fetchDownload(choice: DownloadChoice, ctx: DownloadContext): Promise<ExportedFile> {
  const { scope, format } = choice;
  if (scope === 'concept') {
    if (!ctx.conceptName) throw new Error('No concept is selected');
    return exportConcept(ctx.ontologyId, ctx.conceptName, format);
  }
  if (scope === 'ontology' || scope === 'mapping') return exportBusiness(ctx.ontologyId, scope, format);
  if (!ctx.semanticModelId) throw new Error('This ontology has no semantic model');
  if (format === 'yaml') {
    const { yaml, name } = await exportSemanticModelYaml(ctx.semanticModelId);
    return { text: yaml, fileName: `${fileStem(name)}.semantic_model.yaml`, contentType: CONTENT_TYPE.yaml };
  }
  const model = await getSemanticModel(ctx.semanticModelId);
  return {
    text: `${JSON.stringify(model.model ?? {}, null, 2)}\n`,
    fileName: `${fileStem(model.name)}.semantic_model.json`,
    contentType: CONTENT_TYPE.json,
  };
}

/** A file made in the browser (a picture). */
export interface BlobFile {
  blob: Blob;
  fileName: string;
}

/** How long the object URL of a large file is kept: some browsers read it after the click. */
const BLOB_URL_MS = 60_000;

/** Save text or a blob as a file through a temporary object URL. */
export function saveFile(file: ExportedFile | BlobFile): void {
  const blob = 'blob' in file ? file.blob : new Blob([file.text], { type: file.contentType });
  const url = window.URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = file.fileName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  if ('blob' in file) setTimeout(() => window.URL.revokeObjectURL(url), BLOB_URL_MS);
  else window.URL.revokeObjectURL(url);
}

/** Fetch and save one choice. */
export async function download(choice: DownloadChoice, ctx: DownloadContext): Promise<ExportedFile> {
  const file = await fetchDownload(choice, ctx);
  saveFile(file);
  return file;
}
