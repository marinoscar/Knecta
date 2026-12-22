/**
 * What the model page knows about its generation context (SMS.3), for the
 * screens deep inside it (field panel, dataset dialog, regenerate dialog):
 * the model's id, name and version, whether a context is saved, and a
 * callback after a context write. A write raises the model version only; the
 * page updates that number without reloading the document, so unsaved form
 * edits are kept. Outside the page (a test of one component) it is null.
 */
import { createContext, useContext } from 'react';
import type { GenerationContext } from '../../../services/semanticModelSuggestions';

export interface ModelContextInfo {
  modelId: string;
  modelName: string;
  modelVersion: number;
  hasContext: boolean;
  /** `semantic_models:write`: the context can be edited and saved. */
  canWrite: boolean;
  /** After a `PUT .../context`: the new version and whether a context is saved. */
  onContextSaved: (ctx: GenerationContext) => void;
}

const Ctx = createContext<ModelContextInfo | null>(null);

export const ModelContextInfoProvider = Ctx.Provider;

export function useModelContextInfo(): ModelContextInfo | null {
  return useContext(Ctx);
}
