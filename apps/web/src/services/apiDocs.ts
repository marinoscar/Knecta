// The API reference (#808): its addresses, and whether it is switched on.
import { api } from './api';

/** The API reference page, served by the API itself (not a route of this app). */
export const API_REFERENCE_PATH = '/api/docs';
/** The OpenAPI document behind it. */
export const OPENAPI_DOCUMENT_PATH = '/api/openapi.json';

/** Whether the API reference is switched on; any signed-in user may ask. */
export function getApiDocsStatus(): Promise<{ enabled: boolean }> {
  return api.get<{ enabled: boolean }>('/api-docs/status');
}
