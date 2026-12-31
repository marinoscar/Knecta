/**
 * The curated business layer of a suite pack (DA4.17, #350;
 * docs/specs/BENCHMARKS.md §4.1 and §4.2).
 *
 * A pack may carry an Ossie ontology document and a mapping document
 * (`business-ontology.yaml`, `business-mapping.yaml`). The suite install and
 * restore import them through the business import (`importSuiteBusinessLayer`
 * calls `BusinessOntologyController.importPackLayer`, the code of
 * `POST /api/ontologies/:id/business/import`, mode `replace`, with the pack's
 * data links replacing those stored (#1511), as the signed-in user who started
 * the operation, who holds `ontologies:write`). It is the
 * same validation, transaction, audit (`ontology.business_imported`, counts
 * only) and projection refresh as a person's import: no new writer of the
 * business tables (`test/architecture/business-ontology.spec.ts`).
 *
 * Without the files the suite keeps the deterministic seed that ontology
 * creation writes.
 */
import * as yaml from 'js-yaml';
import type { PersonActor } from '../../access/access-actor';
import type { MappingDocument, OntologyDocument } from '../../ontologies/business/business.types';

/** A pack's business layer, read and parsed (not yet validated against a stored model). */
export interface SuiteBusinessLayer {
  ontology: OntologyDocument;
  mapping: MappingDocument;
}

/** Parse the two YAML documents; throws with the file name when one is not an object with the expected list. */
export function parseBusinessLayer(ontologyText: string, mappingText: string, source = 'pack'): SuiteBusinessLayer {
  const ontology = yaml.load(ontologyText) as OntologyDocument | undefined;
  const mapping = yaml.load(mappingText) as MappingDocument | undefined;
  if (!ontology || typeof ontology !== 'object' || !Array.isArray(ontology.concepts)) {
    throw new Error(`${source}: business-ontology.yaml is not an Ossie ontology document (no concepts list)`);
  }
  if (!mapping || typeof mapping !== 'object' || !Array.isArray(mapping.concept_mappings)) {
    throw new Error(`${source}: business-mapping.yaml is not an Ossie mapping document (no concept_mappings list)`);
  }
  return { ontology, mapping };
}

/** Names of every concept the layer declares (entity and value types). */
export function businessConceptNames(layer: SuiteBusinessLayer): string[] {
  return layer.ontology.concepts.map((c) => c.name);
}

/** Entity concepts the layer declares with no concept mapping ("No data yet"). */
export function unmappedEntityConcepts(layer: SuiteBusinessLayer): string[] {
  const mapped = new Set(layer.mapping.concept_mappings.map((m) => m.concept));
  return layer.ontology.concepts.filter((c) => c.type === 'EntityType' && !mapped.has(c.name)).map((c) => c.name);
}

/**
 * The part of `BusinessOntologyController` the install calls. The install
 * assigns the controller to this type without a cast, so that a changed
 * parameter of the handler fails the type check.
 */
export interface BusinessLayerImporter {
  importPackLayer(
    ontologyId: string,
    layer: { ontology: unknown; mapping: unknown },
    person: PersonActor,
  ): Promise<{ problems?: unknown[]; valid?: boolean; layerVersion?: number; added?: unknown[]; changed?: unknown[]; removed?: unknown[] }>;
}

/**
 * Make the pack's curated layer the ontology's business layer (mode
 * `replace`: concepts the document does not declare, such as the seed's, are
 * removed). Idempotent: importing the same documents again changes no
 * concept. A validation error is the import's 422, which fails the operation.
 */
export async function importSuiteBusinessLayer(
  importer: BusinessLayerImporter,
  ontologyId: string,
  person: PersonActor,
  layer: SuiteBusinessLayer,
  log?: (message: string) => void,
): Promise<{ added: number; changed: number; removed: number }> {
  const result = await importer.importPackLayer(ontologyId, { ontology: layer.ontology, mapping: layer.mapping }, person);
  const counts = {
    added: result.added?.length ?? 0,
    changed: result.changed?.length ?? 0,
    removed: result.removed?.length ?? 0,
  };
  log?.(`business layer imported (${counts.added} added, ${counts.changed} changed, ${counts.removed} removed)`);
  return counts;
}
