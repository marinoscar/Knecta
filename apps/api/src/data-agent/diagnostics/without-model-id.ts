/**
 * The metadata of an answer without the id of the semantic model it was
 * grounded on (`diagnostics.context.versions`, DIAG2.1). The owner of a chat can
 * have an ontology and not its semantic model (ACC.7, #1381;
 * docs/specs/ACCESS-CONTROL.md, "Ontologies"), and no screen reads the id, so a
 * chat never carries it. The rest of the versions stays.
 */
export function withoutModelId<M>(metadata: M): M {
  const { diagnostics } = (metadata ?? {}) as { diagnostics?: { context?: unknown } | null };
  if (!diagnostics?.context) return metadata;
  return { ...metadata, diagnostics: { ...diagnostics, context: contextWithoutModelId(diagnostics.context) } };
}

/** The same for the context itself, as a diagnostics bundle holds it. */
export function contextWithoutModelId<C>(context: C): C {
  const { versions } = (context ?? {}) as { versions?: Record<string, unknown> | null };
  if (!versions || typeof versions !== 'object' || !('semanticModelId' in versions)) return context;
  const { semanticModelId: _id, ...rest } = versions;
  return { ...context, versions: rest };
}
