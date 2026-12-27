/**
 * Reads of single concepts and of small sets of concepts (#713): flat
 * queries that find a concept and what refers to it without loading the
 * layer. Used by BusinessOntologyReadService only. Nothing here writes.
 *
 * The SQL narrows down which rows can matter; the rules themselves (what
 * counts as a reference, how a name compares) stay in the pure functions the
 * whole-layer path uses, so both give the same answer.
 */
import { Prisma } from '@prisma/client';
import { sharedValueTypes } from './business-compose';
import { conceptReferences } from './business-edit';
import { expressionFieldRefs, indexSemanticModel, type SemanticModelIndex } from './business-expressions';
import type { BusinessDbClient, StoredConcept } from './business-ontology-read.service';
import { rowToConcept, rowToConceptMapping } from './business-rows';
import { deriveStatus, type MappingStatus } from './mapping-status';
import { yieldToEventLoop } from '../../common/utils/yield-to-event-loop';
import type {
  Annotations,
  ConceptDocument,
  ConceptMappingRowData,
  ConceptType,
  LinkMapping,
  RelationshipDocument,
  RelationshipRowData,
  SemanticModelLike,
} from './business.types';

/** Names or ids in one `IN` list (PostgreSQL takes at most 32,767 parameters). */
const IN_LIST_SIZE = 5000;

/** Concepts read whole at once when many use one value type. */
const USER_PAGE_SIZE = 200;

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

/** Which of these value types more than one relationship uses, or a concept extends (#1230). */
export async function readSharedValueTypes(
  db: BusinessDbClient,
  ontologyId: string,
  names: ReadonlySet<string>,
  { joined = false }: { joined?: boolean } = {},
): Promise<Set<string>> {
  if (names.size === 0) return new Set();
  const wanted = [...names];
  const [relationships, extending] = await Promise.all([
    joined
      ? db.$queryRaw<Array<Pick<RelationshipDocument, 'roles'>>>`
          SELECT r.roles
          FROM ontology_concept_relationships r
          WHERE r.id IN (
            SELECT role.id
            FROM (
              SELECT s.id, jsonb_path_query(s.roles, '$[*].concept') #>> '{}' AS concept
              FROM ontology_concept_relationships s
              WHERE s.ontology_id = ${ontologyId}::uuid
            ) role
            JOIN unnest(${wanted}::text[]) AS w(name) ON w.name = role.concept
          )`
      : db.$queryRaw<Array<Pick<RelationshipDocument, 'roles'>>>`
          SELECT r.roles
          FROM ontology_concept_relationships r
          WHERE r.ontology_id = ${ontologyId}::uuid
            AND EXISTS (SELECT 1 FROM jsonb_path_query(r.roles, '$[*].concept') AS role(concept) WHERE role.concept #>> '{}' = ANY(${wanted}::text[]))`,
    db.ontologyConcept.findMany({ where: { ontologyId, extends: { hasSome: wanted } }, select: { extends: true } }),
  ]);
  return sharedValueTypes([{ relationships: relationships as RelationshipDocument[] }, ...extending], names);
}

/** The concept of a `Concept.relationship` reference; the name of a concept is its own. */
export const conceptOfReference = (reference: string): string => reference.split('.')[0];

/** An entity concept that uses a value type. */
export interface ValueTypeUser {
  name: string;
  /** Status of each of its relationships in which the value type plays a role; null for a calculated one. */
  statuses: Array<MappingStatus | null>;
}

/**
 * Every entity concept with a relationship in which each value type plays a
 * role, in layer order (#732). A value type no entity uses is not in the map.
 * A shared type can have thousands of users: they are read in pages, and only
 * names and statuses are kept.
 */
export async function readValueTypeUsers(
  db: BusinessDbClient,
  ontologyId: string,
  names: readonly string[],
  semanticModel: SemanticModelIndex | null,
): Promise<Map<string, ValueTypeUser[]>> {
  const users = new Map<string, ValueTypeUser[]>();
  if (names.length === 0) return users;
  const roles = names.map((concept) => JSON.stringify([{ concept }]));
  const rows = await db.$queryRaw<Array<{ owner: string }>>`
    SELECT c.name AS owner
    FROM ontology_concept_relationships r
    JOIN ontology_concepts c ON c.id = r.concept_id
    WHERE r.ontology_id = ${ontologyId}::uuid AND c.type = 'entity' AND r.roles @> ANY(${roles}::text[]::jsonb[])
    ORDER BY c.position, c.name`;
  for (const [i, page] of chunks([...new Set(rows.map((r) => r.owner))], USER_PAGE_SIZE).entries()) {
    if (i > 0) await yieldToEventLoop();
    for (const user of await readConceptsByName(db, ontologyId, page)) {
      if (user.document.type === 'ValueType') continue;
      // The kind of a relationship (link or attribute) has no part in its status, so no role types are read
      const status = new Map(deriveStatus(user.document, user.mapping, semanticModel).relationships.map((r) => [r.name, r.status]));
      for (const name of names) {
        const uses = (user.document.relationships ?? []).filter((r) => (r.roles ?? []).some((role) => role?.concept === name));
        if (uses.length === 0) continue;
        const entry = { name: user.name, statuses: uses.map((r) => status.get(r.name) ?? null) };
        const list = users.get(name);
        if (list) list.push(entry);
        else users.set(name, [entry]);
      }
    }
  }
  return users;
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

/** Relationships a link mapping fills from one bare `dataset.field`, by the field. */
function singleFieldLinks(links: readonly LinkMapping[]): Array<{ dataset: string; field: string; relationship: string }> {
  return links.flatMap((link) => {
    const expression = link?.object_mapping?.expression ?? '';
    const [ref, ...more] = expressionFieldRefs(expression);
    // The whole expression is the reference: not a call or a computation over the field
    const bare = ref && more.length === 0 && expression.replace(/"/g, '').replace(/\s*\.\s*/, '.').trim() === `${ref.dataset}.${ref.field}`;
    return [
      ...(bare && link.relationship ? [{ ...ref, relationship: link.relationship.split('.').pop()! }] : []),
      ...singleFieldLinks(link?.children ?? []),
    ];
  });
}

/**
 * The display name of the attribute each field of these datasets is mapped to
 * (#856), by `dataset.field` in lower case: the relationship's own, else that
 * of its value type when no other relationship uses it (a shared type such as
 * "Amount" names no attribute). Reads the mappings that name one of the
 * datasets, never the layer; the first concept in layer order wins.
 */
export async function readAttributeDisplayNames(
  db: BusinessDbClient,
  ontologyId: string,
  datasets: readonly string[],
): Promise<Map<string, string>> {
  const wanted = [...new Set(datasets.map((d) => d.toLowerCase()))];
  const out = new Map<string, string>();
  if (wanted.length === 0) return out;
  const mappings = await db.$queryRaw<Array<{ conceptId: string; linkMappings: unknown }>>`
    SELECT m.concept_id AS "conceptId", m.link_mappings AS "linkMappings"
    FROM ontology_concept_mappings m
    JOIN ontology_concepts c ON c.id = m.concept_id
    WHERE m.ontology_id = ${ontologyId}::uuid
      AND EXISTS (SELECT 1 FROM unnest(${wanted}::text[]) AS d(name) WHERE strpos(lower(m.link_mappings::text), d.name) > 0)
    ORDER BY c.position, c.name`;
  const links = mappings.flatMap((m) =>
    singleFieldLinks(Array.isArray(m.linkMappings) ? (m.linkMappings as LinkMapping[]) : [])
      .filter((l) => wanted.includes(l.dataset.toLowerCase()))
      .map((l) => ({ ...l, conceptId: m.conceptId })),
  );
  if (links.length === 0) return out;
  const attributes = await db.$queryRaw<Array<{ conceptId: string; name: string; displayName: string | null }>>`
    SELECT r.concept_id AS "conceptId", r.name,
      COALESCE(NULLIF(trim(r.annotations ->> 'knecta:display_name'), ''), (
        SELECT NULLIF(trim(v.display_name), '') FROM ontology_concepts v
        WHERE v.ontology_id = r.ontology_id AND v.type = 'value' AND v.name = r.roles -> 0 ->> 'concept'
          AND NOT EXISTS (
            SELECT 1 FROM ontology_concept_relationships o
            WHERE o.ontology_id = r.ontology_id AND o.id <> r.id
              AND o.roles @> jsonb_build_array(jsonb_build_object('concept', v.name)))
      )) AS "displayName"
    FROM ontology_concept_relationships r
    WHERE r.ontology_id = ${ontologyId}::uuid
      AND r.concept_id = ANY(${[...new Set(links.map((l) => l.conceptId))]}::uuid[])
      AND r.name = ANY(${[...new Set(links.map((l) => l.relationship))]}::text[])
      AND jsonb_array_length(r.roles) = 1`;
  const nameOf = new Map(attributes.map((a) => [`${a.conceptId}|${a.name}`, a.displayName]));
  for (const l of links) {
    const key = `${l.dataset}.${l.field}`.toLowerCase();
    const name = nameOf.get(`${l.conceptId}|${l.relationship}`);
    if (name && !out.has(key)) out.set(key, name);
  }
  return out;
}

/** Entity concepts read for one phrase, at most (#1233). */
const NAMED_OWNERS = 20;

/**
 * The entity concepts with an attribute or link whose names hold words of a
 * phrase (#1233), at most 20 for each phrase: those with the most of its words
 * first, then those whose own name is in the question, then layer order.
 * `phrases` (the words of each) and `question` are lower case; a word also
 * finds longer forms of itself.
 *
 * One statement for all phrases. Value types are joined once, as a set; the
 * caller keeps the planner off nested loops, because
 * without statistics it takes the set for one row.
 */
export async function readAttributeOwners(
  db: BusinessDbClient,
  ontologyId: string,
  phrases: ReadonlyArray<readonly string[]>,
  question: readonly string[],
): Promise<string[]> {
  const looked = phrases.map((words) => [...new Set(words)]).filter((words) => words.length > 0);
  if (looked.length === 0) return [];
  /** Words of one phrase that the names of an attribute hold. */
  const heldOf = (words: string[]) => Prisma.join(words.map((word) => Prisma.sql`(strpos(names, ${word}::text) > 0)::int`), ' + ');
  const rows = await db.$queryRaw<Array<{ name: string }>>`
    WITH played AS (
      SELECT role.id, string_agg(concat_ws(' ', t.name, t.display_name, array_to_string(t.synonyms, ' ')), ' ') AS names
      FROM (
        SELECT r.id, jsonb_path_query(r.roles, '$[*].concept') #>> '{}' AS concept
        FROM ontology_concept_relationships r
        WHERE r.ontology_id = ${ontologyId}::uuid
      ) role
      JOIN ontology_concepts t ON t.name = role.concept
      WHERE t.ontology_id = ${ontologyId}::uuid AND t.type = 'value'
      GROUP BY role.id
    ), named AS MATERIALIZED (
      SELECT r.concept_id,
        lower(concat_ws(' ', r.name, r.annotations ->> 'knecta:display_name', r.annotations ->> 'knecta:synonyms', p.names)) AS names
      FROM ontology_concept_relationships r
      LEFT JOIN played p ON p.id = r.id
      WHERE r.ontology_id = ${ontologyId}::uuid
    ), held AS (
      -- Many attributes of a concept hold the same words: each case once
      SELECT DISTINCT concept_id, ARRAY[${Prisma.join(looked.map(heldOf))}] AS counts FROM named
    ), found AS (
      SELECT h.concept_id, f.phrase, max(f.found) AS found
      FROM held h CROSS JOIN LATERAL unnest(h.counts) WITH ORDINALITY AS f(found, phrase)
      WHERE f.found > 0
      GROUP BY h.concept_id, f.phrase
    ), owners AS MATERIALIZED (
      SELECT c.id, c.name, c.position,
        (SELECT count(*) FROM unnest(${[...question]}::text[]) AS q(word)
         WHERE strpos(lower(concat_ws(' ', c.name, c.display_name, array_to_string(c.synonyms, ' '))), q.word) > 0) AS asked
      FROM ontology_concepts c
      WHERE c.ontology_id = ${ontologyId}::uuid AND c.type = 'entity' AND c.id IN (SELECT concept_id FROM found)
    ), ranked AS (
      SELECT o.name, o.position, row_number() OVER (PARTITION BY f.phrase ORDER BY f.found DESC, o.asked DESC, o.position, o.name) AS place
      FROM found f JOIN owners o ON o.id = f.concept_id
    )
    SELECT name FROM ranked WHERE place <= ${NAMED_OWNERS} GROUP BY name, position ORDER BY position, name`;
  return rows.map((r) => r.name);
}

/**
 * Names and other names of the fields of these datasets of the ontology's
 * semantic model (#1233), by dataset in lower case. The context pack may hold
 * only some fields of a dataset; this reads all of them.
 */
export async function readFieldTerms(db: BusinessDbClient, ontologyId: string, datasets: ReadonlySet<string>): Promise<Map<string, string[]>> {
  if (datasets.size === 0) return new Map();
  const rows = await db.$queryRaw<Array<{ dataset: string; terms: string[] }>>`
    SELECT lower(ds.value ->> 'name') AS dataset,
      ARRAY(
        SELECT term #>> '{}'
        FROM jsonb_path_query(ds.value, '$.fields[*].name') AS term
        UNION ALL SELECT term #>> '{}' FROM jsonb_path_query(ds.value, '$.fields[*].label') AS term
        UNION ALL SELECT term #>> '{}' FROM jsonb_path_query(ds.value, '$.fields[*].ai_context.synonyms[*]') AS term
      ) AS terms
    FROM ontologies o
    JOIN semantic_models s ON s.id = o.semantic_model_id
    CROSS JOIN LATERAL (
      SELECT jsonb_path_query(s.model, '$.semantic_model[*].datasets[*]') UNION ALL SELECT jsonb_path_query(s.model, '$.datasets[*]')
    ) AS ds(value)
    WHERE o.id = ${ontologyId}::uuid AND lower(ds.value ->> 'name') = ANY(${[...datasets]}::text[])`;
  const fields = new Map<string, string[]>();
  for (const row of rows) fields.set(row.dataset, [...(fields.get(row.dataset) ?? []), ...row.terms]);
  return fields;
}
