/** Response schemas of the change history routes (CH.5, #1166; pins CH.9, #1170), the same for a semantic model and a business layer. */
import { z } from 'zod';
import { component, dateTime, openObject, pageOf } from '../openapi/response-schema';
import { BUSINESS_ITEM_KINDS, CHANGE_ACTIONS, CHANGED_FIELDS, MODEL_ITEM_KINDS } from './change-types';
import { HISTORY_MARKS } from './history-view';

const kind = z.enum([...MODEL_ITEM_KINDS, ...BUSINESS_ITEM_KINDS]);
const fields = z.array(z.enum(CHANGED_FIELDS)).describe('Names of what differs. Empty when only the name of its dataset changed.');

const PersonSchema = component('HistoryPerson', z.object({ id: z.string(), displayName: z.string().nullable() }));

const CountsSchema = z
  .record(z.object({ added: z.number(), changed: z.number(), removed: z.number(), affected: z.number() }))
  .describe('Per kind of element. `affected`: only its check status changed; not in `changed`.');

const PinSchema = z.object({ name: z.string(), by: PersonSchema.nullable().describe('Null when the person was deleted.'), at: dateTime() });

const version = {
  version: z.number(),
  action: z.enum(CHANGE_ACTIONS),
  createdAt: dateTime(),
  actor: PersonSchema.nullable().describe('Null when no person did it, or the person was deleted.'),
  counts: CountsSchema,
  labels: z.array(z.object({ kind, key: z.string(), fields })).describe('The first elements, at most 3.'),
  elementCount: z.number().describe('Added, changed and removed elements, without the affected ones.'),
  reason: z.string().nullable(),
  fileName: z.string().nullable(),
  restoredFromVersion: z.number().nullable(),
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
    historyStartsAt: dateTime().nullable().describe('When the oldest version was recorded; null without one.'),
    retentionDays: z.number().describe('0: versions are kept for good.'),
  }),
);

export const HistoryAuthorsSchema = component('HistoryAuthors', z.object({ items: z.array(PersonSchema) }));

/** An element as a version has it. */
export const ElementSideSchema = component(
  'HistoryElementState',
  z.object({
    fragment: openObject(
      'The element as Ossie writes it, without its own elements. A context part has `kind`, `title`, `blob`, and its `text` cut at 20,000 characters (null when it is not stored), `textLength` and `textTruncated`. Null when the element is not in the document.',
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
    previousVersion: z.number().nullable().describe('The version recorded before it; null for the oldest one.'),
    restorableWhole: z.boolean(),
    ...pageOf(HistoryElementSchema),
  }),
);

export const HistoryComparisonSchema = component(
  'HistoryComparison',
  z.object({ from: z.number(), to: z.number(), counts: CountsSchema, ...pageOf(HistoryElementSchema) }),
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
        change: z.enum(['added', 'removed', 'changed', 'unchanged']).describe('`unchanged`: how it was when history starts, always the last entry.'),
        fields,
        after: ElementSideSchema.nullable(),
      }),
    ),
  }),
);

// ---------------------------------------------------------------- restores (CH.8, #1169): one shape for both layers

const RefusalSchema = z.object({ code: z.string(), message: z.string(), details: openObject('What the code is about.').optional() });

const RestoreImpactSchema = component(
  'RestoreImpact',
  z.object({
    check: z
      .object({ type: z.string(), status: z.string() })
      .nullable()
      .describe('The check of the restored element. Null when none runs, as for a business layer.'),
    dependents: z.array(z.object({ kind, key: z.string(), effect: z.string() })).describe('Other elements of the same subject that change with it.'),
    verifiedQueries: z.array(z.object({ ontologyId: z.string(), id: z.string(), question: z.string() })),
    concepts: z.array(z.object({ ontologyId: z.string(), name: z.string(), effect: z.string() })).describe('`not_connected`: its mapping names data that the semantic model does not have.'),
    ontologiesOutOfDate: z.array(z.object({ id: z.string(), name: z.string(), builtFromVersion: z.number().nullable() })),
    warnings: z.array(RefusalSchema),
  }),
);

const preview = {
  canRestore: z.boolean(),
  refusals: z.array(RefusalSchema).describe('Why it cannot be restored. The restore itself answers the first one as an error.'),
  fromVersion: z.number(),
  nextVersion: z.number().describe('The number the restore would get.'),
};

const RestoreCountsSchema = z.record(z.object({ removed: z.number(), changedBack: z.number(), addedBack: z.number() })).describe('Per kind of element.');

/** One element: the first is a dry run. */
export const ElementRestoreSchema = component(
  'ElementRestore',
  z.union([
    z.object({
      ...preview,
      changes: z
        .array(
          z.object({
            kind,
            lineageId: z.string(),
            parentLineageId: z.string().nullable(),
            key: z.string(),
            previousKey: z.string().nullable(),
            change: z.enum(['added', 'removed', 'changed']),
            fields,
            before: ElementSideSchema.nullable().describe('How it is now. Null for one that is added again.'),
            after: ElementSideSchema.nullable().describe('How it would be. Null for one that is removed.'),
          }),
        )
        .describe('The restored element first, at most 200.'),
      changesTotal: z.number(),
      impact: RestoreImpactSchema,
    }),
    z.object({
      version: z.number().describe('The new version.'),
      element: z.object({ lineageId: z.string(), kind, key: z.string() }),
      impact: RestoreImpactSchema,
    }),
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
    z.object({ version: z.number().describe('The new version.'), counts: RestoreCountsSchema, impact: RestoreImpactSchema }),
  ]),
);
