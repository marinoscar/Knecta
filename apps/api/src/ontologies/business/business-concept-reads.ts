/**
 * Reads of single concepts and of small sets of concepts (#713): flat
 * queries that find a concept and what refers to it without loading the
 * layer. Used by BusinessOntologyReadService only. Nothing here writes.
 *
 * The SQL narrows down which rows can matter; the rules themselves (what
 * counts as a reference, how a name compares) stay in the pure functions the
 * whole-layer path uses, so both give the same answer.
 */
import type { Prisma } from '@prisma/client';
import { conceptReferences } from './business-edit';
import { indexSemanticModel, type SemanticModelIndex } from './business-expressions';
import type { BusinessDbClient, StoredConcept } from './business-ontology-read.service';
import { rowToConcept, rowToConceptMapping } from './business-rows';
import type {
  Annotations,
  ConceptDocument,
  ConceptMappingRowData,
  ConceptType,
  RelationshipDocument,
  RelationshipRowData,
  SemanticModelLike,
} from './business.types';

/** Names or ids in one `IN` list (PostgreSQL takes at most 32,767 parameters). */
const IN_LIST_SIZE = 5000;

/** Layer order: as `loadLayer`. */
export const LAYER_ORDER: Prisma.OntologyConceptOrderByWithRelationInput[] = [{ position: 'asc' }, { name: 'asc' }];

const CONCEPT_ROW = { relationships: true, mapping: true } as const;
type ConceptRowWithParts = Prisma.OntologyConceptGetPayload<{ include: typeof CONCEPT_ROW }>;

function chunks<T>(list: readonly T[], size = IN_LIST_SIZE): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

/** A stored concept as `loadLayer` returns it. */
function toStoredConcept(row: ConceptRowWithParts): StoredConcept {
  const relationships = row.relationships.map((r) => ({
    ...(r as unknown as RelationshipRowData),
    roles: (r.roles ?? []) as unknown as RelationshipRowData['roles'],
    annotations: (r.annotations ?? null) as Annotations | null,
  }));
  const document = rowToConcept({ ...row, annotations: (row.annotations ?? null) as Annotations | null }, relationships);
  const mapping = row.mapping
    ? rowToConceptMapping(row.name, {
        objectMappings: (row.mapping.objectMappings ?? []) as unknown as ConceptMappingRowData['objectMappings'],
        linkMappings: (row.mapping.linkMappings ?? []) as unknown as ConceptMappingRowData['linkMappings'],
      })
    : null;
  return {
    id: row.id,
    name: row.name,
    version: row.version,
    origin: row.origin,
    reviewStatus: row.reviewStatus,
    position: row.position,
    updatedAt: row.updatedAt,
    document,
    mapping,
  };
}

/** The named concepts that exist, in layer order. For a few names: each row is read whole. */
export async function readConceptsByName(db: BusinessDbClient, ontologyId: string, names: readonly string[]): Promise<StoredConcept[]> {
  // PostgreSQL text holds no NUL character, so such a name is simply unknown.
  const usable = names.filter((n) => !n.includes('\0'));
  if (usable.length === 0) return [];
  const rows = await db.ontologyConcept.findMany({
    where: { ontologyId, name: { in: usable } },
    include: CONCEPT_ROW,
    orderBy: LAYER_ORDER,
  });
  return rows.map(toStoredConcept);
}

/** The concepts with these ids, in the order given. For one page of ids. */
export async function readConceptsById(db: BusinessDbClient, ontologyId: string, ids: readonly string[]): Promise<StoredConcept[]> {
  if (ids.length === 0) return [];
  const rows = await db.ontologyConcept.findMany({ where: { ontologyId, id: { in: [...ids] } }, include: CONCEPT_ROW });
  const byId = new Map(rows.map((r) => [r.id, toStoredConcept(r)]));
  return ids.map((id) => byId.get(id)).filter((c): c is StoredConcept => c !== undefined);
}

/** Every existing supertype of a concept (transitive, cycle-safe), one query per level. No order. */
export async function readSupertypes(db: BusinessDbClient, ontologyId: string, concept: StoredConcept): Promise<StoredConcept[]> {
  const out: StoredConcept[] = [];
  const asked = new Set([concept.name]);
  let level: StoredConcept[] = [concept];
  while (level.length > 0) {
    const names = [...new Set(level.flatMap((c) => c.document.extends ?? []))].filter((n) => !asked.has(n));
    names.forEach((n) => asked.add(n));
    level = await readConceptsByName(db, ontologyId, names);
    out.push(...level);
  }
  return out;
}

/** The type of every declared concept that plays a role in these documents. */
export async function readRoleTypes(
  db: BusinessDbClient,
  ontologyId: string,
  documents: readonly ConceptDocument[],
): Promise<Map<string, ConceptType>> {
  const names = new Set<string>();
  for (const d of documents) for (const r of d.relationships ?? []) for (const role of r.roles ?? []) if (role) names.add(role.concept);
  const types = new Map<string, ConceptType>();
  for (const part of chunks([...names])) {
    const rows = await db.ontologyConcept.findMany({ where: { ontologyId, name: { in: part } }, select: { name: true, type: true } });
    for (const r of rows) types.set(r.name, r.type === 'value' ? 'ValueType' : 'EntityType');
  }
  return types;
}

/** Concepts that extend this one directly, in layer order. */
export async function readSubtypes(db: BusinessDbClient, ontologyId: string, name: string): Promise<string[]> {
  const rows = await db.ontologyConcept.findMany({
    where: { ontologyId, extends: { has: name } },
    select: { name: true },
    orderBy: LAYER_ORDER,
  });
  return rows.map((r) => r.name);
}

/**
 * The entity concept whose attribute each value type is: the first in layer
 * order with a relationship in which the value type plays a role (#851). A
 * value type no entity uses is not in the map.
 */
export async function readValueTypeOwners(db: BusinessDbClient, ontologyId: string, names: readonly string[]): Promise<Map<string, string>> {
  const owners = new Map<string, string>();
  if (names.length === 0) return owners;
  const rows = await db.$queryRaw<Array<{ owner: string; valueType: string }>>`
    SELECT c.name AS owner, role.concept #>> '{}' AS "valueType"
    FROM ontology_concept_relationships r
    JOIN ontology_concepts c ON c.id = r.concept_id
    CROSS JOIN LATERAL jsonb_path_query(r.roles, '$[*].concept') AS role(concept)
    WHERE r.ontology_id = ${ontologyId}::uuid AND c.type = 'entity' AND role.concept #>> '{}' = ANY(${[...names]}::text[])
    ORDER BY c.position, c.name, r.position, r.name`;
  for (const r of rows) if (!owners.has(r.valueType)) owners.set(r.valueType, r.owner);
  return owners;
}

/**
 * Names of the other concepts whose document or mapping names this one,
 * sorted. The queries return the rows that may name it (the name as a role,
 * as a placeholder, or somewhere in an expression); `conceptReferences`
 * decides.
 */
export async function readReferrers(
  db: BusinessDbClient,
  ontologyId: string,
  name: string,
  subtypes: readonly string[],
): Promise<string[]> {
  const role = JSON.stringify([{ concept: name }]);
  const [rules, relationships, mappings] = await Promise.all([
    db.$queryRaw<Array<{ owner: string; derivedBy: string[]; requires: string[] }>>`
      SELECT c.name AS owner, c.derived_by AS "derivedBy", c.requires
      FROM ontology_concepts c
      WHERE c.ontology_id = ${ontologyId}::uuid AND c.name <> ${name}::text
        AND strpos(array_to_string(c.derived_by || c.requires, chr(10)), ${name}::text) > 0`,
    db.$queryRaw<
      Array<{ owner: string; name: string; roles: unknown; verbalizes: string[]; derivedBy: string[]; requires: string[] }>
    >`
      SELECT c.name AS owner, r.name, r.roles, r.verbalizes, r.derived_by AS "derivedBy", r.requires
      FROM ontology_concept_relationships r
      JOIN ontology_concepts c ON c.id = r.concept_id
      WHERE r.ontology_id = ${ontologyId}::uuid AND c.name <> ${name}::text
        AND (r.roles @> ${role}::jsonb
          OR strpos(array_to_string(r.verbalizes, chr(10)), '{' || ${name}::text) > 0
          OR strpos(array_to_string(r.derived_by || r.requires, chr(10)), ${name}::text) > 0)`,
    db.$queryRaw<Array<{ owner: string; objectMappings: unknown; linkMappings: unknown }>>`
      SELECT c.name AS owner, m.object_mappings AS "objectMappings", m.link_mappings AS "linkMappings"
      FROM ontology_concept_mappings m
      JOIN ontology_concepts c ON c.id = m.concept_id
      WHERE m.ontology_id = ${ontologyId}::uuid AND c.name <> ${name}::text
        AND jsonb_path_exists(
          jsonb_build_array(m.object_mappings, m.link_mappings),
          '$.** ? (@.concept == $name || @.relationship starts with $member)',
          jsonb_build_object('name', ${name}::text, 'member', ${name}::text || '.'))`,
  ]);
  const type = 'EntityType' as const;
  const fragments: ConceptDocument[] = [
    ...rules.map((r) => ({ name: r.owner, type, derived_by: r.derivedBy, requires: r.requires })),
    ...relationships.map((r) => ({
      name: r.owner,
      type,
      relationships: [
        {
          name: r.name,
          roles: Array.isArray(r.roles) ? (r.roles as RelationshipDocument['roles']) : [],
          verbalizes: r.verbalizes,
          derived_by: r.derivedBy,
          requires: r.requires,
        },
      ],
    })),
  ];
  const conceptMappings = mappings.map((m) =>
    rowToConceptMapping(m.owner, {
      objectMappings: m.objectMappings as ConceptMappingRowData['objectMappings'],
      linkMappings: m.linkMappings as ConceptMappingRowData['linkMappings'],
    }),
  );
  const refs = conceptReferences({ version: '', name: '', concepts: fragments } as unknown as Parameters<typeof conceptReferences>[0], conceptMappings, name);
  const owners = new Set(subtypes.filter((s) => s !== name));
  for (const r of refs) if (r.concept !== undefined) owners.add(r.concept);
  return [...owners].sort();
}

/**
 * The dataset and field names of the ontology's semantic model, indexed as
 * `indexSemanticModel` does (null when the model has no readable datasets).
 * Reads names only: the stored model of a large warehouse is tens of MB.
 */
export async function readSemanticModelIndex(db: BusinessDbClient, ontologyId: string): Promise<SemanticModelIndex | null> {
  const rows = await db.$queryRaw<Array<{ name: unknown; fields: unknown[] | null }>>`
    WITH model AS (
      SELECT s.model FROM ontologies o JOIN semantic_models s ON s.id = o.semantic_model_id WHERE o.id = ${ontologyId}::uuid
    ), lists AS (
      SELECT 0 AS part, d.n AS def, d.value -> 'datasets' AS datasets
      FROM model, jsonb_array_elements(CASE jsonb_typeof(model -> 'semantic_model') WHEN 'array' THEN model -> 'semantic_model' ELSE '[]' END)
        WITH ORDINALITY AS d(value, n)
      UNION ALL SELECT 1, 0, model -> 'datasets' FROM model
      UNION ALL SELECT 2, 0, '[null]'::jsonb FROM model
        WHERE jsonb_typeof(model -> 'semantic_model') = 'array' OR jsonb_typeof(model -> 'datasets') = 'array'
    )
    SELECT ds.value -> 'name' AS name,
      CASE jsonb_typeof(ds.value -> 'fields') WHEN 'array' THEN jsonb_path_query_array(ds.value -> 'fields', '$[*].name') END AS fields
    FROM lists, jsonb_array_elements(CASE jsonb_typeof(datasets) WHEN 'array' THEN datasets ELSE '[]' END) WITH ORDINALITY AS ds(value, n)
    ORDER BY part, def, ds.n`;
  // The query adds one empty row when the model has a dataset list, so no row means no readable model.
  if (rows.length === 0) return null;
  const datasets = rows.map((r) => ({ name: r.name, fields: (r.fields ?? []).map((name) => ({ name })) }));
  return indexSemanticModel({ datasets } as SemanticModelLike);
}
