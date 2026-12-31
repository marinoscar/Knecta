import { z } from 'zod';
import { ItemAccessSchema, SemanticModelAccessSchema } from '../access/access.responses';
import { PROVENANCE_KINDS } from './elements/provenance';
import { REVIEW_RANKS, REVIEW_REASONS } from './elements/review-score';
import { OutOfDateOntologySchema } from '../change-history/history.responses';
import { DOCUMENT_READ_CODES } from '../common/documents/document.types';
import { JobProgressSchema } from '../common/jobs/job-progress.responses';
import { CatalogPartialSchema } from '../catalog/catalog.responses';
import { CONTEXT_CHANGE_KINDS } from './context/context-impact';
import { DRAFT_STEPS } from './dto/model-draft.dto';
import { SELECTED_VIA } from './sources/run-selection';
import { component, dateTime, deprecated, jsonColumn, openObject, pageOf } from '../openapi/response-schema';

export const OssieSchemaProblemSchema = component(
  'OssieSchemaProblem',
  z.object({
    pointer: z.string().describe("JSON Pointer (RFC 6901) into the document, '' for the root."),
    message: z.string(),
  }),
);

export const KnectaMoveSummarySchema = component(
  'KnectaMoveSummary',
  z.object({
    elements: z.number().describe('Elements whose Knecta values were moved to the extension.'),
    values: z.number().describe('Values moved in total.'),
  }),
);

export const OssieNormalizationSchema = component(
  'OssieNormalization',
  z.object({
    versionAdded: z.boolean().describe('The root had no `version`; `"0.1.1"` was added.'),
    knectaValuesMoved: KnectaMoveSummarySchema.describe('Knecta-only values moved from `ai_context` (or the dataset top) into the Knecta extension.'),
  }).describe('What `prepareOssieDocument` changed. Recorded so no normalization is silent.'),
);

export const ModelValidationSchema = component(
  'ModelValidation',
  z.object({
    isValid: z.boolean(),
    fatalIssues: z.array(z.string()),
    fixedIssues: z.array(z.string()),
    warnings: z.array(z.string()),
    specVersion: z.string(),
    specValid: z.boolean(),
    problems: z.array(OssieSchemaProblemSchema),
    truncated: z.boolean(),
    normalization: OssieNormalizationSchema,
  }),
);

export const ModelSourceSchema = component(
  'ModelSource',
  z.object({
    key: z.string().describe('Stable slug, unique in the model'),
    connectionName: z.string(),
    dbType: z.string(),
    connectionId: z.string(),
    databaseName: z.string().nullable().describe("Null: whatever database the dataset's source names."),
  }).describe('A source of a model as the API returns it.'),
);

export const SemanticModelSchema = component(
  'SemanticModel',
  z.object({
    access: ItemAccessSchema,
    id: z.string(),
    name: z.string(),
    description: z.string().nullable(),
    connectionId: z.string().nullable().describe('Deprecated: the first of `sources`'),
    connection: z.object({
      name: z.string(),
      dbType: z.enum(['databricks', 'postgresql', 'mysql', 'sqlserver', 'snowflake', 's3', 'azure_blob']),
    }).nullable(),
    databaseName: z.string().nullable().describe('Deprecated: the first of `sources`'),
    sources: z.array(ModelSourceSchema).describe('The connections and databases the model reads, first source first'),
    status: z.enum(['draft', 'generating', 'ready', 'failed', 'deleting']),
    deletion: JobProgressSchema.nullable().describe('Progress of the deletion; null unless the status is "deleting"'),
    model: openObject('The Ossie 0.1.1 document of the model: its schema is that of the Ossie specification.').nullable(),
    modelVersion: z.number(),
    tableCount: z.number(),
    fieldCount: z.number(),
    relationshipCount: z.number(),
    metricCount: z.number(),
    specVersion: z.string().nullable(),
    specValid: z.boolean().nullable(),
    specProblems: z.array(OssieSchemaProblemSchema).nullable(),
    specValidatedAt: dateTime().nullable(),
    hasGenerationContext: z.boolean(),
    createdByUserId: z.string().nullable(),
    createdAt: dateTime(),
    updatedAt: dateTime(),
  }),
);

export const SemanticModelPageSchema = component(
  'SemanticModelPage',
  z.object({
    ...pageOf(SemanticModelSchema),
  }),
);

export const TableReferenceSchema = component(
  'TableReference',
  z.object({
    connectionId: z.string(),
    database: z.string(),
    schema: z.string(),
    table: z.string(),
  }).describe('A table of a run (`semantic_model_runs.selection`), names as the catalog gives them.'),
);

export const CheckedRelationshipSchema = component(
  'CheckedRelationship',
  z.object({
    fromDataset: z.string(),
    fromColumns: z.array(z.string()),
    toDataset: z.string(),
    toColumns: z.array(z.string()),
    crossSource: z.boolean(),
    outcome: z.enum(['passed', 'failed', 'inconclusive']),
    reasonCode: z.string().optional(),
    engine: z.enum(['duckdb', 'warehouse']).describe('Where the values were compared.'),
    sampledKeys: z.number().optional().describe('Between two sources only: the distinct keys compared.'),
    matchedKeys: z.number().optional().describe('Between two sources only: how many of them were found.'),
    matchRate: z.number().optional().describe('The share of the distinct keys that were found; absent when they were not compared.'),
  }).describe('A relationship a run has checked: names, counts and ratios only.'),
);

const DEPRECATED = 'Deprecated: read `steps`, `stepIndex` and `percent`.';

export const SemanticModelRunProgressSchema = component(
  'SemanticModelRunProgress',
  JobProgressSchema.extend({
    errorDetails: openObject('The numbers behind `context_exceeds_model_window`: `generalTokens`, `budgetTokens` and `window` when what goes to every call is too large, else the size of the prompt and of the window; null otherwise.').nullable(),
    failedTables: z.array(z.string()).describe('Tables that could not be profiled or described.'),
    tokensUsed: z.object({ prompt: z.number(), completion: z.number(), total: z.number() }),
    relationships: z.array(CheckedRelationshipSchema).optional().describe('Relationships checked so far; only of a run over several connections.'),
    currentStep: z.string().nullable().describe(DEPRECATED),
    currentStepLabel: z.string().nullable().describe(DEPRECATED),
    profiledTables: z.number().optional().describe(DEPRECATED),
    completedTables: z.number().describe(DEPRECATED),
    totalTables: z.number().describe(DEPRECATED),
    percentComplete: z.number().describe(DEPRECATED),
  }).describe('The progress of a run: that of every background job, and what only a run has.'),
);

/** The stored report, whose keys the version that wrote it decides, but for what is worked out for its reader. */
const RunReportSchema = jsonColumn(
  z
    .object({
      regeneration: z
        .object({
          outOfDateOntologies: z
            .array(z.object({ id: z.string(), name: z.string() }))
            .describe('The ontologies the regeneration left out of date, of those you have access to.'),
          outOfDateOntologiesHidden: z.number().describe('How many more there were that you have no access to, or that were deleted since.'),
        })
        .passthrough()
        .optional()
        .describe('Only of a regeneration that completed: scope, versions, counts and element ids per outcome.'),
      numberFormats: z
        .object({ fields: z.number(), metrics: z.number(), dropped: z.number() })
        .optional()
        .describe('Number formats the run proposed and kept on fields and metrics, and proposals dropped. Absent in older reports.'),
      describe: z
        .object({
          fieldsWithInstructions: z.number().optional().describe('Fields given an instruction because their column stores one meaning in several forms. Absent in older reports.'),
        })
        .passthrough()
        .optional()
        .describe('How the tables were described: counts and the elements to review.'),
    })
    .passthrough()
    .describe('Report of the run: outcome, failed tables, validation, review, phases and `context` (whole or selected, files read, per step how many sections were sent and held back, and those about tables that are not in the run, with a code when the other tables of its schemas could not all be listed; counts, codes and ids only). Its keys depend on the version that wrote it.'),
);

export const SemanticModelRunSchema = component(
  'SemanticModelRun',
  z.object({
    id: z.string(),
    semanticModelId: z.string().nullable(),
    connectionId: z.string().nullable(),
    databaseName: z.string().nullable(),
    selectedSchemas: z.array(z.string()),
    selectedTables: z.array(z.string()),
    selection: z.array(TableReferenceSchema),
    name: z.string().nullable(),
    description: z.string().nullable(),
    instructions: z.string().nullable(),
    status: z.enum(['pending', 'failed', 'planning', 'executing', 'completed', 'cancelled']),
    plan: z.unknown().nullable().describe('Recorded plan of the run. Its keys depend on the kind of run and the version that wrote it.'),
    progress: SemanticModelRunProgressSchema,
    errorMessage: z.string().nullable(),
    promptTokens: z.number().nullable(),
    completionTokens: z.number().nullable(),
    totalTokens: z.number().nullable(),
    llmCalls: z.number().nullable(),
    cachedTokens: z.number().nullable(),
    llmProvider: z.string().nullable(),
    llmModel: z.string().nullable(),
    report: RunReportSchema.nullable(),
    startedAt: dateTime().nullable(),
    completedAt: dateTime().nullable(),
    createdByUserId: z.string().nullable(),
    createdAt: dateTime(),
    updatedAt: dateTime(),
  }),
);

export const RunSourceSchema = component(
  'RunSource',
  z.object({
    key: z.string().nullable().describe("The key of the source of the run's model that reads this; null while the run has no model, or when the model has no such source (yet). Two databases read through a source that covers its whole connection share its key."),
    connectionName: z.string().nullable().describe('Null, like `dbType`, when the connection no longer exists, or when the model of the run does not have it and you may not use it.'),
    dbType: z.string().nullable(),
    connectionId: z.string(),
    databaseName: z.string().nullable().describe("Null: whatever database the dataset's source names."),
  }),
);

export const RunContextSummarySchema = component(
  'RunContextSummary',
  z.object({
    parts: z.number().nullable(),
    files: z.number().nullable(),
    characters: z.number().describe('The length of the text the AI read, as `characters` of the context measure.'),
  }).describe('`parts` and `files` are null when the run read a text but did not record how it was put together: a regeneration, and a run of an older version.'),
);

export const SemanticModelRunSummarySchema = component(
  'SemanticModelRunSummary',
  z.object({
    sources: z.array(RunSourceSchema),
    contextSummary: RunContextSummarySchema,
    id: z.string(),
    semanticModelId: z.string().nullable(),
    connectionId: z.string().nullable(),
    databaseName: z.string().nullable(),
    selectedSchemas: z.array(z.string()),
    selectedTables: z.array(z.string()),
    selection: z.array(TableReferenceSchema),
    name: z.string().nullable(),
    description: z.string().nullable(),
    instructions: z.string().nullable(),
    status: z.enum(['pending', 'failed', 'planning', 'executing', 'completed', 'cancelled']),
    plan: z.unknown().nullable().describe('Recorded plan of the run. Its keys depend on the kind of run and the version that wrote it.'),
    progress: SemanticModelRunProgressSchema,
    errorMessage: z.string().nullable(),
    promptTokens: z.number().nullable(),
    completionTokens: z.number().nullable(),
    totalTokens: z.number().nullable(),
    llmCalls: z.number().nullable(),
    cachedTokens: z.number().nullable(),
    llmProvider: z.string().nullable(),
    llmModel: z.string().nullable(),
    report: RunReportSchema.nullable(),
    startedAt: dateTime().nullable(),
    completedAt: dateTime().nullable(),
    createdByUserId: z.string().nullable(),
    createdAt: dateTime(),
    updatedAt: dateTime(),
  }),
);

export const RunContextPartSchema = component(
  'RunContextPart',
  z.object({
    id: z.string().nullable().describe('Kept when the part becomes one of the model. Null for a run from before parts had one.'),
    kind: z.enum(['text', 'file', 'sql']).describe('`sql`: a file of SQL.'),
    title: z.string().describe('The file name, or empty.'),
    text: z.string().describe('Empty for a file that could not be read; the run read the others.'),
    fileName: z.string().nullable(),
    mime: z.string().nullable(),
    bytes: z.number().nullable(),
    readStatus: z.enum(['read', 'partial', 'unreadable']).nullable(),
    readCode: z.enum(DOCUMENT_READ_CODES).nullable().describe('Why nothing of the file could be read.'),
    pages: z.number().nullable(),
    pagesWithoutText: z.number().nullable(),
    chars: z.number().nullable(),
  }).describe('One part of the context of a run. The fields of a file are null for a text and for a file whose text was sent.'),
);

export const SemanticModelRunDetailSchema = component(
  'SemanticModelRunDetail',
  z.object({
    sources: z.array(RunSourceSchema),
    contextSummary: RunContextSummarySchema,
    contextParts: z.array(RunContextPartSchema).nullable().describe('Null when the run recorded none.'),
    id: z.string(),
    semanticModelId: z.string().nullable(),
    connectionId: z.string().nullable(),
    databaseName: z.string().nullable(),
    selectedSchemas: z.array(z.string()),
    selectedTables: z.array(z.string()),
    selection: z.array(TableReferenceSchema),
    name: z.string().nullable(),
    description: z.string().nullable(),
    instructions: z.string().nullable(),
    status: z.enum(['pending', 'failed', 'planning', 'executing', 'completed', 'cancelled']),
    plan: z.unknown().nullable().describe('Recorded plan of the run. Its keys depend on the kind of run and the version that wrote it.'),
    progress: SemanticModelRunProgressSchema,
    errorMessage: z.string().nullable(),
    promptTokens: z.number().nullable(),
    completionTokens: z.number().nullable(),
    totalTokens: z.number().nullable(),
    llmCalls: z.number().nullable(),
    cachedTokens: z.number().nullable(),
    llmProvider: z.string().nullable(),
    llmModel: z.string().nullable(),
    report: RunReportSchema.nullable(),
    startedAt: dateTime().nullable(),
    completedAt: dateTime().nullable(),
    createdByUserId: z.string().nullable(),
    createdAt: dateTime(),
    updatedAt: dateTime(),
  }),
);

export const SemanticModelRunListItemSchema = component(
  'SemanticModelRunListItem',
  z.object({
    semanticModel: z.object({
      id: z.string(),
      name: z.string(),
    }).nullable(),
    sources: z.array(RunSourceSchema),
    contextSummary: RunContextSummarySchema,
    id: z.string(),
    semanticModelId: z.string().nullable(),
    connectionId: z.string().nullable(),
    databaseName: z.string().nullable(),
    selectedSchemas: z.array(z.string()),
    selectedTables: z.array(z.string()),
    selection: z.array(TableReferenceSchema),
    name: z.string().nullable(),
    description: z.string().nullable(),
    instructions: z.string().nullable(),
    status: z.enum(['pending', 'failed', 'planning', 'executing', 'completed', 'cancelled']),
    plan: z.unknown().nullable().describe('Recorded plan of the run. Its keys depend on the kind of run and the version that wrote it.'),
    progress: SemanticModelRunProgressSchema,
    errorMessage: z.string().nullable(),
    promptTokens: z.number().nullable(),
    completionTokens: z.number().nullable(),
    totalTokens: z.number().nullable(),
    llmCalls: z.number().nullable(),
    cachedTokens: z.number().nullable(),
    llmProvider: z.string().nullable(),
    llmModel: z.string().nullable(),
    report: RunReportSchema.nullable(),
    startedAt: dateTime().nullable(),
    completedAt: dateTime().nullable(),
    createdByUserId: z.string().nullable(),
    createdAt: dateTime(),
    updatedAt: dateTime(),
  }),
);

export const SemanticModelRunPageSchema = component(
  'SemanticModelRunPage',
  z.object({
    ...pageOf(SemanticModelRunListItemSchema),
    runs: deprecated(z.array(SemanticModelRunListItemSchema), 'Use `items`.'),
  }),
);

export const LlmTraceSchema = component(
  'LlmTrace',
  z.object({
    error: z.string().nullable(),
    id: z.string(),
    createdAt: dateTime(),
    reasoningSummary: z.string().nullable(),
    provider: z.string(),
    model: z.string(),
    temperature: z.number().nullable(),
    semanticModelId: z.string().nullable(),
    promptTokens: z.number(),
    completionTokens: z.number(),
    totalTokens: z.number(),
    startedAt: dateTime(),
    completedAt: dateTime(),
    messageId: z.string().nullable(),
    semanticModelRunId: z.string().nullable(),
    phase: z.string(),
    callIndex: z.number(),
    stepId: z.number().nullable(),
    purpose: z.string(),
    reasoningEffort: z.string().nullable(),
    structuredOutput: z.boolean(),
    promptMessages: jsonColumn(z.array(z.object({ role: z.string(), content: z.string() })).nullable()),
    responseContent: z.string(),
    toolCalls: jsonColumn(z.array(z.object({ name: z.string(), args: z.unknown() })).nullable()),
    durationMs: z.number(),
    timeToFirstTokenMs: z.number().nullable(),
  }),
);

export const SemanticModelYamlSchema = component(
  'SemanticModelYaml',
  z.object({
    yaml: z.string(),
    name: z.string(),
    specVersion: z.string(),
    specValid: z.boolean(),
    problems: z.array(OssieSchemaProblemSchema),
  }),
);

export const SemanticModelUpdatedSchema = component(
  'SemanticModelUpdated',
  SemanticModelSchema.extend({
    validation: z.object({ fixedIssues: z.array(z.string()), warnings: z.array(z.string()), normalization: OssieNormalizationSchema.optional() }).optional().describe('Only when the request had a model.'),
    ontologiesOutOfDate: z
      .array(OutOfDateOntologySchema)
      .optional()
      .describe(
        'Ontologies on the model whose graph was not built from the document as it is now stored, by name: they need a rebuild. An ontology without a recorded hash is not listed. ' +
          'Only when the request had a model; empty when there are none. Also absent when the list could not be read: the model is saved all the same.',
      ),
    ontologiesOutOfDateHidden: z.number().optional().describe('How many more there are that you have no access to. Present with `ontologiesOutOfDate`.'),
  }),
);

export const FailedTableSchema = component(
  'FailedTable',
  z.object({
    table: z.string(),
    sourceKey: z.string().nullable().optional().describe('Its source, in a run with several.'),
    database: z.string().nullable().optional().describe('Its database, when the source covers every database of its connection.'),
    reasonCode: z.string(),
    message: z.string(),
    sourceKind: z.literal('query').optional().describe('Set when what failed is a query dataset of a regeneration: `table` is `(query).<dataset>`.'),
    dataset: z.string().optional().describe('The query dataset that failed.'),
  }),
);

export const OutstandingFailedTableSchema = component(
  'OutstandingFailedTable',
  z.object({
    table: z.string(),
    sourceKey: z.string().optional().describe('Its source, when the model has several.'),
    database: z.string().optional().describe('Its database, when the source covers every database of its connection.'),
    reasonCode: z.string(),
    message: z.string(),
    runId: z.string(),
    sourceKind: z.literal('query').optional().describe('Set when what failed is a query dataset: `table` is `(query).<dataset>`, and no table.'),
    dataset: z.string().optional().describe('The query dataset that failed.'),
  }).describe('A failed table as the run report holds it.'),
);

export const SemanticModelDetailSchema = component(
  'SemanticModelDetail',
  z.object({
    lastRun: z.object({
      outcome: z.enum(['failed', 'completed', 'completed_with_warnings', 'interrupted', 'abandoned']).nullable()
        .describe('`interrupted`: the API stopped while the run worked. `abandoned`: nobody started the run in time. Null: no report.'),
      failedTables: z.array(FailedTableSchema),
      id: z.string(),
    }).nullable(),
    access: SemanticModelAccessSchema,
    failedTables: z.array(OutstandingFailedTableSchema),
    id: z.string(),
    name: z.string(),
    description: z.string().nullable(),
    connectionId: z.string().nullable().describe('Deprecated: the first of `sources`'),
    connection: z.object({
      name: z.string(),
      dbType: z.enum(['databricks', 'postgresql', 'mysql', 'sqlserver', 'snowflake', 's3', 'azure_blob']),
    }).nullable(),
    databaseName: z.string().nullable().describe('Deprecated: the first of `sources`'),
    sources: z.array(ModelSourceSchema).describe('The connections and databases the model reads, first source first'),
    status: z.enum(['draft', 'generating', 'ready', 'failed', 'deleting']),
    deletion: JobProgressSchema.nullable().describe('Progress of the deletion; null unless the status is "deleting"'),
    model: openObject('The Ossie 0.1.1 document of the model: its schema is that of the Ossie specification.').nullable(),
    modelVersion: z.number(),
    tableCount: z.number(),
    fieldCount: z.number(),
    relationshipCount: z.number(),
    metricCount: z.number(),
    specVersion: z.string().nullable(),
    specValid: z.boolean().nullable(),
    specProblems: z.array(OssieSchemaProblemSchema).nullable(),
    specValidatedAt: dateTime().nullable(),
    hasGenerationContext: z.boolean(),
    createdByUserId: z.string().nullable(),
    createdAt: dateTime(),
    updatedAt: dateTime(),
  }),
);

/** The answer of a deletion that starts or goes on. */
export const SemanticModelDeletingSchema = component('SemanticModelDeleting', SemanticModelDetailSchema.extend({ access: ItemAccessSchema }));
const ProvenanceSchema = jsonColumn(
  z
    .array(
      z.object({
        kind: z.enum(PROVENANCE_KINDS),
        partId: z.string().optional().describe('The context part of a note, a document or a SQL file. It may be deleted by now. Absent for a text that was given to one run only.'),
        sectionId: z.string().optional().describe('The section of the part; absent when the whole part was given.'),
        pageFrom: z.number().optional().describe('First page, of a PDF.'),
        pageTo: z.number().optional(),
        viewName: z.string().optional().describe('`schema.view`, or `database.schema.view` when the source covers several databases.'),
        statements: z.number().optional().describe('Statements of a SQL file or of the query history that show it.'),
        fingerprints: z.number().optional().describe('Distinct statements among them, values aside.'),
        lastSeen: dateTime().optional(),
      }),
    )
    .nullable()
    .describe(
      'Where the element comes from: what the model call behind it was given, and what SQL that people wrote says of it. At most 10 entries of ids, names and counts. Null when nothing is known, as for an element that a person added.',
    ),
);

const ReviewSchema = z
  .object({
    rank: z.enum(REVIEW_RANKS).describe('How uncertain the element is.'),
    reasons: z.array(z.enum(REVIEW_REASONS)).describe('Why, most important first; at most 4. `names_only`: no source beyond the database itself. `used_often` and `unused` are about its use and do not change the rank.'),
    uses: z.number().nullable().describe('Statements and views that show the element. 0 when SQL about its source was read and shows it nowhere, null when that is not known.'),
  })
  .describe('What to review first. Computed when the element is read, never stored.');

export const ElementDetailSchema = component(
  'ElementDetail',
  z.object({
    id: z.string(),
    kind: z.enum(['dataset', 'field', 'relationship', 'metric']),
    key: z.string(),
    origin: z.enum(['user', 'declared', 'inferred', 'model_suggested', 'generated', 'imported']),
    reviewStatus: z.enum(['needs_review', 'accepted', 'rejected']),
    checkStatus: z.enum(['failed', 'passed', 'inconclusive', 'not_checked']),
    reasonCode: z.string().nullable(),
    evidence: openObject('Result of the check: codes, names and counts, never a warehouse value. The keys depend on the kind of element and the check.').nullable(),
    provenance: ProvenanceSchema,
    review: ReviewSchema,
    inModel: z.boolean(),
    editedByUser: z.boolean(),
    decidedByUserId: z.string().nullable(),
    decidedAt: dateTime().nullable(),
    runId: z.string().nullable(),
    updatedAt: dateTime(),
    fragment: z.record(z.unknown()).nullable(),
    regeneratedProposal: z.object({
      runId: z.string().nullable(),
      fragment: z.record(z.unknown()),
    }).nullable(),
    modelVersion: z.number(),
  }),
);

export const StoredElementSchema = component(
  'StoredElement',
  z.object({
    id: z.string(),
    createdAt: dateTime(),
    updatedAt: dateTime(),
    evidence: openObject('Result of the check: codes, names and counts, never a warehouse value. The keys depend on the kind of element and the check.').nullable(),
    provenance: ProvenanceSchema,
    key: z.string(),
    kind: z.enum(['dataset', 'field', 'relationship', 'metric']),
    semanticModelId: z.string(),
    origin: z.enum(['user', 'declared', 'inferred', 'model_suggested', 'generated', 'imported']),
    reviewStatus: z.enum(['needs_review', 'accepted', 'rejected']),
    checkStatus: z.enum(['failed', 'passed', 'inconclusive', 'not_checked']),
    reasonCode: z.string().nullable(),
    inModel: z.boolean(),
    proposal: z.unknown().nullable().describe('The Ossie fragment of a rejected element, or the regenerated version that waits for a decision.'),
    editedByUser: z.boolean(),
    decidedByUserId: z.string().nullable(),
    decidedAt: dateTime().nullable(),
    runId: z.string().nullable(),
  }),
);

export const ElementReviewResultSchema = component(
  'ElementReviewResult',
  z.object({
    element: StoredElementSchema.nullable(),
    changed: z.number(),
    modelVersion: z.number(),
    keys: z.array(z.string()),
  }),
);

/** A few values of one element, by kind; never the whole fragment (`summarizeFragment`). */
const elementSummarySchema = z
  .object({
    numberFormat: z
      .object({
        kind: z.enum(['year', 'code', 'count', 'amount', 'percent', 'unit', 'number']),
        decimals: z.number().int().optional(),
        currency: z.string().optional(),
        percentScale: z.enum(['fraction', 'percent']).optional(),
        unit: z.string().optional(),
        source: z.literal('model'),
      })
      .optional()
      .describe('The number format stored on a field or metric; absent when none is set'),
  })
  .passthrough();

export const ModelElementSchema = component(
  'ModelElement',
  z.object({
    reviewCounts: z.object({
      total: z.number(),
      needs_review: z.number(),
      accepted: z.number(),
      rejected: z.number(),
    }).optional(),
    id: z.string(),
    kind: z.enum(['dataset', 'field', 'relationship', 'metric']),
    key: z.string(),
    name: z.string(),
    dataset: z.string().nullable(),
    summary: elementSummarySchema,
    origin: z.enum(['user', 'declared', 'inferred', 'model_suggested', 'generated', 'imported']),
    reviewStatus: z.enum(['needs_review', 'accepted', 'rejected']),
    checkStatus: z.enum(['failed', 'passed', 'inconclusive', 'not_checked']),
    reasonCode: z.string().nullable(),
    evidence: openObject('Result of the check: codes, names and counts, never a warehouse value. The keys depend on the kind of element and the check.').nullable(),
    provenance: ProvenanceSchema,
    review: ReviewSchema,
    inModel: z.boolean(),
    editedByUser: z.boolean(),
    decidedByUserId: z.string().nullable(),
    decidedAt: dateTime().nullable(),
    runId: z.string().nullable(),
    updatedAt: dateTime(),
    regeneratedProposal: z.object({
      runId: z.string().nullable(),
      summary: elementSummarySchema,
    }).nullable(),
  }),
);

export const ElementPageSchema = component(
  'ElementPage',
  z.object({
    ...pageOf(ModelElementSchema),
    modelVersion: z.number(),
  }),
);

export const ElementsSummarySchema = component(
  'ElementsSummary',
  z.object({
    byKind: z.object({
      dataset: z.object({
        total: z.number(),
        needs_review: z.number(),
        accepted: z.number(),
        rejected: z.number(),
        checks: z.object({
          passed: z.number(),
          failed: z.number(),
          inconclusive: z.number(),
          not_checked: z.number(),
        }),
      }),
      field: z.object({
        total: z.number(),
        needs_review: z.number(),
        accepted: z.number(),
        rejected: z.number(),
        checks: z.object({
          passed: z.number(),
          failed: z.number(),
          inconclusive: z.number(),
          not_checked: z.number(),
        }),
      }),
      relationship: z.object({
        total: z.number(),
        needs_review: z.number(),
        accepted: z.number(),
        rejected: z.number(),
        checks: z.object({
          passed: z.number(),
          failed: z.number(),
          inconclusive: z.number(),
          not_checked: z.number(),
        }),
      }),
      metric: z.object({
        total: z.number(),
        needs_review: z.number(),
        accepted: z.number(),
        rejected: z.number(),
        checks: z.object({
          passed: z.number(),
          failed: z.number(),
          inconclusive: z.number(),
          not_checked: z.number(),
        }),
      }),
    }),
    total: z.number(),
    needs_review: z.number(),
    accepted: z.number(),
    rejected: z.number(),
    checks: z.object({
      passed: z.number(),
      failed: z.number(),
      inconclusive: z.number(),
      not_checked: z.number(),
    }),
    modelVersion: z.number(),
  }),
);

export const BulkCountsSchema = component(
  'BulkCounts',
  z.object({
    dataset: z.number(),
    field: z.number(),
    relationship: z.number(),
    metric: z.number(),
    total: z.number(),
  }).describe('Elements a bulk action would change, per kind.'),
);

export const BulkExcludedSchema = component(
  'BulkExcluded',
  z.object({
    failedChecks: z.number().describe('Checks failed or inconclusive (relationships and metrics: also not checked). With `includeFailedChecks`, only metrics that do not run and relationships whose proof failed.'),
    rejected: z.number().describe('Rejected, or a field or metric that left the model with a rejected dataset.'),
  }).describe('Elements in scope that a filtered accept leaves as they are.'),
);

export const ElementsBulkResultSchema = component(
  'ElementsBulkResult',
  z.union([z.object({
    action: z.literal('add_synonyms'),
    changed: z.number(),
    modelVersion: z.number(),
    keys: z.array(z.string()),
    counts: BulkCountsSchema,
    synonyms: z.object({
      requested: z.number(),
      added: z.number(),
      duplicates: z.number(),
      overCap: z.number(),
    }),
    fields: z.array(z.object({
      elementId: z.string(),
      key: z.string(),
      added: z.number(),
      synonyms: z.array(z.string()),
    })),
  }), z.object({
    deleted: z.number(),
    modelVersion: z.number(),
    keys: z.array(z.string()),
  }), z.object({
    dryRun: z.literal(true),
    modelVersion: z.number(),
    counts: BulkCountsSchema,
    excluded: BulkExcludedSchema,
  }), z.object({
    counts: BulkCountsSchema,
    excluded: BulkExcludedSchema,
    changed: z.number(),
    modelVersion: z.number(),
    keys: z.array(z.string()),
    dryRun: z.literal(false),
  })]),
);

export const ProposalResultSchema = component(
  'ProposalResult',
  z.object({
    action: z.enum(['apply', 'dismiss']),
    modelVersion: z.number(),
    element: StoredElementSchema.nullable(),
  }),
);

export const RecheckResultSchema = component(
  'RecheckResult',
  z.object({
    modelVersion: z.number(),
    element: z.object({
      id: z.string(),
      kind: z.enum(['dataset', 'field', 'relationship', 'metric']),
      key: z.string(),
      name: z.string(),
      dataset: z.string().nullable(),
      summary: elementSummarySchema,
      origin: z.enum(['user', 'declared', 'inferred', 'model_suggested', 'generated', 'imported']),
      reviewStatus: z.enum(['needs_review', 'accepted', 'rejected']),
      checkStatus: z.enum(['failed', 'passed', 'inconclusive', 'not_checked']),
      reasonCode: z.string().nullable(),
      evidence: openObject('Result of the check: codes, names and counts, never a warehouse value. The keys depend on the kind of element and the check.').nullable(),
      inModel: z.boolean(),
      editedByUser: z.boolean(),
      decidedByUserId: z.string().nullable(),
      decidedAt: dateTime().nullable(),
      runId: z.string().nullable(),
      updatedAt: dateTime(),
    }),
  }),
);

export const SourceDriftStatusSchema = component(
  'SourceDriftStatus',
  z.object({
    key: z.string(),
    status: z.enum(['checked', 'partial', 'unavailable']),
    reasonCode: z.string().optional(),
  }).describe('`unavailable`: no read of the source answered.'),
);

export const SchemaDriftSchema = component(
  'SchemaDrift',
  z.object({
    failedTables: z.array(OutstandingFailedTableSchema),
    status: z.enum(['inconclusive', 'checked', 'partial']).describe('`checked`: every read answered; `partial`: some did not; `inconclusive`: none did.'),
    counts: z.object({
      newTables: z.number(),
      removedTables: z.number(),
      newColumns: z.number(),
      removedColumns: z.number(),
      changedTypes: z.number(),
    }),
    uncheckedFields: z.number().describe('Fields with a computed expression: no column to compare.'),
    schemas: z.array(z.object({
      schema: z.string(),
      status: z.enum(['inconclusive', 'checked']),
      reasonCode: z.string().optional(),
      sourceKey: z.string().optional(),
      database: z.string().optional(),
      sourceKeys: z.array(z.string()).optional().describe('The sources of a query dataset over several sources, in place of `sourceKey`.'),
      sourceKind: z.literal('query').optional(),
    })),
    newTables: z.array(z.object({
      table: z.string(),
      type: z.string(),
      previouslyFailed: z.boolean(),
      sourceKey: z.string().optional(),
      database: z.string().optional(),
      sourceKeys: z.array(z.string()).optional().describe('The sources of a query dataset over several sources, in place of `sourceKey`.'),
      sourceKind: z.literal('query').optional(),
    })),
    removedTables: z.array(z.object({
      dataset: z.string(),
      table: z.string(),
      sourceKey: z.string().optional(),
      database: z.string().optional(),
      sourceKeys: z.array(z.string()).optional().describe('The sources of a query dataset over several sources, in place of `sourceKey`.'),
      sourceKind: z.literal('query').optional(),
    })),
    newColumns: z.array(z.object({
      dataset: z.string(),
      table: z.string(),
      column: z.string(),
      dataType: z.string(),
      sourceKey: z.string().optional(),
      database: z.string().optional(),
      sourceKeys: z.array(z.string()).optional().describe('The sources of a query dataset over several sources, in place of `sourceKey`.'),
      sourceKind: z.literal('query').optional(),
    })),
    removedColumns: z.array(z.object({
      dataset: z.string(),
      table: z.string(),
      field: z.string(),
      column: z.string(),
      sourceKey: z.string().optional(),
      database: z.string().optional(),
      sourceKeys: z.array(z.string()).optional().describe('The sources of a query dataset over several sources, in place of `sourceKey`.'),
      sourceKind: z.literal('query').optional(),
    })),
    changedTypes: z.array(z.object({
      dataset: z.string(),
      table: z.string(),
      field: z.string(),
      column: z.string(),
      modelType: z.string(),
      liveType: z.string(),
      sourceKey: z.string().optional(),
      database: z.string().optional(),
      sourceKeys: z.array(z.string()).optional().describe('The sources of a query dataset over several sources, in place of `sourceKey`.'),
      sourceKind: z.literal('query').optional(),
    })),
    inconclusiveTables: z.array(z.object({
      dataset: z.string(),
      table: z.string(),
      column: z.string().optional().describe('The column of `table` the reason is about, such as one the login may not read; absent when it is about the whole table.'),
      reasonCode: z.string(),
      sourceKey: z.string().optional(),
      database: z.string().optional(),
      sourceKeys: z.array(z.string()).optional().describe('The sources of a query dataset over several sources, in place of `sourceKey`.'),
      sourceKind: z.literal('query').optional(),
    })).describe('Tables of model datasets whose columns could not be read. `column`: of a query dataset over several sources, the column of `table` that the reason is about (`input_type_not_supported`); a name only.'),
    sources: z.array(SourceDriftStatusSchema).optional().describe('One entry per source that was to be read: one with nothing to read is left out, not `checked`. Absent with one source.'),
    semanticModelId: z.string(),
    modelVersion: z.number(),
    checkedAt: z.string(),
  }),
);

export const RunDomainsReportSchema = component(
  'RunDomainsReport',
  z.object({
    answer: z.enum(['failed', 'suggested', 'skipped', 'schema_only']).describe('`suggested`: the model call answered; `schema_only`: the call failed and the schema domains were used; `failed`: the call failed and there was no schema domain to fall back on; `skipped`: the step did not run.'),
    suggested: z.number().describe('Domains suggested by this run.'),
    fromSchema: z.number().describe('Of those, schema domains kept as they were.'),
    fromAi: z.number().describe('Of those, domains the model named, split or merged.'),
    unassignedDatasets: z.number().describe('Datasets the run looked at and left without a domain.'),
    droppedNames: z.number().describe('Dataset names in the answer that the model does not hold.'),
    fallback: z.enum(['llm_error', 'invalid_response']).optional().describe("Why the schema domains were used instead of the model's answer."),
    skippedReason: z.string().optional().describe('Why the step did not run (`domains_disabled`, `fewer_than_two_datasets`, `nothing_to_assign`, `model_has_no_domains`).'),
  }).describe('suggest_domains: how the domain suggestion went. Counts and reason codes only: never a domain description or a reason text.'),
);

export const DomainSuggestionsSchema = component(
  'DomainSuggestions',
  z.object({
    modelVersion: z.number(),
    domains: z.array(z.object({
      datasetCount: z.number(),
      existing: z.boolean(),
      name: z.string(),
      description: z.string(),
      origin: z.enum(['user', 'ai', 'schema']),
      status: z.enum(['accepted', 'suggested', 'edited']),
    })),
    unassignedCount: z.number(),
    datasets: z.array(z.object({
      name: z.string(),
      label: z.string().nullable(),
      schema: z.string().nullable(),
      description: z.string(),
      domain: z.string().nullable(),
      reason: z.string().nullable(),
      currentDomain: z.string().nullable(),
    })),
    assignments: z.array(z.object({
      dataset: z.string(),
      domain: z.string().nullable(),
      reason: z.string().nullable(),
    })),
    report: RunDomainsReportSchema,
    usage: z.object({
      promptTokens: z.number(),
      completionTokens: z.number(),
    }),
  }),
);

export const ContextUserSchema = component(
  'ContextUser',
  z.object({
    id: z.string(),
    name: z.string().nullable(),
  }).describe('A user as the context response shows them.'),
);

const contextFileFields = {
  fileName: z.string().nullable(),
  mime: z.string().nullable(),
  bytes: z.number().nullable(),
  pages: z.number().nullable().describe('Of a PDF; kept for an unreadable one when the pages were counted.'),
  pagesWithoutText: z.number().nullable().describe('Of a PDF.'),
  chars: z.number().nullable().describe('Characters of the text that was read.'),
  words: z.number().nullable().describe('Words of the text of a file. Null while it is read and when it could not be read.'),
  readCode: z.enum(DOCUMENT_READ_CODES).nullable().describe('Why nothing of the file could be read.'),
};

export const ContextFileStartedSchema = component(
  'ContextFileStarted',
  z.object({
    fileId: z.string().describe('The id of the context part the file becomes.'),
    jobId: z.string(),
    progress: JobProgressSchema,
  }),
);

export const ContextFileSchema = component(
  'ContextFile',
  z.object({
    fileId: z.string(),
    jobId: z.string().nullable().describe('Null once the job was deleted, 24 hours after it ended.'),
    staged: z.boolean().describe('True until the file is in the context.'),
    kind: z.enum(['file', 'sql']),
    ...contextFileFields,
    pagesRead: z.number().nullable().describe('Pages of a PDF read so far.'),
    readStatus: z.enum(['read', 'partial', 'unreadable']).nullable().describe('Null while the file waits or is read. `partial`: some pages have no text.'),
    progress: JobProgressSchema.nullable(),
  }).describe('One uploaded file of a generation context, without its text.'),
);

export const ContextPartSchema = component(
  'ContextPart',
  z.object({
    id: z.string(),
    addedBy: ContextUserSchema.nullable(),
    addedAt: dateTime(),
    kind: z.enum(['text', 'file', 'sql']).describe('`sql`: a file of SQL.'),
    title: z.string().describe('The file name, or empty.'),
    text: z.string().describe('Empty for a file that could not be read.'),
    ...contextFileFields,
    readStatus: z.enum(['read', 'partial', 'unreadable']).nullable().describe('How Knecta read the file. `partial`: some pages have no text.'),
    sections: z.object({
      total: z.number(),
      general: z.number().describe('About no table in particular. A typed text is one general section; so is every section in a draft, which has no model whose tables it could name.'),
      targeted: z.number().describe('Name at least one table of the model.'),
    }).describe('The pieces the text is split into; all 0 for a file that could not be read.'),
  }).describe('One part of a context as the response shows it. The fields of a file are null for a typed text and, but for `words`, for a file whose text was sent.'),
);

export const ContextLimitsSchema = component(
  'ContextLimits',
  z.object({
    maxPdfMb: z.number().describe('Largest PDF, in MB.'),
    maxPages: z.number().describe('Most pages of a PDF.'),
    maxFiles: z.number().describe('Most files of one context.'),
  }).describe('What a person can add to a context.'),
);

export const GenerationContextUpdatedSchema = component(
  'GenerationContextUpdated',
  z.object({
    semanticModelId: z.string(),
    context: z.string().nullable().describe('The joined text of the parts. The AI reads it whole, or of a large one the parts each call needs.'),
    parts: z.array(ContextPartSchema),
    length: z.number(),
    createdBy: ContextUserSchema.nullable(),
    updatedBy: ContextUserSchema.nullable(),
    updatedAt: dateTime().nullable(),
    modelVersion: z.number(),
    limits: ContextLimitsSchema,
    changed: z.boolean(),
  }),
);

export const LocatedProblemSchema = component(
  'LocatedProblem',
  z.object({
    source: z.enum(['knecta', 'ossie', 'parse']).describe("`ossie`: the Ossie JSON Schema of the document's version; `knecta`: Knecta's structural and reference checks; `parse`: the text did not parse."),
    severity: z.enum(['error', 'warning']),
    pointer: z.string().describe("JSON Pointer (RFC 6901) into the document; '' for the root or when unknown."),
    message: z.string(),
    code: z.string().optional().describe('Machine-readable reason, where there is one.'),
    rule: z.string().optional().describe('The rule of a dataset query that refused it (the code `analyzeDatasetQuery` gives); never the query.'),
    element: z.object({
      kind: z.enum(['dataset', 'field', 'relationship', 'metric']),
      key: z.string(),
    }).nullable().optional().describe('The element the pointer falls in, so a screen can jump to it.'),
    document: z.enum(['result', 'imported']).optional().describe('Merge only: whether the pointer is into the imported document or the merged result.'),
    line: z.number().optional().describe('1-based line and column, for a parse error of YAML or JSON text.'),
    column: z.number().optional(),
  }).describe('One located problem. Messages name elements and keys, never document text.'),
);

export const KindDiffSchema = component(
  'KindDiff',
  z.object({
    added: z.array(z.string()),
    changed: z.array(z.string()),
    removed: z.array(z.string()),
  }),
);

export const ElementDiffSchema = component(
  'ElementDiff',
  z.object({
    dataset: KindDiffSchema,
    field: KindDiffSchema,
    relationship: KindDiffSchema,
    metric: KindDiffSchema,
  }),
);

export const SourceCheckSchema = component(
  'SourceCheck',
  z.object({
    status: z.enum(['inconclusive', 'checked', 'skipped']).describe('`checked`: every source was looked up; `inconclusive`: some could not be; `skipped`: no lookup ran.'),
    checked: z.number(),
    missing: z.array(z.object({
      dataset: z.string(),
      source: z.string(),
      pointer: z.string(),
      sourceKind: z.literal('query').optional(),
    })).describe("For a query dataset (`sourceKind: 'query'`) `source` is a table its query reads, never the query."),
    unchecked: z.array(z.object({
      dataset: z.string(),
      source: z.string(),
      pointer: z.string(),
      reason: z.enum(['limit', 'unparsed_source', 'source_unknown', 'listing_failed', 'query_not_read', 'connection_access_required']),
      sourceKind: z.literal('query').optional(),
    })),
    reason: z.enum(['no_datasets', 'discovery_unavailable']).optional(),
  }).describe("Whether every dataset `source` names a table or view on the model's connection."),
);

export const LossyMappingSchema = component(
  'LossyMapping',
  z.object({
    code: z.enum(['dialect_dropped', 'ansi_sql_dialect_dropped', 'vendor_extension_dropped', 'label_dropped', 'datatype_opaque', 'metric_datatype_dropped', 'extension_value_kept', 'dataset_metric_dropped', 'metric_agg_dropped', 'hidden_dropped', 'group_labels_dropped', 'desired_direction_dropped', 'default_time_granularity_dropped', 'is_time_made_explicit']),
    detail: z.string().optional().describe('The name of a dialect, vendor, type or property; never a value or an expression.'),
    pointer: z.string().describe('JSON Pointer into the 0.3 document.'),
    element: z.object({
      kind: z.enum(['dataset', 'field', 'relationship', 'metric']),
      key: z.string(),
    }).nullable().describe('Null for the model itself.'),
  }).describe('Something of a 0.3 document that Knecta cannot carry, so that it is left out.'),
);

export const ImportImpactSchema = component(
  'ImportImpact',
  z.object({
    concepts: z.array(z.object({
      ontologyId: z.string(),
      ontologyName: z.string(),
      name: z.string(),
      displayName: z.string(),
      reason: z.enum(['table_removed', 'table_renamed', 'field_removed', 'field_renamed']),
      table: z.string().describe('The dataset the mapping of the concept names, as the model has it now.'),
      renamedTo: z.string().optional().describe('Of a rename: the new name of the dataset or field. Only a workbook knows renames.'),
    })).describe('Concepts that lose their data, by ontology and name; at most 200.'),
    verifiedQueries: z.number().describe('Active verified queries that use a dataset or field that goes.'),
    ontologiesToRebuild: z.array(z.object({ id: z.string(), name: z.string() })),
    hidden: z.object({
      concepts: z.number(),
      verifiedQueries: z.number(),
      ontologies: z.number(),
    }).describe('The same about ontologies you cannot see: numbers only.'),
  }).describe('What an import takes from the ontologies of the model. Nothing is changed in an ontology. Empty when the import changes nothing or cannot be applied.'),
);

export const ModelImportResultSchema = component(
  'ModelImportResult',
  z.object({
    dryRun: z.boolean(),
    mode: z.enum(['replace', 'merge']),
    valid: z.boolean().describe('True when the document passed the Ossie schema and the structural checks. A dry run answers false with problems; an applied import never does (422).'),
    problems: z.array(LocatedProblemSchema).describe('Errors that block the import (dry run only; an applied import answers 422).'),
    warnings: z.array(LocatedProblemSchema).describe('Non-blocking: structural warnings and sources missing on the connection.'),
    fixedIssues: z.array(z.string()),
    diff: ElementDiffSchema.nullable(),
    counts: z.object({
      dataset: z.object({
        added: z.number(),
        changed: z.number(),
        removed: z.number(),
      }),
      field: z.object({
        added: z.number(),
        changed: z.number(),
        removed: z.number(),
      }),
      relationship: z.object({
        added: z.number(),
        changed: z.number(),
        removed: z.number(),
      }),
      metric: z.object({
        added: z.number(),
        changed: z.number(),
        removed: z.number(),
      }),
      total: z.object({
        added: z.number(),
        changed: z.number(),
        removed: z.number(),
      }),
    }).nullable(),
    modelChanged: z.boolean(),
    documentChanged: z.boolean(),
    sources: SourceCheckSchema,
    sourceMapping: z.array(z.object({
      dataset: z.string(),
      sourceKey: z.string(),
    })).optional().describe('Dry run only: the source of the model each dataset of the document goes to.'),
    normalization: OssieNormalizationSchema,
    specVersion: z.string().describe('The Ossie version of the document as given: `0.1.1` or `0.3.0.dev0`.'),
    lossy: z.array(LossyMappingSchema).describe('What of a 0.3 document is left out, with pointers into it; empty for 0.1.1.'),
    impact: ImportImpactSchema,
    modelVersion: z.number().describe('The model version before (dry run) or after (applied) the import.'),
    elements: z.object({
      created: z.number(),
      removed: z.number(),
      renamed: z.number(),
      reinstated: z.number(),
      reset: z.number(),
    }).optional().describe('Applied only: what the element reconcile did.'),
  }),
);

export const NewModelFromFileSchema = component(
  'NewModelFromFile',
  z.object({
    dryRun: z.boolean(),
    valid: z.boolean().describe('A dry run answers false with `problems`; without a dry run those are a 422.'),
    problems: z.array(LocatedProblemSchema).describe('Errors that keep the model from being created (dry run only).'),
    warnings: z.array(LocatedProblemSchema).describe('Non-blocking: structural warnings and tables missing on the connection.'),
    fixedIssues: z.array(z.string()),
    counts: z.object({
      dataset: z.number(),
      field: z.number(),
      relationship: z.number(),
      metric: z.number(),
    }).nullable().describe('Elements of the model per kind; null when the document is not valid.'),
    sources: SourceCheckSchema,
    modelSources: z.array(ModelSourceSchema).describe('The sources of the new model, the first one first; empty when the document has problems of its own.'),
    sourceMapping: z.array(z.object({
      dataset: z.string(),
      sourceKey: z.string(),
    })).describe('The source of the model each dataset goes to; a query over several sources is listed with its first.'),
    databasesChanged: z.array(z.object({
      from: z.string(),
      to: z.string(),
      datasets: z.number().describe('How many table datasets were moved.'),
    })).describe('Where the chosen database is not the one the document names, `source` was rewritten to it.'),
    normalization: OssieNormalizationSchema,
    specVersion: z.string().describe('The Ossie version of the document as given: `0.1.1` or `0.3.0.dev0`.'),
    lossy: z.array(LossyMappingSchema).describe('What of a 0.3 document is left out, with pointers into it; empty for 0.1.1.'),
    suggestedName: z.string().nullable().describe('The name inside the document.'),
    semanticModel: z.object({
      id: z.string(),
      name: z.string(),
      modelVersion: z.number(),
    }).nullable().describe('The model that was created; null on a dry run.'),
  }),
);

export const ModelValidateResultSchema = component(
  'ModelValidateResult',
  z.object({
    stored: z.boolean().describe('True when the stored model was checked and its spec columns updated.'),
    modelVersion: z.number(),
    validatedAt: z.string(),
    ossie: z.object({
      specVersion: z.string(),
      valid: z.boolean(),
      problems: z.array(LocatedProblemSchema),
      truncated: z.boolean(),
    }).describe("The schema of the document's own version."),
    lossy: z.array(LossyMappingSchema).describe('What an import of a 0.3 document would leave out; empty for 0.1.1.'),
    knecta: z.object({
      valid: z.boolean(),
      problems: z.array(LocatedProblemSchema),
      warnings: z.array(LocatedProblemSchema),
      fixedIssues: z.array(z.string()),
      sources: SourceCheckSchema,
    }).describe('For a 0.3 document, the checks of the 0.1.1 shape it is read as.'),
  }),
);

export const AuthoredElementSchema = component(
  'AuthoredElement',
  z.object({
    id: z.string(),
    kind: z.enum(['dataset', 'field', 'relationship', 'metric']),
    key: z.string(),
    name: z.string(),
    dataset: z.string().nullable(),
    summary: elementSummarySchema,
    origin: z.enum(['user', 'declared', 'inferred', 'model_suggested', 'generated', 'imported']),
    reviewStatus: z.enum(['needs_review', 'accepted', 'rejected']),
    checkStatus: z.enum(['failed', 'passed', 'inconclusive', 'not_checked']),
    reasonCode: z.string().nullable(),
    evidence: openObject('Result of the check: codes, names and counts, never a warehouse value. The keys depend on the kind of element and the check.').nullable(),
    inModel: z.boolean(),
    editedByUser: z.boolean(),
    decidedByUserId: z.string().nullable(),
    decidedAt: dateTime().nullable(),
    runId: z.string().nullable(),
    updatedAt: dateTime(),
    fragment: z.record(z.unknown()),
  }).describe('An element row with its fragment.'),
);

export const CreatedElementSchema = component(
  'CreatedElement',
  z.object({
    modelVersion: z.number(),
    element: AuthoredElementSchema,
    fields: z.array(AuthoredElementSchema).optional().describe('Only for a dataset.'),
    relationships: z.array(AuthoredElementSchema).optional(),
  }),
);

export const QueryDatasetCheckSchema = component(
  'QueryDatasetCheck',
  z.object({
    status: z.enum(['failed', 'passed', 'inconclusive']),
    reasonCode: z.string().nullable(),
    evidence: z.record(z.unknown()).describe('Names, types, counts, codes and positions: never a value or the query.'),
  }).describe('The result of the check of a dataset, in the shape the element check gives every kind.'),
);

export const CreatedQueryDatasetSchema = component(
  'CreatedQueryDataset',
  z.object({
    fragment: z.record(z.unknown()),
    warnings: z.array(z.object({
      code: z.string(),
      message: z.string(),
    })).describe('The check of the new dataset that did not pass: the dataset is stored all the same.'),
    check: QueryDatasetCheckSchema,
    modelVersion: z.number(),
    element: AuthoredElementSchema,
    fields: z.array(AuthoredElementSchema).optional().describe('Only for a dataset.'),
    relationships: z.array(AuthoredElementSchema).optional(),
  }).describe('A dataset made from a query: what `POST elements` answers, with the fragment and warnings as `from-table` gives them.'),
);

export const ElementProblemSchema = component(
  'ElementProblem',
  z.object({
    pointer: z.string().describe("JSON Pointer (RFC 6901); '' is the fragment (or the document) itself."),
    message: z.string(),
    code: z.enum(['query', 'schema', 'structural']).optional().describe("`structural` for Knecta's own rules, `schema` for the Ossie schema, `query` for the rules of a dataset query."),
  }),
);

export const CandidateWarningSchema = component(
  'CandidateWarning',
  z.object({
    code: z.enum(['plain_aggregate', 'rows_without_match']),
    message: z.string(),
    count: z.number().optional(),
  }),
);

export const CandidateCheckSchema = component(
  'CandidateCheck',
  z.object({
    status: z.enum(['failed', 'passed', 'inconclusive', 'not_checked']),
    reasonCode: z.string().nullable(),
    evidence: z.record(z.unknown()).describe('Names, types, counts and codes: never a value.'),
  }),
);

export const ElementCheckResultSchema = component(
  'ElementCheckResult',
  z.object({
    valid: z.boolean(),
    problems: z.array(ElementProblemSchema),
    documentProblems: z.array(ElementProblemSchema),
    warnings: z.array(CandidateWarningSchema),
    check: CandidateCheckSchema.nullable(),
  }),
);

export const ReplaceDependentSchema = component(
  'ReplaceDependent',
  z.object({
    kind: z.enum(['dataset', 'field', 'relationship', 'metric']),
    key: z.string(),
    change: z.enum(['none', 'rewritten', 'check_reset']).describe('`rewritten`: its check stays. `check_reset`: back to `not_checked`, rewritten or not. `none`: left as it is.'),
    needsEdit: z.boolean().describe('The formula may name what changed and was left as it is; a person has to look at it.'),
  }),
);

export const ReplacedElementSchema = component(
  'ReplacedElement',
  z.object({
    modelVersion: z.number().describe('The current version on a dry run, the new one otherwise.'),
    element: AuthoredElementSchema,
    dependents: z.array(ReplaceDependentSchema),
  }),
);

export const DatasetColumnsSchema = component(
  'DatasetColumns',
  z.object({
    modelVersion: z.number(),
    dataset: z.string(),
    sourceKind: z.enum(['query', 'table']).describe("`query`: the columns are those of the result of the dataset's query."),
    columns: z.array(z.object({
      name: z.string(),
      dataType: z.string(),
    })).describe('Names and types: never a value.'),
    cached: z.boolean().describe('A query dataset only: the columns were read earlier for this model version.'),
  }),
);

export const RemapElementRefSchema = component(
  'RemapElementRef',
  z.object({
    elementId: z.string().nullable(),
    key: z.string(),
  }).describe('A dependent element of the model. `elementId` is null when it has no review row yet.'),
);

export const FieldRemapResultSchema = component(
  'FieldRemapResult',
  z.object({
    modelVersion: z.number().describe('The current version on a dry run, the new one after an apply.'),
    field: z.object({
      elementId: z.string(),
      key: z.string(),
      dataset: z.string(),
      name: z.string(),
    }),
    from: z.string(),
    to: z.string(),
    typeFrom: z.string().nullable().describe('The stored type; null when the field had none.'),
    typeTo: z.string(),
    typeChange: z.enum(['unknown', 'compatible']).describe('`unknown`: the two types could not be compared, or the new one has another meaning.'),
    dependents: z.object({
      relationships: z.array(RemapElementRefSchema),
      metrics: z.array(z.object({
        elementId: z.string().nullable(),
        key: z.string(),
        rewritten: z.boolean(),
        needsEdit: z.boolean(),
      })).describe('`rewritten`: its formula names the new column. `needsEdit`: it may name the old one and was left as it is.'),
      fields: z.array(z.object({
        elementId: z.string().nullable(),
        key: z.string(),
        needsEdit: z.literal(true),
      })).describe('Computed fields that use this one (or the field itself, when another dialect of it computes something). Never rewritten.'),
      concepts: z.array(z.object({
        id: z.string(),
        ontologyId: z.string(),
        name: z.string(),
      })).describe('Empty for a caller without `ontologies:read`; the count is always given.'),
      conceptCount: z.number(),
      verifiedQueries: z.array(z.object({
        id: z.string(),
        ontologyId: z.string(),
        question: z.string(),
        unread: z.literal(true).optional(),
      })).describe('Their SQL is not changed. Empty for a caller without `ontologies:read`; the count is always given.'),
      verifiedQueryCount: z.number(),
    }),
  }),
);

export const ModelDomainsSchema = component(
  'ModelDomains',
  z.object({
    modelVersion: z.number(),
    domains: z.array(z.object({
      name: z.string(),
      description: z.string(),
      origin: z.enum(['user', 'ai', 'schema']),
      status: z.enum(['accepted', 'suggested', 'edited']),
      datasetCount: z.number(),
    })),
    unassignedCount: z.number(),
    datasets: z.array(z.object({
      name: z.string(),
      label: z.string().nullable(),
      schema: z.string().nullable(),
      description: z.string(),
      domain: z.string().nullable(),
      reason: z.string().nullable(),
    })),
  }),
);

export const ContextMeasureSchema = component(
  'ContextMeasure',
  z.object({
    characters: z.number(),
    tokensEstimate: z.number().describe('An estimate: Knecta ships no tokenizer.'),
    estimateMethod: z.literal('characters_per_4'),
    modelWindowTokens: z.number().nullable().describe('Smallest known window among the models that read the context; null when none is known.'),
    share: z.number().nullable().describe('Part of that window the context takes (over 1 when it does not fit).'),
    fitsOneCall: z.boolean().nullable().describe('Null when it cannot be said: a model whose window is not known.'),
    mode: z.enum(['whole', 'selected']).nullable().describe('`whole`: every call reads the whole context. `selected`: the calls of at least one phase read the typed text, the general sections of the files and the sections about their tables. Null when no window is known.'),
    limits: z.object({
      windowTokens: z.number().describe('Smallest window among the models that read the context; 120,000 is assumed for one that is not known.'),
      windowKnown: z.boolean().describe('False when that window is the assumed one.'),
      wholeTokens: z.number().describe('The largest context that goes whole to every call (`semanticModel.context.wholeShare`).'),
      callTokens: z.number().describe('The most one call gets of a larger context (`semanticModel.context.callShare`).'),
    }),
    perRunCalls: z.number().nullable(),
    perRunTokensEstimate: z.number().nullable().describe('Of the context, over all calls; the most it can be when calls read a part of it.'),
  }),
);

const touched = {
  everything: z.boolean().describe('A note or a section about no table in particular changed: `datasets` and `metrics` then hold every one of the model.'),
  datasets: z.array(z.string()).describe('Names, in the order of the model.'),
  metrics: z.array(z.string()).describe('Those whose formula uses one of the datasets.'),
};

export const ContextImpactSchema = component(
  'ContextImpact',
  z.object({
    changes: z.array(z.object({
      kind: z.enum(CONTEXT_CHANGE_KINDS).describe('`file_replaced`: a file with other content, or one that took the place of a file of the same name, without case.'),
      partId: z.string().nullable().describe('The stored part; null for an added one.'),
      title: z.string().describe('The file name, or the title of a note, which is mostly empty.'),
      ...touched,
    })).describe('What was added or changed, in the order of the new list, then what was removed. Another order alone is not listed.'),
    ...touched,
    unchanged: z.boolean().describe('Saving these parts would write nothing.'),
  }),
);

export const GenerationContextSchema = component(
  'GenerationContext',
  z.object({
    semanticModelId: z.string(),
    context: z.string().nullable().describe('The joined text of the parts. The AI reads it whole, or of a large one the parts each call needs.'),
    parts: z.array(ContextPartSchema),
    length: z.number(),
    createdBy: ContextUserSchema.nullable(),
    updatedBy: ContextUserSchema.nullable(),
    updatedAt: dateTime().nullable(),
    modelVersion: z.number(),
    limits: ContextLimitsSchema,
  }).describe('`GET`/`PUT /api/semantic-models/:id/context`.'),
);

export const ContextSectionSchema = component(
  'ContextSection',
  z.object({
    id: z.string(),
    partId: z.string(),
    title: z.string(),
    fileName: z.string().nullable().describe('Of a file Knecta read.'),
    kind: z.enum(['text', 'file', 'sql']),
    heading: z.string().nullable(),
    pageFrom: z.number().nullable().describe('First page, of a PDF.'),
    pageTo: z.number().nullable(),
    text: z.string(),
  }).describe('`GET /api/semantic-models/:id/context/sections/:sectionId`.'),
);

export const DraftContextSchema = component(
  'DraftContext',
  z.object({
    semanticModelId: z.string().nullable().describe('Always null: there is no model yet.'),
    draftId: z.string(),
    context: z.string().nullable().describe('The joined text of the parts, as the AI reads it.'),
    parts: z.array(ContextPartSchema.extend({
      progress: JobProgressSchema.nullable().describe('Of a file while it waits or is read, and until 24 hours after.'),
    })),
    length: z.number(),
    createdBy: ContextUserSchema.nullable().describe('The owner of the draft; null for an empty context.'),
    updatedBy: ContextUserSchema.nullable(),
    updatedAt: dateTime().nullable(),
    limits: ContextLimitsSchema,
  }).describe('`GET`/`PUT /api/semantic-models/drafts/:id/context`.'),
);

const draftFields = {
  id: z.string(),
  name: z.string().describe('Empty until the person gives one.'),
  description: z.string(),
  step: z.enum(DRAFT_STEPS).describe('The step of the wizard the person was at.'),
  connectionIds: z.array(z.string()),
  unavailableConnections: z.number().describe('Chosen connections that no longer exist or that you have no access to any more: left out, with their tables. A run from the draft answers 404 until they are taken out.'),
};
const draftTimes = {
  createdAt: dateTime(),
  updatedAt: dateTime(),
  expiresAt: dateTime().describe('When the draft is deleted, unless it is changed before.'),
};

export const DraftTableSchema = component(
  'DraftTable',
  TableReferenceSchema.extend({
    via: z.enum(SELECTED_VIA).optional().describe('How the table was added: with its whole schema, with all tables of a search, or from the tables named in the documents. Absent: picked one by one.'),
    q: z.string().optional().describe('Only with `via` `search`: the search text.'),
  }).describe('A table of a draft, with how it was added.'),
);

export const ModelDraftSchema = component(
  'ModelDraft',
  z.object({
    ...draftFields,
    selection: z.array(DraftTableSchema),
    queryHistory: z.record(z.string(), z.boolean()).describe('Whether the run reads the query history, by connection id. A connection that is absent follows its own switch; one the person cannot use is left out.'),
    ...draftTimes,
  }),
);

export const DraftDocumentTablesSchema = component(
  'DraftDocumentTables',
  z.object({
    ...pageOf(z.object({
      connectionId: z.string(),
      connectionName: z.string(),
      dbType: z.string(),
      database: z.string(),
      schema: z.string(),
      table: z.string(),
      type: z.enum(['files', 'table', 'view']),
      sections: z.number().describe('Sections of the context that name the table.'),
    })),
    partial: z.array(CatalogPartialSchema).describe('Connections of which tables may be missing, as in `GET /catalog/tables`.'),
    namesRead: z.number().describe('Names from the context that were looked up, at most 500.'),
    namesCut: z.boolean().describe('The context holds more names that look like names of tables than were looked up. Plain words of a sentence are looked up only as far as there is room, and leaving them out does not count.'),
  }).describe('The tables that the context of a draft names, those named in most sections first.'),
);

export const ModelDraftListSchema = component(
  'ModelDraftList',
  z.object({
    items: z.array(z.object({
      ...draftFields,
      tables: z.number().describe('Tables of the selection.'),
      contextParts: z.number(),
      files: z.number().describe('Of the context parts, those that are files.'),
      ...draftTimes,
    })),
    max: z.number().describe('Most drafts of one person.'),
  }),
);

export const SuggestionConflictSchema = component(
  'SuggestionConflict',
  z.object({
    kind: z.enum(['dataset', 'field', 'metric']),
    name: z.string().describe('Element key: `orders`, `orders.order_date` or `return_rate`.'),
    matchedOn: z.enum(['name', 'label', 'synonym']).describe('What of that element the suggestion equals.'),
  }).describe('Another element of the model that already uses a suggested synonym as its name, label or synonym. The web shows such a suggestion disabled.'),
);

export const TextSuggestionSchema = component(
  'TextSuggestion',
  z.object({
    text: z.string(),
    kind: z.enum(['grounded', 'creative']),
    reason: z.string(),
    conflict: SuggestionConflictSchema.optional(),
  }),
);

export const TextSuggestionsSchema = component(
  'TextSuggestions',
  z.object({
    suggestions: z.array(TextSuggestionSchema),
    contextUsed: z.enum(['model', 'override', 'none']),
    traceId: z.string().nullable().describe('The `llm_traces` row of the call.'),
  }).describe('`POST /api/semantic-models/:id/elements/:elementId/suggestions`'),
);

export const BulkSynonymItemSchema = component(
  'BulkSynonymItem',
  z.object({
    elementId: z.string(),
    dataset: z.string(),
    field: z.string(),
    suggestions: z.array(TextSuggestionSchema),
  }).describe('One field of the bulk synonym suggestions.'),
);

export const BulkSynonymSkippedSchema = component(
  'BulkSynonymSkipped',
  z.object({
    elementId: z.string().optional(),
    dataset: z.string(),
    field: z.string().optional(),
    reason: z.enum(['not_found', 'llm_error', 'llm_timeout', 'invalid_response', 'not_a_field', 'not_in_model', 'dataset_not_found']),
  }),
);

export const BulkSynonymsSchema = component(
  'BulkSynonyms',
  z.object({
    items: z.array(BulkSynonymItemSchema),
    skipped: z.array(BulkSynonymSkippedSchema),
    contextUsed: z.enum(['model', 'override', 'none']),
    traceIds: z.array(z.string().nullable()).describe('One `llm_traces` row per batch that ended (null when it could not be stored).'),
    truncated: z.boolean().describe('More fields matched than `MAX_BULK_SYNONYM_TARGETS`; the rest were left out.'),
    batches: z.number().describe('Batches (one model call each) of the request.'),
    fieldCount: z.number().describe('Fields of the request.'),
  }).describe('The bulk synonym suggestions of a job. Of one that was cancelled or cut short: the batches answered until then; the fields of the others are in neither list.'),
);

export const SynonymJobStateSchema = component(
  'SynonymJobState',
  z.object({
    jobId: z.string(),
    progress: JobProgressSchema,
  }),
);

export const SynonymJobSchema = component(
  'SynonymJob',
  z.object({
    jobId: z.string(),
    mode: z.enum(['grounded', 'creative']),
    progress: JobProgressSchema,
    result: BulkSynonymsSchema.nullable().describe('Null while the job runs, and when it ended before the fields were read'),
  }).describe('A background job of the bulk synonym suggestions.'),
);

export const ElementDraftSchema = component(
  'ElementDraft',
  z.object({
    fragment: z.record(z.unknown()).describe('An Ossie 0.1.1 fragment, ready for the form.'),
    reason: z.string(),
  }),
);

export const DroppedDraftSchema = component(
  'DroppedDraft',
  z.object({
    what: z.string().describe('An element, field or column name; never a formula or a value.'),
    reason: z.string().describe('One of `DROP_REASONS`.'),
  }).describe('Something the answer held (or the request asked for) that is not in a draft.'),
);

export const ElementDraftsSchema = component(
  'ElementDrafts',
  z.object({
    drafts: z.array(ElementDraftSchema),
    dropped: z.array(DroppedDraftSchema),
    contextUsed: z.enum(['model', 'override', 'none']),
    traceId: z.string().nullable().describe('The `llm_traces` row of the call (of the first call for a wide dataset).'),
  }),
);

export const AvailableTablesSchema = component(
  'AvailableTables',
  z.object({
    schemas: z.array(z.object({
      name: z.string(),
      inModel: z.boolean(),
    })),
    schema: z.string().nullable().describe('The schema listed; null when the database has none this login may see.'),
    ...pageOf(z.object({
      schema: z.string(),
      table: z.string(),
      type: z.enum(['TABLE', 'VIEW']),
      rowCountEstimate: z.number().optional(),
    })),
    database: z.string().describe('The database that was read (empty when the connection has none to name), and whether the source fixes it. A query over several sources names a table `<source>.<schema>.<table>`, with the database in front of the schema when the source does not fix one.'),
    databaseFixed: z.boolean(),
  }),
);

export const OSIAIContextSchema = component(
  'OSIAIContext',
  z.object({ instructions: z.string().optional(), synonyms: z.array(z.string()).optional(), examples: z.array(z.string()).optional(), sample_data: z.array(z.unknown()).optional() }).passthrough().describe('AI context can be a simple string or structured object'),
);

export const OSIDialectExpressionSchema = component(
  'OSIDialectExpression',
  z.object({
    dialect: z.enum(['ANSI_SQL', 'SNOWFLAKE', 'MDX', 'TABLEAU', 'DATABRICKS', 'MAQL']),
    expression: z.string(),
  }).describe('A dialect-specific expression'),
);

export const OSIExpressionSchema = component(
  'OSIExpression',
  z.object({
    dialects: z.array(OSIDialectExpressionSchema),
  }).describe('Expression with multi-dialect support'),
);

export const OSIDimensionSchema = component(
  'OSIDimension',
  z.object({
    is_time: z.boolean(),
  }).describe('Dimension metadata for a field'),
);

export const OSICustomExtensionSchema = component(
  'OSICustomExtension',
  z.object({
    vendor_name: z.string(),
    data: z.string(),
  }).describe('Custom extension for vendor-specific metadata'),
);

export const OSIFieldSchema = component(
  'OSIField',
  z.object({
    name: z.string(),
    expression: OSIExpressionSchema,
    dimension: OSIDimensionSchema.optional(),
    label: z.string().optional(),
    description: z.string().optional(),
    ai_context: z.union([z.string(), OSIAIContextSchema]).optional(),
    custom_extensions: z.array(OSICustomExtensionSchema).optional(),
  }).describe('A field within a dataset (column)'),
);

export const OSIDatasetSchema = component(
  'OSIDataset',
  z.object({
    name: z.string(),
    source: z.string(),
    label: z.string().optional().describe('Not an Ossie 0.1.1 key: the generator still produces it, and `prepareOssieDocument` moves it into the Knecta extension before a write. Read it with `datasetLabel()`.'),
    primary_key: z.array(z.string()).optional(),
    unique_keys: z.array(z.array(z.string())).optional(),
    description: z.string().optional(),
    ai_context: z.union([z.string(), OSIAIContextSchema]).optional(),
    fields: z.array(OSIFieldSchema).optional(),
    custom_extensions: z.array(OSICustomExtensionSchema).optional(),
  }).describe('A dataset (table or view)'),
);

export const OSIRelationshipSchema = component(
  'OSIRelationship',
  z.object({
    name: z.string(),
    from: z.string(),
    to: z.string(),
    from_columns: z.array(z.string()),
    to_columns: z.array(z.string()),
    ai_context: z.union([z.string(), OSIAIContextSchema]).optional(),
    custom_extensions: z.array(OSICustomExtensionSchema).optional(),
  }).describe('A relationship between datasets (foreign key or inferred)'),
);

export const DatasetFromTableSchema = component(
  'DatasetFromTable',
  z.object({
    fragment: OSIDatasetSchema,
    warnings: z.array(z.object({
      code: z.enum(['table_comment_unreadable', 'unique_keys_unreadable', 'foreign_keys_unreadable']),
      message: z.string(),
    })),
    relationships: z.array(z.object({
      fragment: OSIRelationshipSchema,
      source: z.literal('foreign_key'),
    })),
  }),
);

export const DatasetQueryTestCheckSchema = component(
  'DatasetQueryTestCheck',
  z.object({
    name: z.enum(['runs', 'read_only', 'tables_exist', 'column_names']),
    outcome: z.enum(['failed', 'passed', 'inconclusive', 'not_run']),
    code: z.string().optional().describe('Why, when the outcome is not `passed` or `not_run`. A code, never text of the database.'),
  }),
);

export const DatasetQueryTestProblemSchema = component(
  'DatasetQueryTestProblem',
  z.object({
    code: z.string().describe("A code of `checkDatasetQuery`, or one of the test's own (`TEST_PROBLEM_CODES`)."),
    line: z.number().optional().describe('Position in the query text, both from 1.'),
    column: z.number().optional(),
    table: z.string().optional().describe('The table reference as the query names it.'),
    columnName: z.string().optional().describe('A result column, or a column the query names.'),
    suggestion: z.string().optional().describe('The nearest name of the catalog. A name, never a value.'),
    engineCode: z.string().optional().describe("The engine's own error code (SQLSTATE or number) of a `query_failed`."),
  }),
);

export const DatasetQueryTestColumnSchema = component(
  'DatasetQueryTestColumn',
  z.object({
    name: z.string(),
    dataType: z.string(),
    fromTable: z.string().optional().describe('`database.schema.table`, only when the engine traces the column to one table the query reads.'),
    hidden: z.literal(true).optional().describe('The name matches a deny pattern: every value of the column is `"[hidden]"`.'),
  }),
);

export const DatasetQueryReadSchema = component(
  'DatasetQueryRead',
  z.object({
    sourceKey: z.string().nullable().describe('Null only when no sources were given to resolve it.'),
    database: z.string().nullable(),
    schema: z.string(),
    table: z.string(),
  }).describe('A table a query reads.'),
);

export const DatasetQueryTestInputSchema = component(
  'DatasetQueryTestInput',
  z.object({
    sourceKey: z.string(),
    table: z.string().describe('`schema.table`, with the database in front where the source covers several.'),
    rows: z.number(),
    durationMs: z.number(),
  }).describe('One table a query over several sources read.'),
);

export const DatasetQueryTestSchema = component(
  'DatasetQueryTest',
  z.object({
    status: z.enum(['failed', 'passed', 'inconclusive', 'blocked']),
    checks: z.array(DatasetQueryTestCheckSchema),
    problems: z.array(DatasetQueryTestProblemSchema),
    columns: z.array(DatasetQueryTestColumnSchema),
    reads: z.array(DatasetQueryReadSchema),
    rows: z.array(z.array(z.unknown())),
    rowCount: z.number().nullable(),
    rowCountReason: z.enum(['timeout', 'unavailable']).nullable(),
    truncated: z.boolean(),
    durationMs: z.number(),
    readOnlyLogin: z.union([z.boolean(), z.literal('unknown')]).describe('Whether the login can only read the tables of the query; `unknown` where the engine cannot tell or nothing connected.'),
    readOnlySession: z.enum(['not_checked', 'in_place', 'not_offered']).describe("The state of the engine's read-only session, as it is: never \"in place\" where the database offers none."),
    inputs: z.array(DatasetQueryTestInputSchema).optional().describe('Only for a query over several sources: what was read of each table on its own connection (counts and timings, never a value), and the time spent joining in DuckDB.'),
    joinMs: z.number().optional(),
    inputRowCap: z.number().optional().describe('Only for a query over several sources: the most rows one table may have (`dataAgent.research.intermediateRowCap`); over it nothing runs.'),
  }),
);

export const QueryDraftProblemSchema = component(
  'QueryDraftProblem',
  z.object({
    table: z.string().optional().describe('`unknown_table`: the reference as the query names it (a name, never a value).'),
    reason: z.enum(['source_missing', 'source_not_chosen', 'not_a_table', 'table_as_column', 'not_read_for_certain', 'system_catalog']).optional().describe('`unknown_table`: why the reference names no table of the model (always for a query over several sources).'),
    line: z.number().describe('Position in the query text, both from 1. `1, 1` when the problem has no place of its own.'),
    column: z.number(),
    suggestion: z.string().optional().describe('`unknown_table`: the qualified name of a table of the model with that name.'),
    code: z.string().describe('not_a_select, multiple_statements, writes_data, locks_rows, not_parsed, query_too_long, unknown_table or write_requested'),
  }),
);

export const DatasetQueryDraftSchema = component(
  'DatasetQueryDraft',
  z.object({
    sql: z.string().nullable().describe('Null when no acceptable query was produced.'),
    explanation: z.string(),
    reads: z.array(DatasetQueryReadSchema).describe('The tables the draft reads; empty without a draft.'),
    changed: z.array(z.object({
      line: z.number(),
    })).describe('Lines of `sql` that differ from `currentSql`; empty without one.'),
    problems: z.array(QueryDraftProblemSchema),
    traceId: z.string().nullable(),
  }),
);

const claimCounts = (description: string) =>
  z
    .object({
      table_use: z.number().optional(),
      join: z.number().optional(),
      filter: z.number().optional(),
      grouping: z.number().optional(),
      expression: z.number().optional(),
    })
    .describe(description);

export const EvidenceSummarySchema = component(
  'SemanticModelEvidenceSummary',
  z.object({
    semanticModelId: z.string(),
    claims: claimCounts('Stored claims by kind, over all sources. A kind without one is absent.'),
    sources: z
      .array(
        z.object({
          sourceKind: z.enum(['view', 'sql_file', 'query_history']),
          sourceKey: z.string().nullable().describe('The source of the model; null for a SQL file, which belongs to none. A query history is of a connection: the first source on it.'),
          connectionId: z.string().nullable(),
          partId: z.string().nullable().describe('The part of the generation context that holds the SQL file; else null.'),
          title: z.string().nullable().describe('The title of that part.'),
          status: z.enum(['read', 'partial', 'failed', 'skipped']),
          code: z
            .string()
            .nullable()
            .describe(
              'Why it was not read, or not all of it: `permission_denied`, `no_warehouse`, `not_supported`, `limit_reached`, `timeout`, `connection_failed`, `query_failed` or, for a query history whose settings changed during the read, `settings_changed`.',
            ),
          statementsRead: z.number(),
          statementsParsed: z.number(),
          failed: z
            .object({
              parse_failed: z.number().optional(),
              not_a_query: z.number().optional(),
              too_long: z.number().optional(),
              no_known_table: z.number().optional(),
            })
            .describe('Statements that gave no claim, by reason.'),
          claims: claimCounts('Stored claims of this source by kind.'),
          runId: z.string().nullable().describe('The run that read it; null once that run is deleted.'),
          durationMs: z.number(),
          readAt: dateTime(),
        }),
      )
      .describe('The last read of each source, newest first.'),
  }),
);
