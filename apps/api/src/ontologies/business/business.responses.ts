import { z } from 'zod';
import { NOT_SHOWN_CODES, VALUE_KINDS } from './business-compose';
import { component, dateTime, pageOf } from '../../openapi/response-schema';
import { OSIAIContextSchema } from '../../semantic-models/semantic-models.responses';
import { ATTRIBUTE_REASONS, DATASET_REASONS, RELATIONSHIP_REASONS } from './mapping-suggestions/mapping-matcher';

export const RoleDocumentSchema = component(
  'RoleDocument',
  z.object({
    concept: z.string(),
    name: z.string().optional(),
    annotations: z.record(z.unknown()).optional(),
  }).describe('An additional role of a relationship (the first role is the owning concept).'),
);

export const RelationshipDocumentSchema = component(
  'RelationshipDocument',
  z.object({
    name: z.string(),
    description: z.string().optional(),
    roles: z.array(RoleDocumentSchema).optional(),
    multiplicity: z.enum(['ManyToOne', 'OneToOne']).optional(),
    derived_by: z.array(z.string()).optional(),
    requires: z.array(z.string()).optional(),
    verbalizes: z.array(z.string()).describe('Required: one or more sentence patterns with {Concept} or {Concept:role} placeholders.'),
    annotations: z.record(z.unknown()).optional(),
    iri: z.string().optional(),
  }).describe('A relationship, grouped under the concept that plays its first role.'),
);

export const ConceptDocumentSchema = component(
  'ConceptDocument',
  z.object({
    name: z.string(),
    type: z.enum(['EntityType', 'ValueType']),
    description: z.string().optional(),
    extends: z.array(z.string()).optional(),
    derived_by: z.array(z.string()).optional(),
    identify_by: z.array(z.string()).optional(),
    requires: z.array(z.string()).optional(),
    relationships: z.array(RelationshipDocumentSchema).optional(),
    annotations: z.record(z.unknown()).optional(),
    iri: z.string().optional(),
  }).describe('Ossie `OntologyComponent`: one concept and the relationships it owns.'),
);

export const ConceptRelationshipSchema = component(
  'ConceptRelationship',
  z.object({
    key: z.string().describe('`Concept.relationship`'),
    name: z.string(),
    kind: z.enum(['link', 'attribute', 'flag']),
    concepts: z.array(z.string()).describe('Concepts of the additional roles, in order.'),
    verbalizes: z.array(z.string()),
    multiplicity: z.enum(['ManyToOne', 'OneToOne']).nullable().optional(),
    calculated: z.boolean(),
    status: z.enum(['partial', 'none', 'conflicting', 'mapped']).nullable().describe('Derived mapping status; null for calculated relationships and those of value types.'),
    statusReason: z.enum(['no_object_mapping', 'no_link_mapping', 'unmapped_members', 'unknown_dataset', 'unknown_field', 'several_sources']).nullable(),
  }),
);

export const MappedSourceSchema = component(
  'MappedSource',
  z.object({
    dataset: z.string().describe('The dataset name as the semantic model spells it (as written when unknown to the model).'),
    via: z.array(z.string()),
    known: z.boolean().describe('False when the semantic model has no such dataset (no MAPS_TO edge is drawn).'),
  }).describe('A dataset the mapping reads, with what reads it (`object` or relationship names).'),
);

export const ConceptDetailSchema = component(
  'ConceptDetail',
  z.object({
    name: z.string(),
    type: z.enum(['EntityType', 'ValueType']),
    version: z.number().describe('Concept version; send it as If-Match on PUT.'),
    origin: z.enum(['user', 'import', 'seeded']),
    reviewStatus: z.enum(['draft', 'reviewed']),
    displayName: z.string().nullable(),
    domain: z.string().nullable(),
    synonyms: z.array(z.string()),
    calculated: z.boolean(),
    document: ConceptDocumentSchema.describe('The concept in the Ossie shape.'),
    attributes: z.array(ConceptRelationshipSchema),
    links: z.array(ConceptRelationshipSchema),
    flags: z.array(ConceptRelationshipSchema),
    rules: z.array(z.string()).describe('`requires` of the concept.'),
    kindOf: z.array(z.string()).describe('Supertypes, nearest first (transitive).'),
    subtypes: z.array(z.string()).describe('Concepts that extend this one directly.'),
    inherited: z.array(z.object({
      key: z.string().describe('`Concept.relationship`'),
      name: z.string(),
      kind: z.enum(['link', 'attribute', 'flag']),
      concepts: z.array(z.string()).describe('Concepts of the additional roles, in order.'),
      verbalizes: z.array(z.string()),
      multiplicity: z.enum(['ManyToOne', 'OneToOne']).nullable().optional(),
      calculated: z.boolean(),
      status: z.enum(['partial', 'none', 'conflicting', 'mapped']).nullable().describe('Derived mapping status; null for calculated relationships and those of value types.'),
      statusReason: z.enum(['no_object_mapping', 'no_link_mapping', 'unmapped_members', 'unknown_dataset', 'unknown_field', 'several_sources']).nullable(),
      owner: z.string(),
    })).describe('Relationships owned by a supertype, with the owner.'),
    referencedBy: z.array(z.string()).describe('Other concepts whose document or mapping names this one.'),
    hasMapping: z.boolean(),
    status: z.enum(['partial', 'none', 'conflicting', 'mapped']).nullable().describe('Derived mapping status; null for value types and calculated concepts.'),
    statusReason: z.enum(['no_object_mapping', 'no_link_mapping', 'unmapped_members', 'unknown_dataset', 'unknown_field', 'several_sources']).nullable().describe('The first of `statusReasons`; null when mapped or without status.'),
    statusReasons: z.array(z.enum(['no_object_mapping', 'no_link_mapping', 'unmapped_members', 'unknown_dataset', 'unknown_field', 'several_sources'])),
    sources: z.array(MappedSourceSchema).describe('Datasets the mapping reads (`known: false` when the semantic model lacks one).'),
    updatedAt: dateTime(),
  }),
);

export const BusinessProblemSchema = component(
  'BusinessProblem',
  z.object({
    concept: z.string().optional().describe('The concept whose document (or concept mapping) the path points into.'),
    conceptPath: z.string().optional().describe("JSON pointer relative to that concept's document (or its concept mapping)."),
    severity: z.enum(['error', 'warning']),
    code: z.enum(['shape', 'duplicate_name', 'unknown_reference', 'bad_extends', 'bad_verbalization', 'ambiguous_role', 'bad_multiplicity', 'bad_iri', 'bad_identifier', 'unknown_mapping_target', 'already_connected']),
    message: z.string(),
    path: z.string().describe('JSON pointer (RFC 6901) into `document`, so an editor can find the line.'),
    document: z.enum(['ontology', 'mapping']).describe('Which document the path points into.'),
    suggestion: z.string().optional().describe('Closest declared name, when a reference is unknown.'),
  }).describe('A validation problem with the concept it concerns, for editors of one concept.'),
);

export const ConceptReplaceResultSchema = component(
  'ConceptReplaceResult',
  z.object({
    concept: ConceptDetailSchema,
    warnings: z.array(BusinessProblemSchema),
    layerVersion: z.number(),
    renamedFrom: z.string().optional(),
    rewritten: z.array(z.string()),
  }),
);

export const ComposedConceptSchema = component(
  'ComposedConcept',
  z.object({
    name: z.string().describe('The technical name. An edit that changes the display name can change it.'),
    displayName: z.string(),
    domain: z.string().nullable(),
    description: z.string().nullable(),
    synonyms: z.array(z.string()),
    attributes: z.array(
      z.object({
        name: z.string().describe('The technical name; send it back to keep the attribute.'),
        displayName: z.string(),
        valueKind: z.enum(VALUE_KINDS),
        description: z.string().nullable(),
        identifier: z.boolean().describe('The concept is identified by it.'),
        mapped: z.boolean().describe('The data mapping of the concept gives it a value.'),
      }),
    ),
    relationships: z.array(
      z.object({
        name: z.string().describe('The technical name; send it back to keep the relationship.'),
        verb: z.string(),
        concept: z.string().describe('The technical name of the other concept.'),
        conceptDisplayName: z.string(),
        description: z.string().nullable(),
      }),
    ),
    notShown: z.array(z.enum(NOT_SHOWN_CODES)).describe('What the concept has that is not in this answer. An edit keeps it.'),
    layerVersion: z.number().describe('Send it as If-Match on the next edit.'),
  }).describe('An entity concept as a person writes it.'),
);

export const ComposeResultSchema = component(
  'ComposeResult',
  ComposedConceptSchema.extend({ createdConcepts: z.array(z.string()).describe('Concepts created by name only, to relate this one to.') }),
);

export const ReferentMappingSchema: z.ZodTypeAny = component(
  'ReferentMapping',
  z.object({
    relationship: z.string(),
    expression: z.string().optional(),
    referent_mappings: z.array(z.lazy(() => ReferentMappingSchema)).optional(),
  }).describe('Maps to a relationship used to reference an entity type.'),
);

export const ObjectMappingSchema = component(
  'ObjectMapping',
  z.object({
    concept: z.string().optional(),
    referent_mappings: z.array(ReferentMappingSchema).optional(),
    expression: z.string().optional(),
  }).describe('Finds objects of a concept: an expression, or referent mappings over identifying relationships.'),
);

export const LinkMappingSchema: z.ZodTypeAny = component(
  'LinkMapping',
  z.object({
    relationship: z.string().optional(),
    object_mapping: ObjectMappingSchema,
    children: z.array(z.lazy(() => LinkMappingSchema)).optional(),
  }).describe('Populates relationships of the mapped concept; a tree whose level is the arity.'),
);

export const ConceptMappingSchema = component(
  'ConceptMapping',
  z.object({
    concept: z.string(),
    object_mappings: z.array(ObjectMappingSchema).optional(),
    link_mappings: z.array(LinkMappingSchema).optional(),
  }).describe('How one concept and the relationships grouped under it are populated.'),
);

export const ConceptMappingDetailSchema = component(
  'ConceptMappingDetail',
  z.object({
    concept: z.string(),
    version: z.number(),
    mapping: ConceptMappingSchema.nullable(),
  }),
);

export const ConceptMappingWriteResultSchema = component(
  'ConceptMappingWriteResult',
  z.object({
    concept: z.string(),
    version: z.number(),
    mapping: ConceptMappingSchema.nullable(),
    warnings: z.array(BusinessProblemSchema),
    layerVersion: z.number(),
  }),
);

export const BusinessValidationSchema = component(
  'BusinessValidation',
  z.object({
    valid: z.boolean(),
    problems: z.array(BusinessProblemSchema),
  }),
);

export const DomainFillOutcomeSchema = component(
  'DomainFillOutcome',
  z.object({
    mode: z.literal('fill_domains'),
    dryRun: z.boolean(),
    filled: z.number().describe('Entity concepts given the domain of their one mapped dataset (in a dry run: that would be).'),
    alreadyAssigned: z.number().describe('Entity concepts that already had a domain: never changed.'),
    noDatasetDomain: z.number().describe('Entity concepts without a domain whose mapping gives none.'),
    notSeededDraft: z.number().optional().describe('Only with `onlySeededDrafts`: concepts left alone because they are no longer seeded drafts.'),
    layerVersion: z.number(),
  }).describe('`mode: "fill_domains"` of `POST /business/seed`.'),
);

export const MapUnmappedOutcomeSchema = component(
  'MapUnmappedOutcome',
  z.object({
    mode: z.literal('map_unmapped'),
    mapped: z.array(z.object({
      concept: z.string(),
      dataset: z.string(),
      keySource: z.enum(['relationship', 'none', 'primary_key', 'unique_key', 'row']),
    })).describe('Entity concepts that had no mapping and were given the one the seed produces (in a dry run: that would be).'),
    skipped: z.array(z.object({
      concept: z.string(),
      reason: z.enum(['no_matching_dataset', 'relationships_changed']),
    })).describe('Entity concepts without a mapping that were left as they are.'),
    layerVersion: z.number(),
  }).describe('`mode: "map_unmapped"` of `POST /business/seed`.'),
);

export const DescriptionRefreshOutcomeSchema = component(
  'DescriptionRefreshOutcome',
  z.object({
    mode: z.literal('refresh_descriptions'),
    dryRun: z.boolean(),
    refreshed: z.number().describe('Seeded draft concepts given the current description of their dataset or field (in a dry run: that would be).'),
    skipped: z.object({
      not_seeded: z.number().describe('Not made by the seed.'),
      reviewed: z.number().describe('No longer a draft.'),
      edited: z.number().describe('The description is not the one the seed wrote.'),
      no_seed_record: z.number().describe('Seeded before the seed recorded its text; with `includeUnrecorded`, those changed in any way since they were seeded.'),
      unchanged: z.number().describe('Has the description of its dataset or field already.'),
    }).describe('Concepts of datasets and fields of the semantic model that were left as they are, counted per reason. A concept whose dataset or field is gone is in no count.'),
    layerVersion: z.number(),
  }).describe('`mode: "refresh_descriptions"` of `POST /business/seed`. Counts only.'),
);

export const SeedDatasetOutcomeSchema = component(
  'SeedDatasetOutcome',
  z.object({
    dataset: z.string(),
    concept: z.string().optional().describe('The concept seeded for the dataset, or with `unmapped_concept` the stored concept that has no mapping; absent when `already_mapped`.'),
    mapped: z.boolean().describe('True when the concept is mapped to the dataset: every key source but `none`.'),
    keySource: z.enum(['relationship', 'none', 'primary_key', 'unique_key', 'row']).optional().describe("How the concept's key was chosen; absent when the dataset was skipped."),
    skipped: z.enum(['already_mapped', 'unmapped_concept']).optional().describe('Why the dataset was not seeded (add_missing). `already_mapped`: a stored mapping references it. `unmapped_concept`: its concept exists but has no concept mapping; `map_unmapped` gives it one.'),
  }),
);

export const SeedOutcomeSchema = component(
  'SeedOutcome',
  z.object({
    mode: z.enum(['initial', 'add_missing']),
    added: z.array(z.string()).describe('Concepts added (entity and value types).'),
    datasets: z.array(SeedDatasetOutcomeSchema).describe('Per dataset of the semantic model: the seeded concept, or why it was skipped (`already_mapped`, `unmapped_concept`).'),
    warnings: z.array(BusinessProblemSchema).describe('Warnings of the validator on the stored result.'),
    layerVersion: z.number(),
  }),
);

export const BusinessSeedResultSchema = component(
  'BusinessSeedResult',
  z.union([DomainFillOutcomeSchema, MapUnmappedOutcomeSchema, DescriptionRefreshOutcomeSchema, SeedOutcomeSchema]),
);

export const DomainCountSchema = component(
  'DomainCount',
  z.object({
    name: z.string(),
    concepts: z.number().describe('Entity concepts of the domain.'),
    description: z.string().nullable().describe('What a person wrote about the domain.'),
  }),
);

export const BusinessDomainsSchema = component(
  'BusinessDomains',
  z.object({
    layerVersion: z.number(),
    domains: z.array(DomainCountSchema).describe('Every listed domain and every domain a concept names, in name order.'),
    unassigned: z.number().describe('Entity concepts without a domain.'),
  }),
);

export const ConceptAttributeSchema = component(
  'ConceptAttribute',
  z.object({
    name: z.string(),
    valueType: z.string().nullable().describe('The concept of the one additional role (a value type or built-in).'),
    identifier: z.boolean().describe("The concept's `identify_by` names this attribute."),
  }).describe('One attribute of a concept as a card of the "every concept" view shows it.'),
);

export const ConceptAttributesSchema = component(
  'ConceptAttributes',
  z.object({
    concept: z.string(),
    total: z.number().describe("Attributes the concept owns (the list slice's `attributeCount`)."),
    attributes: z.array(ConceptAttributeSchema).describe('At most 8: identifiers first, then the rest, each by name.'),
  }),
);

export const LayerTotalsSchema = component(
  'LayerTotals',
  z.object({
    concepts: z.number().describe('Entity concepts and value types.'),
    entityConcepts: z.number(),
    relationships: z.number(),
  }).describe('True size of a layer above the safety limit of the slices.'),
);

export const ConceptAttributesListSchema = component(
  'ConceptAttributesList',
  z.object({
    items: z.array(ConceptAttributesSchema),
    layerVersion: z.number(),
    layerTruncated: z.literal(true).optional(),
    layerTotals: LayerTotalsSchema.optional(),
  }),
);

export const BusinessModelSummarySchema = component(
  'BusinessModelSummary',
  z.object({
    ontologyId: z.string(),
    exists: z.boolean().describe('False until the first write (or seed) creates the record.'),
    name: z.string(),
    description: z.string().nullable(),
    aiContext: z.union([z.string(), OSIAIContextSchema]).nullable(),
    prefixes: z.record(z.string()).nullable(),
    requires: z.array(z.string()),
    annotations: z.record(z.unknown()).nullable(),
    specVersion: z.string(),
    version: z.number().describe('Layer version, incremented on every write; 0 before the first.'),
    counts: z.object({
      concepts: z.number(),
      entityTypes: z.number(),
      valueTypes: z.number(),
      relationships: z.number(),
      mappings: z.number(),
      domains: z.number().describe('Listed domains and those a concept names.'),
    }),
    projectionStale: z.boolean().describe('True while the Neo4j projection is behind Postgres (a refresh failed; reads retry it).'),
    updatedAt: dateTime().nullable(),
  }),
);

export const ConceptWriteResultSchema = component(
  'ConceptWriteResult',
  z.object({
    concept: ConceptDetailSchema,
    warnings: z.array(BusinessProblemSchema),
    layerVersion: z.number(),
  }),
);

export const DataLinkReportSchema = component(
  'DataLinkReport',
  z.object({
    state: z.enum(['none_in_file', 'no_model', 'same', 'other', 'unknown']).describe('The file\'s semantic model against the ontology\'s.'),
    file: z.object({ name: z.string(), version: z.number().int().nullable() }).nullable().describe('What the file says.'),
    here: z
      .union([z.object({ name: z.string(), version: z.number().int() }), z.object({ hidden: z.literal(true) })])
      .nullable()
      .describe('The semantic model of the ontology; hidden for a person who may not use it.'),
    concepts: z.number().int().describe('Concepts of the file whose links are at stake (new, or without data here).'),
    links: z.number().int().describe('Table, field and relationship links of those.'),
    fit: z.number().int().describe('Of these, those the semantic model has.'),
    notFitting: z
      .array(
        z.object({
          concept: z.string(),
          column: z.string(),
          value: z.string(),
          reason: z.enum(['no_model', 'unknown_table', 'unknown_field', 'several_tables', 'unknown_relationship']),
        }),
      )
      .describe('At most 500.'),
  }),
);

export const BusinessImportResultSchema = component(
  'BusinessImportResult',
  z.object({
    valid: z.boolean(),
    dryRun: z.boolean(),
    problems: z.array(BusinessProblemSchema).describe('Warnings (and, in a dry run, errors).'),
    layerVersion: z.number().describe('Layer version after the write (unchanged in a dry run).'),
    added: z.array(z.string()),
    changed: z.array(z.string()),
    removed: z.array(z.string()),
    domains: z.object({
      added: z.array(z.string()),
      changed: z.array(z.string()).describe('Domains whose description or spelling changes.'),
      removed: z.array(z.string()),
    }).describe('What the import changes of the domains, by name.'),
    dataLinks: DataLinkReportSchema,
    outdated: z
      .object({ exportedVersion: z.number().int(), currentVersion: z.number().int() })
      .nullable()
      .describe('The file was exported before the layer\'s last changes.'),
    losingData: z.array(z.string()).describe('Removed concepts that had data.'),
  }).describe('`POST /import`: the diff by concept name, the domains, the problems and the layer version.'),
);

export const DomainWriteResultSchema = component(
  'DomainWriteResult',
  z.object({
    layerVersion: z.number(),
    changed: z.number().describe('Concepts whose domain changed.'),
    domains: z.array(DomainCountSchema),
  }).describe('`POST /domains` and `/domains/assign|describe|rename|remove`: the layer version after the write and the domains as they now are.'),
);

export const StatusCountsSchema = component(
  'StatusCounts',
  z.object({
    mapped: z.number(),
    partial: z.number(),
    conflicting: z.number(),
    none: z.number(),
  }),
);

export const BusinessSummarySchema = component(
  'BusinessSummary',
  z.object({
    concepts: z.number().describe('Entity concepts.'),
    valueTypes: z.number(),
    attributes: z.number(),
    links: z.number(),
    domains: z.array(z.object({
      name: z.string(),
      concepts: z.number(),
      attention: z.object({
        none: z.number(),
        partial: z.number(),
        conflicting: z.number(),
      }),
    })).describe('Entity concepts per domain, largest first; concepts with no domain are in "Unassigned"; listed domains without an entity concept follow, with 0.'),
    domainLinks: z.array(z.object({
      from: z.string(),
      to: z.string(),
      count: z.number(),
    })).describe('Link relationships between concepts of two different domains (from < to), most first.'),
    status: StatusCountsSchema.describe('Mapping status of entity concepts (calculated ones have none).'),
    notConnected: z.number().describe('Entity concepts with no link to another concept.'),
    calculated: z.number().describe('Calculated concepts (entity and value types).'),
    layerTruncated: z.literal(true).optional(),
    layerTotals: LayerTotalsSchema.optional(),
  }).describe('`GET /business/summary`'),
);

export const BusinessOverviewSchema = component(
  'BusinessOverview',
  z.object({
    names: z.array(z.string()),
    domain: z.array(z.number()).describe('Index into `domains`.'),
    degree: z.array(z.number()),
    status: z.array(z.number()).describe('OVERVIEW_STATUS_CODES; -1 without status.'),
    domains: z.array(z.string()).describe('Domain names, in summary order.'),
    links: z.array(z.number()).describe('Flat pairs of indices into `names`, one pair per linked pair of concepts.'),
    linksTruncated: z.literal(true).optional().describe('Set when pairs were left out to keep the response within its size; every linked concept keeps some.'),
    linkTotal: z.number().optional().describe('Linked pairs before the cut (with `linksTruncated`).'),
    layerTruncated: z.literal(true).optional(),
    layerTotals: LayerTotalsSchema.optional(),
  }).describe('`GET /business/overview`: entity concepts only, in name order; parallel arrays.'),
);

export const ConceptListRowSchema = component(
  'ConceptListRow',
  z.object({
    name: z.string(),
    type: z.enum(['value', 'entity']),
    displayName: z.string().nullable(),
    domain: z.string().nullable(),
    kindOf: z.array(z.string()).describe('Supertypes, nearest first (transitive).'),
    summary: z.string().nullable(),
    linkCount: z.number(),
    attributeCount: z.number(),
    degree: z.number(),
    status: z.enum(['partial', 'none', 'conflicting', 'mapped']).nullable(),
    statusReason: z.enum(['no_object_mapping', 'no_link_mapping', 'unmapped_members', 'unknown_dataset', 'unknown_field', 'several_sources']).nullable(),
    calculated: z.boolean(),
  }).describe('One row of `GET /business/concepts`.'),
);

export const ConceptListPageSchema = component(
  'ConceptListPage',
  z.object({
    ...pageOf(ConceptListRowSchema),
    layerTruncated: z.literal(true).optional(),
    layerTotals: LayerTotalsSchema.optional(),
  }),
);

export const NeighbourhoodAttributeSchema = component(
  'NeighbourhoodAttribute',
  z.object({
    key: z.string(),
    name: z.string(),
    valueType: z.string().nullable().describe('The concept of the one additional role (a value type or built-in).'),
    verbalizes: z.array(z.string()),
    multiplicity: z.enum(['ManyToOne', 'OneToOne']).nullable(),
    calculated: z.boolean(),
    status: z.enum(['partial', 'none', 'conflicting', 'mapped']).nullable(),
    statusReason: z.enum(['no_object_mapping', 'no_link_mapping', 'unmapped_members', 'unknown_dataset', 'unknown_field', 'several_sources']).nullable(),
  }),
);

export const NeighbourhoodFlagSchema = component(
  'NeighbourhoodFlag',
  z.object({
    key: z.string(),
    name: z.string(),
    verbalizes: z.array(z.string()),
    calculated: z.boolean(),
    status: z.enum(['partial', 'none', 'conflicting', 'mapped']).nullable(),
    statusReason: z.enum(['no_object_mapping', 'no_link_mapping', 'unmapped_members', 'unknown_dataset', 'unknown_field', 'several_sources']).nullable(),
  }),
);

export const NeighbourhoodConceptSchema = component(
  'NeighbourhoodConcept',
  z.object({
    name: z.string(),
    type: z.enum(['value', 'entity']),
    displayName: z.string().nullable(),
    domain: z.string().nullable(),
    summary: z.string().nullable(),
    kindOf: z.array(z.string()),
    status: z.enum(['partial', 'none', 'conflicting', 'mapped']).nullable(),
    statusReason: z.enum(['no_object_mapping', 'no_link_mapping', 'unmapped_members', 'unknown_dataset', 'unknown_field', 'several_sources']).nullable(),
    sources: z.array(z.string()).describe("Datasets the concept's mapping reads (MAPS_TO)."),
    calculated: z.boolean(),
    linkCount: z.number(),
    attributeCount: z.number(),
    degree: z.number(),
    depth: z.number().describe('Hops from the centre (0 for the centre).'),
    attributes: z.array(NeighbourhoodAttributeSchema).describe('Owned attributes and flags (never returned as relationships).'),
    flags: z.array(NeighbourhoodFlagSchema),
  }),
);

export const SliceRoleSchema = component(
  'SliceRole',
  z.object({
    valueType: z.boolean(),
    concept: z.string(),
    roleName: z.string().nullable(),
    position: z.number().describe('0 is the owning concept.'),
  }).describe('A role as returned: `valueType` is true when a value type or a built-in value type plays it.'),
);

export const NeighbourhoodRelationshipSchema = component(
  'NeighbourhoodRelationship',
  z.object({
    key: z.string(),
    owner: z.string(),
    name: z.string(),
    kind: z.enum(['link', 'attribute', 'flag']),
    verbalizes: z.array(z.string()),
    multiplicity: z.enum(['ManyToOne', 'OneToOne']).nullable(),
    roles: z.array(SliceRoleSchema),
    calculated: z.boolean(),
    status: z.enum(['partial', 'none', 'conflicting', 'mapped']).nullable(),
    statusReason: z.enum(['no_object_mapping', 'no_link_mapping', 'unmapped_members', 'unknown_dataset', 'unknown_field', 'several_sources']).nullable(),
    inheritedFrom: z.string().optional().describe('Set when the centre inherits this link: the supertype that plays the role the centre plays.'),
  }),
);

export const NeighbourhoodGroupSchema = component(
  'NeighbourhoodGroup',
  z.object({
    id: z.string().describe('Pass as `?expand=` to get the members.'),
    around: z.string().describe('The concept the relationship fans out from.'),
    relationshipKey: z.string().describe('The relationship key, or `*.<name>` when several relationships of that name are pooled.'),
    label: z.string(),
    count: z.number().describe('Distinct member concepts.'),
  }),
);

export const BusinessNeighbourhoodSchema = component(
  'BusinessNeighbourhood',
  z.object({
    center: z.string(),
    concepts: z.array(NeighbourhoodConceptSchema),
    relationships: z.array(NeighbourhoodRelationshipSchema),
    groups: z.array(NeighbourhoodGroupSchema),
    truncated: z.boolean().describe('True when concepts were left out to stay within `limit`.'),
    total: z.number().describe('Distinct concepts within `depth` of the centre, groups expanded and nothing cut (centre included).'),
    attributesTruncated: z.literal(true).optional().describe('Set when attributes were left out to keep the response within its size: each concept has its first ones by name, `attributeCount` is the full count.'),
    relationshipsTruncated: z.literal(true).optional().describe('Set when links were left out as well, once no attribute was left to drop; every concept keeps some.'),
    relationshipTotal: z.number().optional().describe('Links among the concepts of the slice before the cut (with `relationshipsTruncated`).'),
    layerTruncated: z.literal(true).optional(),
    layerTotals: LayerTotalsSchema.optional(),
  }).describe('`GET /business/concepts/:name/neighbourhood`'),
);

export const HierarchyRowSchema = component(
  'HierarchyRow',
  z.object({
    name: z.string(),
    displayName: z.string().nullable(),
    children: z.number().describe('Direct subtypes.'),
    descendants: z.number().describe('Distinct transitive subtypes.'),
    parents: z.array(z.string()).describe('Declared supertypes (a concept with several appears under each).'),
  }).describe('One row of `GET /business/hierarchy`.'),
);

export const DomainSuggestionSchema = component(
  'DomainSuggestion',
  z.object({
    concept: z.string(),
    displayName: z.string().nullable(),
    currentDomain: z.string().nullable(),
    domain: z.string(),
    reason: z.string().nullable().describe('One short sentence from the model; null for a domain taken from the semantic model.'),
    source: z.enum(['ai', 'semantic_model']),
    newDomain: z.boolean().describe('True when no concept of the ontology is in this domain yet.'),
  }),
);

export const DomainSuggestionResultSchema = component(
  'DomainSuggestionResult',
  z.object({
    layerVersion: z.number(),
    suggestions: z.array(DomainSuggestionSchema),
    unassigned: z.array(z.string()).describe('Entity concepts in scope that have no domain and got no suggestion.'),
    domains: z.array(z.object({
      name: z.string(),
      existing: z.boolean(),
      concepts: z.number(),
    })).describe('The suggested domains with the number of concepts suggested for each.'),
    report: z.object({
      fromModel: z.number(),
      fromAi: z.number(),
      dropped: z.number().describe("Placements of the model's answer that were not kept (unknown names, repeats, domains over the limit)."),
      fallback: z.enum(['llm_error', 'invalid_response']).optional().describe("The model call failed twice: only the semantic model's domains are suggested."),
      skippedAi: z.literal('disabled').optional().describe('Why no model call was made although concepts were left.'),
      truncated: z.boolean().optional().describe('More concepts than one call places: the first 400 by name were sent.'),
      remaining: z.number().optional(),
    }),
    usage: z.object({
      promptTokens: z.number(),
      completionTokens: z.number(),
    }),
  }),
);

const matchStrength = z.enum(['strong', 'check', 'none']).describe('`strong`: every rule says so. `check`: some evidence, or a tie. `none`: no evidence.');

export const DatasetAlternativeSchema = component(
  'DatasetAlternative',
  z.object({
    dataset: z.string(),
    strength: matchStrength,
    reasons: z.array(z.enum(DATASET_REASONS)).describe('What speaks for the dataset, then what speaks against it.'),
  }),
);

export const MappingSuggestionSchema = component(
  'MappingSuggestion',
  z.object({
    concept: z.string(),
    displayName: z.string(),
    status: z.enum(['none', 'partial', 'conflicting', 'mapped']).nullable().describe('The mapping status now: `none`, as only concepts without a mapping are listed.'),
    suggestion: z
      .object({
        dataset: z.string(),
        strength: matchStrength,
        reasons: z.array(z.enum(DATASET_REASONS)),
        attributes: z.array(
          z.object({
            attribute: z.string(),
            displayName: z.string(),
            field: z.string().nullable(),
            strength: matchStrength,
            reasons: z.array(z.enum(ATTRIBUTE_REASONS)),
          }),
        ),
        relationships: z.array(
          z.object({
            name: z.string(),
            verb: z.string(),
            concept: z.string().describe('The concept the relationship leads to.'),
            semanticRelationship: z.string().nullable().describe('The declared relationship of the semantic model between the two datasets.'),
            strength: matchStrength,
            reasons: z.array(z.enum(RELATIONSHIP_REASONS)),
          }),
        ),
      })
      .nullable()
      .describe('Null when no dataset fits. A dataset named in `choices` is always here, with strength `none` when nothing speaks for it.'),
    alternatives: z.array(DatasetAlternativeSchema).describe('At most 3 other datasets, best first.'),
  }),
);

export const MappingSuggestionPageSchema = component('MappingSuggestionPage', z.object(pageOf(MappingSuggestionSchema)));

export const ApplyMappingsResultSchema = component(
  'ApplyMappingsResult',
  z.object({
    layerVersion: z.number(),
    connected: z.number().describe('Concepts that got a mapping.'),
    concepts: z.array(z.object({ name: z.string(), status: z.enum(['none', 'partial', 'conflicting', 'mapped']).nullable() })).describe('The connected concepts, in the order of the request, with their mapping status now.'),
  }),
);

export const BusinessSearchResultSchema = component(
  'BusinessSearchResult',
  z.object({
    type: z.enum(['relationship', 'concept', 'kpi', 'rule']),
    key: z.string(),
    title: z.string(),
    subtitle: z.string().nullable(),
    snippet: z.string().nullable(),
    score: z.number().describe('Fused score normalised to (0, 1]: 1 is rank 1 in both rankings.'),
    matchedBy: z.enum(['name', 'synonym', 'meaning', 'sentence']),
    concept: z.string().nullable(),
    conceptKind: z.enum(['entity', 'value']).optional().describe('Set on a result of type `concept`.'),
    ownerConcept: z.string().nullable().optional().describe('Set on a value type: the entity concept whose attribute it is, or null.'),
  }),
);

export const BusinessSearchPageSchema = component(
  'BusinessSearchPage',
  z.object({
    results: z.array(BusinessSearchResultSchema),
    tookMs: z.number(),
    mode: z.enum(['hybrid', 'lexical']),
  }),
);
