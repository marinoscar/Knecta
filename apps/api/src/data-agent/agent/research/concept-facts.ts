// Read service only (types), and pure helpers of the read surface. Never the write service.
import type { BusinessOntologyReadService, ConceptStatusRead } from '../../../ontologies/business/business-ontology-read.service';
import type { SemanticModelIndex } from '../../../ontologies/business/business-expressions';
import { knectaAnnotations } from '../../../ontologies/business/business-validator';
import type { MappingStatus } from '../../../ontologies/business/mapping-status';
import { cut } from './tools/concept-tool-format';
import type { ConceptStatus } from './types';

/**
 * What the brief needs to know of a concept, read for the concepts the run
 * touches and never from the whole business layer (#732). Code only.
 */

/** Longest concept definition in the brief (characters). */
export const BRIEF_DEFINITION_MAX_CHARS = 1200;

/** One concept of the layer as the brief needs it, from the read service. */
export interface ConceptFacts {
  name: string;
  displayName: string;
  type: 'entity' | 'value';
  /** Value types: the entities whose attribute it is, best mapped first, then layer order. */
  owners: string[];
  domain: string | null;
  status: ConceptStatus;
  definition: string | null;
  source: 'business_model' | 'semantic_model';
}

const STATUS_RANK: Record<ConceptStatus, number> = { none: 0, partial: 1, full: 2 };

function toConceptStatus(status: MappingStatus | null): ConceptStatus | null {
  switch (status) {
    case 'mapped':
      return 'full';
    case 'partial':
    case 'conflicting':
      return 'partial';
    case 'none':
      return 'none';
    default:
      return null;
  }
}

/** The best status of an entity's relationships that use a value type. */
function bestStatus(statuses: ReadonlyArray<MappingStatus | null>): ConceptStatus {
  let best: ConceptStatus = 'none';
  for (const status of statuses) {
    const s = toConceptStatus(status);
    if (s && STATUS_RANK[s] > STATUS_RANK[best]) best = s;
  }
  return best;
}

/**
 * Status from `deriveStatus`. A value type has no status of its own: it takes
 * the best status of the attribute relationships that use it (none when no
 * mapped attribute uses it). A calculated concept counts as `partial`.
 */
function toFacts({ stored, status, users }: ConceptStatusRead): ConceptFacts {
  const { document } = stored;
  const isValue = document.type === 'ValueType';
  const annotations = knectaAnnotations(document);
  const owners = users
    .map((u) => ({ name: u.name, status: bestStatus(u.statuses) }))
    .sort((a, b) => STATUS_RANK[b.status] - STATUS_RANK[a.status]);
  return {
    name: document.name,
    displayName: annotations.displayName ?? document.name,
    type: isValue ? 'value' : 'entity',
    owners: owners.map((o) => o.name),
    domain: annotations.domain ?? null,
    status: toConceptStatus(status) ?? (isValue ? (owners[0]?.status ?? 'none') : 'partial'),
    definition: cut(document.description ?? null, BRIEF_DEFINITION_MAX_CHARS),
    source: stored.origin === 'seeded' ? 'semantic_model' : 'business_model',
  };
}

/** The facts of a concept could not be read from the business layer. */
export class ConceptFactsUnavailableError extends Error {
  constructor(readonly reason: unknown) {
    super('The business concepts could not be read');
  }
}

export interface ConceptFactsReader {
  /** Read the facts of these concepts, in one batch; each concept is read once per reader. */
  load(names: readonly string[]): Promise<void>;
  /** Facts of a loaded concept, null when the ontology has none of that name. Throws for a name nobody loaded. */
  get(name: string): ConceptFacts | null;
}

/** The facts of the concepts one run touches. */
export function createConceptFactsReader(
  readService: Pick<BusinessOntologyReadService, 'getSemanticModelIndex' | 'getConceptStatuses'>,
  ontologyId: string,
): ConceptFactsReader {
  const facts = new Map<string, ConceptFacts | null>();
  // Names only, but of the whole semantic model: read once
  let semanticModel: Promise<SemanticModelIndex | null> | null = null;
  return {
    async load(names) {
      const wanted = [...new Set(names)].filter((n) => !facts.has(n));
      if (wanted.length === 0) return;
      try {
        semanticModel ??= readService.getSemanticModelIndex(ontologyId);
        const read = await readService.getConceptStatuses(ontologyId, wanted, await semanticModel);
        for (const name of wanted) {
          const concept = read.get(name);
          facts.set(name, concept ? toFacts(concept) : null);
        }
      } catch (error) {
        throw new ConceptFactsUnavailableError(error);
      }
    },
    get(name) {
      const found = facts.get(name);
      if (found === undefined) throw new Error('Concept facts were asked for before they were loaded');
      return found;
    },
  };
}
