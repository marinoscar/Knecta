import { Injectable, Logger, Optional } from '@nestjs/common';
import neo4j from 'neo4j-driver';
import { NeoGraphService } from '../../neo-graph/neo-graph.service';
import { PrismaService } from '../../prisma/prisma.service';
import { BusinessProjectionService } from '../business/business-projection.service';
import type { BusinessTermsCatalog, CatalogConcept, CatalogRelationship } from './business-terms';
import type { ContextPackConceptStatus } from './grounding.types';

/** A scored vector hit over the business projection. */
export interface BusinessVectorHit {
  key: string;
  score: number;
}

/**
 * Read-only access to the business layer for grounding (BO.13, #215).
 *
 * Reads the Neo4j projection of BO.6 (`Concept`, `ConceptRelationship`,
 * `MAPS_TO`) with read transactions, always filtered by `ontologyId`, and the
 * concepts' rules (`requires`) from PostgreSQL. It never writes: the write
 * surface (`BusinessOntologyService`) is not imported here
 * (`test/architecture/business-ontology.spec.ts`). Only called while
 * `dataAgent.businessOntology.enabled` is on.
 */
@Injectable()
export class BusinessTermsReader {
  private readonly logger = new Logger(BusinessTermsReader.name);

  constructor(
    private readonly neoGraph: NeoGraphService,
    @Optional() private readonly prisma?: PrismaService,
    @Optional() private readonly projection?: BusinessProjectionService,
  ) {}

  /** Every concept and relationship of the ontology's projection (names and texts, no embeddings). */
  async loadCatalog(ontologyId: string): Promise<BusinessTermsCatalog> {
    // A failed earlier refresh left the projection stale: retry it first (never throws)
    if (this.projection) await this.projection.retryIfStale(ontologyId);

    return this.neoGraph.readTransaction(async (tx) => {
      const concepts = await tx.run(
        `MATCH (c:Concept {ontologyId: $ontologyId})
         OPTIONAL MATCH (c)-[:MAPS_TO]->(d:Dataset {ontologyId: $ontologyId})
         WITH c, collect(DISTINCT d.name) AS mapsTo
         RETURN c.name AS name, c.type AS type, c.displayName AS displayName, c.description AS description,
                c.synonyms AS synonyms, c.status AS status, mapsTo
         ORDER BY name`,
        { ontologyId },
      );
      const relationships = await tx.run(
        `MATCH (r:ConceptRelationship {ontologyId: $ontologyId})
         RETURN r.key AS key, r.owner AS owner, r.name AS name, r.kind AS kind, r.description AS description,
                r.verbalizes AS verbalizes, r.roleConcepts AS roleConcepts
         ORDER BY key`,
        { ontologyId },
      );
      return {
        concepts: concepts.records.map<CatalogConcept>((r) => ({
          name: String(r.get('name')),
          type: r.get('type') === 'value' ? 'value' : 'entity',
          displayName: strOrNull(r.get('displayName')),
          description: strOrNull(r.get('description')),
          synonyms: strings(r.get('synonyms')),
          status: statusOf(r.get('status')),
          mapsTo: strings(r.get('mapsTo')).sort(),
        })),
        relationships: relationships.records.map<CatalogRelationship>((r) => ({
          key: String(r.get('key')),
          owner: String(r.get('owner')),
          name: String(r.get('name')),
          kind: String(r.get('kind') ?? 'link'),
          description: strOrNull(r.get('description')),
          verbalizes: strings(r.get('verbalizes')),
          roleConcepts: strings(r.get('roleConcepts')),
        })),
      };
    });
  }

  /**
   * Exact, ontology-scoped cosine similarity over Concept and
   * ConceptRelationship embeddings (same method as `searchScoped`).
   */
  async searchVector(
    ontologyId: string,
    embedding: number[],
    topK: { concepts: number; relationships: number },
  ): Promise<{ concepts: BusinessVectorHit[]; relationships: BusinessVectorHit[] }> {
    if (!Array.isArray(embedding) || embedding.length === 0) return { concepts: [], relationships: [] };
    const query = (label: 'Concept' | 'ConceptRelationship', keyProp: 'name' | 'key') => `
      MATCH (n:${label} {ontologyId: $ontologyId})
      WHERE n.embedding IS NOT NULL AND size(n.embedding) = size($embedding)
      WITH n, vector.similarity.cosine(n.embedding, $embedding) AS score
      RETURN n.${keyProp} AS key, score
      ORDER BY score DESC, key ASC
      LIMIT $topK`;
    return this.neoGraph.readTransaction(async (tx) => {
      const concepts = await tx.run(query('Concept', 'name'), { ontologyId, embedding, topK: neo4j.int(topK.concepts) });
      const relationships = await tx.run(query('ConceptRelationship', 'key'), {
        ontologyId,
        embedding,
        topK: neo4j.int(topK.relationships),
      });
      const hits = (records: typeof concepts.records) =>
        records.map((r) => ({ key: String(r.get('key')), score: Number(r.get('score')) }));
      return { concepts: hits(concepts.records), relationships: hits(relationships.records) };
    });
  }

  /** Rules (`requires`) of the named concepts, from PostgreSQL. Empty without Prisma or names. */
  async loadRules(ontologyId: string, names: string[]): Promise<Map<string, string[]>> {
    const out = new Map<string, string[]>();
    if (!this.prisma || names.length === 0) return out;
    const rows = await this.prisma.ontologyConcept.findMany({
      where: { ontologyId, name: { in: names } },
      select: { name: true, requires: true },
    });
    for (const row of rows) {
      const rules = (row.requires ?? []).filter((r) => typeof r === 'string' && r.trim().length > 0);
      if (rules.length > 0) out.set(row.name, rules);
    }
    this.logger.debug(`Loaded rules of ${out.size} concepts for ontology ${ontologyId}`);
    return out;
  }
}

function strOrNull(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v : null;
}

function strings(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim().length > 0) : [];
}

function statusOf(v: unknown): ContextPackConceptStatus {
  return v === 'none' || v === 'partial' || v === 'conflicting' || v === 'mapped' ? v : null;
}
