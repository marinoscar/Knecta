/** Response schemas of the change history routes (CH.5, #1166; pins CH.9, #1170), the same for a semantic model and a business layer. */
import { z } from 'zod';
import { HiddenSemanticModelSchema } from '../access/access.responses';
import { component, dateTime, openObject, pageOf } from '../openapi/response-schema';
import { REGENERATION_SCOPES } from '../semantic-models/regeneration/regeneration-types';
import { BUSINESS_ITEM_KINDS, CHANGE_ACTIONS, CHANGED_FIELDS, MODEL_ITEM_KINDS } from './change-types';
import { HISTORY_MARKS } from './history-view';

const kind = z.enum([...MODEL_ITEM_KINDS, ...BUSINESS_ITEM_KINDS]);
const fields = z.array(z.enum(CHANGED_FIELDS)).describe('Names of what differs. Empty when only the name of its dataset changed.');

const PersonSchema = component('HistoryPerson', z.object({ id: z.string(), displayName: z.string().nullable() }));

const CountsSchema = z
  .record(z.object({ added: z.number(), changed: z.number(), removed: z.number(), affected: z.number() }))
  .describe('Per kind of element. `affected`: only its check status changed; not in `changed`.');

const ContextChangeSchema = component(
  'HistoryContextChange',
  z.object({
    notesAdded: z.number(),
    notesChanged: z.number(),
    notesRemoved: z.number(),
    filesAdded: z.number(),
    filesReplaced: z.number().describe('Another content, or a new file with the name of a removed one, without case.'),
    filesRemoved: z.number(),
  }),
)
  .optional()
  .describe('Notes and files of the generation context that changed. Absent when none did, and in versions stored before this field: `counts.context` counts their parts.');

const PinSchema = z.object({ name: z.string(), by: PersonSchema.nullable().describe('Null when the person was deleted.'), at: dateTime() });

const version = {
  version: z.number(),
  action: z.enum(CHANGE_ACTIONS),
  createdAt: dateTime(),
  actor: PersonSchema.nullable().describe('Null when no person did it, or the person was deleted.'),
  counts: CountsSchema,
  labels: z.array(z.object({ kind, key: z.string(), fields })).describe('The first elements, at most 3.'),
  contextChange: ContextChangeSchema,
  regenerationScope: z
    .enum(REGENERATION_SCOPES)
    .optional()
    .describe('Of `regenerated`: what the run was asked for; `context_change` updated what a changed context is about. Absent for other versions, and for those stored before this field.'),
  elementCount: z.number().describe('Added, changed and removed elements, without the affected ones.'),
  reason: z.string().nullable(),
  fileName: z.string().nullable(),
  restoredFromVersion: z.number().nullable(),
  semanticModel: z
    .union([z.object({ id: z.string(), name: z.string() }), HiddenSemanticModelSchema])
    .nullable()
    .describe('Of `data_connected`: the semantic model that was connected, with the name it had then. Else null.'),
  renamedDomains: z
    .object({
      total: z.number().describe('All the domains it renamed.'),
      domains: z.array(z.object({ from: z.string(), to: z.string() })).describe('The first ones, at most 3.'),
    })
    .nullable()
    .describe('Of an `imported` version of a business layer: the domains that its Excel workbook renamed. Null when it renamed none, and for every other version.'),
  current: z.boolean(),
  pin: PinSchema.nullable(),
  marks: z.array(z.enum(HISTORY_MARKS)),
  untrackedBefore: z.boolean().describe('A change made before this version was not recorded, so its elements can include that change.'),
  detailOmitted: z.boolean().describe('It touched too many elements to record one by one: they are worked out from two full copies.'),
};

export const HistoryVersionSchema = component('HistoryVersion', z.object(version));

export const HistoryPinnedVersionSchema = component('HistoryPinnedVersion', z.object({ version: z.number(), pin: PinSchema }));

export const HistoryPageSchema = component(
  'HistoryPage',
  z.object({
    ...pageOf(HistoryVersionSchema),
    currentVersion: z.number().describe('0 for an ontology without a business layer.'),
    historyStartsAt: dateTime().nullable().describe('When the oldest version was recorded after which none is missing; null without one. Older single versions can be kept (a pinned one).'),
    retentionDays: z.number().describe('Days a version is kept; 0: versions are kept for good.'),
  }),
);

export const HistoryAuthorsSchema = component('HistoryAuthors', z.object({ items: z.array(PersonSchema) }));

/** An element as a version has it. */
export const ElementSideSchema = component(
  'HistoryElementState',
  z.object({
    fragment: openObject(
      'The element as Ossie writes it, without its own elements. A context part has `kind`, `title`, `blob`, for a file Knecta read `file` (its name, size, pages and how it was read), and its `text` cut at 20,000 characters (null when it is not stored), `textLength` and `textTruncated`. Null when the element is not in the document.',
    ).nullable(),
    row: openObject('Its review state: origin, reviewStatus, checkStatus, reasonCode, inModel, editedByUser, proposal, evidence, decidedByUserId, decidedAt. Null for an element without one.').nullable(),
  }),
);

const HistoryElementSchema = component(
  'HistoryElement',
  z.object({
    lineageId: z.string().describe('Follows the element through renames, and through removal and return.'),
    parentLineageId: z.string().nullable(),
    elementId: z.string().nullable(),
    kind,
    key: z.string(),
    previousKey: z.string().nullable(),
    change: z.enum(['added', 'removed', 'changed']),
    fields,
    affectedOnly: z.boolean(),
    before: ElementSideSchema.nullable().describe('Null for an added element.'),
    after: ElementSideSchema.nullable().describe('Null for a removed element.'),
    usedBy: z
      .object({ verifiedQueries: z.number().nullable(), concepts: z.number().nullable(), metrics: z.number().nullable() })
      .describe('How many use it today. Null when that is not known.'),
  }),
);

export const HistoryVersionDetailSchema = component(
  'HistoryVersionDetail',
  z.object({
    ...version,
    previousVersion: z.number().nullable().describe('The nearest older version that is kept; null for the oldest one.'),
    restorableWhole: z.boolean(),
    ...pageOf(HistoryElementSchema),
  }),
);

export const HistoryComparisonSchema = component(
  'HistoryComparison',
  z.object({ from: z.number(), to: z.number(), counts: CountsSchema, contextChange: ContextChangeSchema, ...pageOf(HistoryElementSchema) }),
);

export const HistoryTimelineSchema = component(
  'HistoryTimeline',
  z.object({
    lineageId: z.string(),
    kind,
    key: z.string().describe('Its name now, or its last one.'),
    currentVersion: z.number(),
    exists: z.boolean(),
    omittedVersions: z.array(z.number()).describe('Versions that do not list their elements, newest first, at most 100: this element can have changed in them.'),
    ...pageOf(
      z.object({
        version: z.number(),
        action: z.enum(CHANGE_ACTIONS),
        createdAt: dateTime(),
        actor: PersonSchema.nullable(),
        key: z.string(),
        previousKey: z.string().nullable(),
        change: z.enum(['added', 'removed', 'changed', 'unchanged']).describe('`unchanged`: how it was at that version, which did not change it: the one where the history starts (`historyStartsAt` of the list). Only entries of single versions kept from before it follow.'),
        fields,
        after: ElementSideSchema.nullable(),
      }),
    ),
  }),
);

export const HistoryStatsSchema = component(
  'HistoryStats',
  z.object({
    versions: z.number(),
    semanticModels: z.number().describe('Semantic models with a history.'),
    ontologies: z.number().describe('Ontologies whose business layer has a history.'),
    bytes: z.number().describe('Size of the four history tables with their indexes.'),
    pinnedVersions: z.number(),
  }),
);

// ---------------------------------------------------------------- restores: one shape for both layers (CH.6, #1167; CH.8, #1169)

/** Why an older state cannot come back. A layer that refuses for a new reason adds its code here: `tsc` asks for it. */
const REFUSAL_CODES = [
  'RESTORE_PARENT_MISSING',
  'RESTORE_REFERENCE_MISSING',
  'RESTORE_COLUMN_MISSING',
  'RESTORE_NAME_TAKEN',
  'RESTORE_SOURCE_MISSING',
  'RESTORE_INVALID',
  'RESTORE_ELEMENT_ABSENT',
  'RESTORE_NOTHING_TO_CHANGE',
  'HISTORY_UNREADABLE',
  'QUERY_DATASETS_DISABLED',
  'QUERY_NOT_READ_ONLY',
  'QUERY_TABLE_NOT_FOUND',
  'QUERY_TOO_LONG',
  'QUERY_FAILS',
  'PRIMARY_KEY_REQUIRED',
  'CONNECTION_ACCESS_REQUIRED',
  'RUN_IN_PROGRESS',
  'ONTOLOGY_BUILDING',
  'ONTOLOGY_DELETING',
] as const;

const RestoreRefusalSchema = component(
  'RestoreRefusal',
  z.object({
    code: z.enum(REFUSAL_CODES),
    message: z.string(),
    details: openObject(
      'Names only: `missing` (datasets, fields, columns or concepts), `kind` and `key`, or `name`, of what has the name now, or `problems` of the model or layer.',
    ).optional(),
  }),
);

const RestoreWarningSchema = component(
  'RestoreWarning',
  z.object({
    code: z
      .enum([
        'CHECK_FAILED',
        'CHECK_NOT_RUN',
        'DATASET_GONE',
        'plain_aggregate',
        'rows_without_match',
        'MAPPING_TARGET_MISSING',
        'RELATIONSHIP_NOT_RESTORED',
        'LINK_MAPPING_NOT_RESTORED',
        'VERSION_NOT_LISTED',
        'CONNECTION_NOT_CHANGED',
      ])
      .describe('The first five are of a semantic model (`plain_aggregate` and `rows_without_match` come from the check), the others of a business layer; `MAPPING_TARGET_MISSING` is also of a whole model. `RELATIONSHIP_NOT_RESTORED`: a relationship of another concept did not come back; `LINK_MAPPING_NOT_RESTORED`: it came back without its link in the mapping of its concept (`details.relationship`, as `Concept.relationship`, for both).'),
    message: z.string(),
    details: openObject('Names, codes and counts').optional(),
  }),
);

export const OutOfDateOntologySchema = component(
  'OutOfDateOntology',
  z.object({
    id: z.string(),
    name: z.string(),
    builtFromVersion: z.number().nullable().describe('The model version its graph was built from. Null for a graph built before it was recorded.'),
  }),
);

export const RestoreImpactSchema = component(
  'RestoreImpact',
  z.object({
    check: z
      .object({
        type: z.enum(['relationship_proof', 'metric_dry_run', 'dataset_query', 'catalog']),
        status: z.enum(['passed', 'failed', 'inconclusive', 'not_checked']),
        reasonCode: z.string().nullable(),
      })
      .nullable()
      .describe('The check that ran on the older version, read-only. Null when nothing is checked: a business layer, or the properties, domains, context or a rejected element of a model.'),
    dependents: z
      .array(z.object({ kind, key: z.string(), effect: z.enum(['rewritten', 'check_reset', 'needs_edit', 'reference_rewritten', 'restored']) }))
      .describe(
        'Other elements of the same subject that change with it. In a model: `rewritten`, `check_reset`, `needs_edit` (a person has to look at its formula). In a business layer: `reference_rewritten`, `restored` (a relationship of another concept that came back with the one it names).',
      ),
    verifiedQueries: z
      .array(z.object({ ontologyId: z.string(), id: z.string(), question: z.string() }))
      .describe('Active verified queries that use the element. A restore never changes them. Empty for a business layer.'),
    concepts: z
      .array(z.object({ ontologyId: z.string(), name: z.string(), effect: z.enum(['mapping_affected', 'not_connected']) }))
      .describe('`mapping_affected`: mapped to the restored element of a model, never changed. `not_connected`: its mapping names data that the semantic model does not have.'),
    ontologiesOutOfDate: z
      .array(OutOfDateOntologySchema)
      .describe('Ontologies on the model that need a rebuild after the restore. Empty for a business layer.'),
    hidden: z
      .object({ verifiedQueries: z.number(), concepts: z.number(), ontologiesOutOfDate: z.number() })
      .optional()
      .describe('How many of each belong to ontologies the caller has no access to: they are not in the lists. Absent for a business layer.'),
    warnings: z.array(RestoreWarningSchema),
  }),
);

const preview = {
  canRestore: z.boolean(),
  refusals: z.array(RestoreRefusalSchema).describe('Why it cannot be restored. The restore itself answers the first one as an error.'),
  fromVersion: z.number(),
  nextVersion: z.number().describe('The number the restore would get.'),
};

const RestoreCountsSchema = z.record(z.object({ removed: z.number(), changedBack: z.number(), addedBack: z.number() })).describe('Per kind of element.');

const RestoreChangeSchema = component(
  'RestoreChange',
  z.object({
    kind,
    lineageId: z.string(),
    parentLineageId: z.string().nullable(),
    key: z.string(),
    previousKey: z.string().nullable().describe('The name it has today, when the restore renames it.'),
    change: z.enum(['added', 'removed', 'changed']),
    fields: z.array(z.enum(CHANGED_FIELDS)).describe('Names of what differs, for a `changed` element.'),
    before: ElementSideSchema.nullable().describe('How it is now. Null for one that is added again.'),
    after: ElementSideSchema.nullable().describe('How it would be, with the check that ran now. Null for one that is removed.'),
  }),
);

/** The dry run of a restore of one element, the same for both layers. */
export const RestorePreviewSchema = component(
  'RestorePreview',
  z.object({
    ...preview,
    changes: z.array(RestoreChangeSchema).describe('The restored element first, then its own parts, at most 200. Other elements of a semantic model that change with it are in `impact.dependents` only.'),
    changesTotal: z.number().describe('All changes, also those over the 200 shown.'),
    impact: RestoreImpactSchema,
  }),
);

export const restoredVersion = z.number().describe('The new version.');

/** One element of a business layer: the first is a dry run. That of a model is in semantic-models/history/restore.responses.ts. */
export const ElementRestoreSchema = component(
  'ElementRestore',
  z.union([
    RestorePreviewSchema,
    z.object({ version: restoredVersion, element: z.object({ lineageId: z.string(), kind, key: z.string() }), impact: RestoreImpactSchema }),
  ]),
);

/** A whole model or business layer: the first is a dry run. */
export const WholeRestoreSchema = component(
  'WholeRestore',
  z.union([
    z.object({
      ...preview,
      undone: z.array(HistoryVersionSchema).describe('The versions after the chosen one, newest first, at most 50.'),
      undoneTotal: z.number(),
      counts: RestoreCountsSchema,
      impact: RestoreImpactSchema,
    }),
    z.object({ version: restoredVersion, counts: RestoreCountsSchema, impact: RestoreImpactSchema }),
  ]),
);
