/**
 * The export of a check-up (OD.12, #580): `GET /api/ontologies/:id/doctor/runs/:runId/export`
 * (`ontologies:read`; docs/API.md). The API sends an attachment, not the
 * `{ data }` envelope: the `knecta.doctor.report/v1` document or its Markdown.
 */
import { api, ApiError } from './api';
import { accessSentence } from './errorCodes';
import { readBody } from './http';

export type DoctorExportFormat = 'json' | 'md';

export interface DoctorExportFile {
  blob: Blob;
  filename: string;
}

export async function exportDoctorRun(ontologyId: string, runId: string, format: DoctorExportFormat): Promise<DoctorExportFile> {
  const response = await api.getRaw(`/ontologies/${ontologyId}/doctor/runs/${runId}/export?format=${format}`);
  const name = response.headers.get('Content-Disposition')?.match(/filename="?([^";]+)"?/i)?.[1];
  return { blob: await readBody(() => response.blob()), filename: name ?? `ontology-doctor-${runId}.${format}` };
}

/** Words for an export that failed, by the API's code. */
export function doctorExportErrorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.code === 'DOCTOR_NOT_COMPLETED') return 'This check-up has no result to export. Only a completed check-up can be exported.';
    if (err.status === 429) return 'Too many exports. Try again in a minute.';
    if (err.status === 403) return accessSentence(err.code) ?? 'You do not have permission to export this check-up.';
    if (err.status === 404) return 'This check-up no longer exists. Reload the page to see the latest one.';
  }
  return 'The report could not be exported. Try again.';
}
