/**
 * OD.16 (#584): what depends on a field of a semantic model, over the model
 * and every ontology built on it. Reads only. A plain function and not a
 * service, because `OntologiesModule` imports `SemanticModelsModule`, which
 * uses it.
 *
 * Verified-query SQL is read here and never returned.
 */
import type { PrismaService } from '../prisma/prisma.service';
import { sqlDialectOf } from '../data-agent/agent/sql/sql-analysis';
import type { OSISemanticModel } from '../semantic-models/agent/osi/types';
import { mentions } from '../semantic-models/elements/field-remap';
import { mappingFieldRefs } from './business/business-seed';
import type { ConceptMapping } from './business/business.types';
import { buildDependencyIndex } from './doctor/dependency-index';

export interface FieldDependents {
  /** Element keys, sorted. */
  relationships: string[];
  metrics: string[];
  /** Computed fields, by element key. */
  fields: string[];
  concepts: { id: string; ontologyId: string; name: string }[];
  /** `unread`: the SQL could not be read with certainty, and it holds the column's name. */
  verifiedQueries: { id: string; ontologyId: string; question: string; unread?: true }[];
}

export async function readFieldDependents(
  prisma: Pick<PrismaService, 'ontology'>,
  target: { semanticModelId: string; model: unknown; databaseType: string | null; dataset: string; field: string; column: string },
): Promise<FieldDependents> {
  const ontologies = await prisma.ontology.findMany({
    where: { semanticModelId: target.semanticModelId },
    select: {
      id: true,
      concepts: { select: { id: true, name: true, mapping: { select: { objectMappings: true, linkMappings: true } } }, orderBy: { name: 'asc' } },
      verifiedQueries: { select: { id: true, question: true, sql: true, status: true }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
    },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });

  const impactIn = (ontology: Pick<(typeof ontologies)[number], 'concepts' | 'verifiedQueries'>) => {
    const index = buildDependencyIndex({
      model: target.model as OSISemanticModel,
      dialect: sqlDialectOf(target.databaseType),
      conceptMappings: ontology.concepts.flatMap((c) => {
        if (!c.mapping) return [];
        const mapping = { concept: c.name, object_mappings: c.mapping.objectMappings, link_mappings: c.mapping.linkMappings };
        const fields = mappingFieldRefs(mapping as unknown as ConceptMapping);
        return [{ concept: c.name, domain: null, datasets: [...new Set(fields.map((f) => f.dataset))], fields }];
      }),
      verifiedQueries: ontology.verifiedQueries,
      valueIndexFields: [],
    });
    const unresolved = new Set(index.unresolved.filter((u) => u.kind === 'verified_query').map((u) => u.key));
    return { affects: index.impactOfField(target.dataset, target.field), unresolved };
  };

  // The model part is the same in every ontology, and is wanted without one too
  const { affects } = impactIn({ concepts: [], verifiedQueries: [] });
  const out: FieldDependents = {
    relationships: affects.relationships.map((r) => r.key),
    metrics: affects.metrics.map((r) => r.key),
    fields: affects.fields.map((r) => r.key),
    concepts: [],
    verifiedQueries: [],
  };
  for (const ontology of ontologies) {
    if (ontology.concepts.length === 0 && ontology.verifiedQueries.length === 0) continue;
    const { affects: here, unresolved } = impactIn(ontology);
    const concepts = new Set(here.concepts.map((c) => c.key));
    const queries = new Set(here.verifiedQueries.map((q) => q.key));
    for (const c of ontology.concepts) if (concepts.has(c.name)) out.concepts.push({ id: c.id, ontologyId: ontology.id, name: c.name });
    for (const q of ontology.verifiedQueries) {
      const { id, question } = q;
      if (queries.has(id)) out.verifiedQueries.push({ id, ontologyId: ontology.id, question });
      else if (unresolved.has(id) && mentions(q.sql, target.column)) out.verifiedQueries.push({ id, ontologyId: ontology.id, question, unread: true });
    }
  }
  return out;
}
