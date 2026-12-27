// API functions of the data gaps of an ontology (#1235; `ontologies:read`).
import type { DataGapsExportFormat, DataGapsFilters, DataGapsPage, DataGapsQuery } from '../types/dataGaps';
import { api } from './api';
import { errorFromResponse, fetchWithSession, readBody } from './http';

const path = (ontologyId: string, rest: string, params: object): string => {
  const search = new URLSearchParams();
  for (const [name, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') search.set(name, String(value));
  }
  const text = search.toString();
  return `/ontologies/${encodeURIComponent(ontologyId)}/data-gaps${rest}${text ? `?${text}` : ''}`;
};

export function getDataGaps(ontologyId: string, query: DataGapsQuery = {}): Promise<DataGapsPage> {
  return api.get<DataGapsPage>(path(ontologyId, '', query));
}

/** The whole filtered list as a file. */
export async function downloadDataGaps(ontologyId: string, filters: DataGapsFilters, format: DataGapsExportFormat): Promise<{ blob: Blob; filename: string }> {
  const response = await fetchWithSession(api, path(ontologyId, '/export', { ...filters, format }), { method: 'GET' });
  if (!response.ok) throw await errorFromResponse(response, 'Download failed');
  const named = response.headers.get('Content-Disposition')?.match(/filename="?([^";]+)"?/i)?.[1];
  return { blob: await readBody(() => response.blob()), filename: named ?? `knecta-data-gaps.${format}` };
}
