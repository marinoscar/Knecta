/**
 * The concept a table is added for (OSL.3). The address gives ids only; both
 * names are read from the API. Null until both are read, and for good when the
 * ontology or concept is unknown, out of reach or of another semantic model.
 */
import { useEffect, useState } from 'react';

import type { ConceptOrigin } from '../components/semantic-models/regeneration/regenerationLinks';
import { getOntology } from '../services/api';
import { getConcept } from '../services/businessOntology';

export interface NamedConceptOrigin {
  label: string;
  ontologyName: string;
  /** Back to the concept on "Connect concepts to data". */
  backTo: string;
}

export function useConceptOrigin(origin: ConceptOrigin | null, modelId: string): NamedConceptOrigin | null {
  const [named, setNamed] = useState<{ of: ConceptOrigin; value: NamedConceptOrigin } | null>(null);
  useEffect(() => {
    if (!origin) return undefined;
    let current = true;
    const { ontologyId, concept } = origin;
    Promise.all([getOntology(ontologyId), getConcept(ontologyId, concept)]).then(
      ([ontology, found]) => {
        if (!current || ontology.semanticModelId !== modelId) return;
        const backTo = `/ontologies/${encodeURIComponent(ontologyId)}/connect?${new URLSearchParams({ concept: found.name }).toString()}`;
        setNamed({ of: origin, value: { label: found.displayName || found.name, ontologyName: ontology.name, backTo } });
      },
      // Nothing is said about what cannot be read.
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [origin, modelId]);
  return origin && named?.of === origin ? named.value : null;
}
