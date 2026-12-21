/**
 * SMQ.13 relationship review API: "Run the proof again" for one relationship.
 * Sends `If-Match` with the model version the screen loaded, like every
 * element write (409 `MODEL_VERSION_STALE` when it is no longer current).
 */
import { api } from './api';
import type { ModelElement } from './semanticModelElements';

export interface RecheckResult {
  element: ModelElement;
  modelVersion: number;
}

export function recheckRelationship(modelId: string, elementId: string, modelVersion: number): Promise<RecheckResult> {
  return api.post<RecheckResult>(`/semantic-models/${modelId}/elements/${elementId}/recheck`, {}, { headers: { 'If-Match': `"${modelVersion}"` } });
}
