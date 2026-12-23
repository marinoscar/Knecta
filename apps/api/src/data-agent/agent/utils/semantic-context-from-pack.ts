import type { ContextPack } from '../../../ontologies/grounding/grounding.types';
import type { SemanticContext } from '../prompts/metrics.prompt';

/**
 * The metrics and model context the prompts receive, read from the context
 * pack. Only a version 2 graph has them; null otherwise (unless the value
 * index has values for the pack), so the prompts stay as they were for older
 * ontologies. Shared by the Standard run (`DataAgentAgentService`) and the
 * research sub-runs (DA4.11), so both build the same state from a pack.
 */
export function semanticContextFromPack(pack: ContextPack): SemanticContext | null {
  // Stored column values (value index, DA2.14) apply to any graph version
  const values =
    pack.valueMatches.length > 0 || (pack.fieldValues?.length ?? 0) > 0
      ? { matches: pack.valueMatches, fieldValues: pack.fieldValues ?? [] }
      : undefined;
  // Business terms (BO.13): in the pack whenever the ontology has concepts that match the question
  const businessTerms =
    (pack.concepts?.length ?? 0) > 0 || (pack.conceptRelationships?.length ?? 0) > 0
      ? { concepts: pack.concepts ?? [], relationships: pack.conceptRelationships ?? [] }
      : undefined;
  const extra = { ...(values ? { values } : {}), ...(businessTerms ? { businessTerms } : {}) };
  if (!pack.model) return values || businessTerms ? { metrics: [], modelContext: null, ...extra } : null;
  return { metrics: pack.metrics, modelContext: pack.model, ...extra };
}
