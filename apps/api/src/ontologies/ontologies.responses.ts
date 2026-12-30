import { z } from 'zod';
import { HiddenSemanticModelSchema, ItemAccessSchema } from '../access/access.responses';
import { JobProgressSchema, JobStartedBySchema } from '../common/jobs/job-progress.responses';
import { component, dateTime, pageOf } from '../openapi/response-schema';
import { OntologyDeletionSchema } from './deletion/deletion.responses';

export const OntologyBuildStepSchema = component(
  'OntologyBuildStep',
  z.object({
    key: z.enum(['load_graph', 'embed_graph', 'seed_concepts', 'project_concepts', 'embed_concepts']),
    state: z.enum(['failed', 'running', 'skipped', 'waiting', 'done']),
    done: z.number(),
    total: z.number().describe('Nodes for load_graph, texts for embed_graph and embed_concepts, concepts for the other two'),
    errorCode: z.enum(['timeout', 'graph_out_of_memory', 'graph_unavailable', 'embedding_failed', 'invalid_model', 'interrupted', 'internal', 'TOKEN_BUDGET_EXCEEDED', 'no_embedding_provider', 'no_datasets']).nullable().describe('Why the step failed or was skipped; null otherwise.'),
  }),
);

export const OntologyRebuildReportSchema = component(
  'OntologyRebuildReport',
  z.object({
    verifiedQueries: z.object({
      checked: z.number(),
      disabled: z.array(z.string()),
      notChecked: z.array(z.string()).optional(),
    }).optional().describe('Active verified queries run again, the ids of those that no longer ran and were disabled, and of those not checked, which stay active: their SQL does not tell which of several connections they use (absent when none).'),
    concepts: z.object({
      checked: z.number(),
      gaps: z.array(z.string()),
      descriptionsBehind: z.number().optional().describe('Seeded draft concepts whose description differs from the description of their dataset or field in the semantic model; `mode: "refresh_descriptions"` of `POST /business/seed` looks at them. Absent when not counted.'),
    }).optional().describe('Business concepts checked, the names of those mapped to a table or field the semantic model lacks, and how many seeded drafts have a description behind the semantic model. A rebuild changes no concept.'),
    relationships: z.object({
      heldBack: z.number(),
    }).optional().describe('Relationships that are in the graph but join no answer until a person accepts them: their check was inconclusive. Absent when there are none; also in the report of a first build.'),
  }).describe('Result of a rebuild: counts, ids and concept names only, never a question, SQL or an error message. A part that did not run is absent.'),
);

export const OntologyBuildSchema = component(
  'OntologyBuild',
  z.object({
    kind: z.enum(['create', 'rebuild', 'retry']),
    status: z.enum(['failed', 'completed', 'partial', 'running']).describe('partial: the ontology is ready and usable, but a step after load_graph failed'),
    percent: z.number().describe('Whole number that never goes down within a build; 100 only when completed'),
    stepIndex: z.number().describe('1-based.'),
    stepCount: z.number(),
    startedAt: dateTime(),
    finishedAt: dateTime().nullable(),
    steps: z.array(OntologyBuildStepSchema),
    report: OntologyRebuildReportSchema.nullable().describe('Result of a rebuild, written when it ends; a retry keeps it. Null for a creation and while a rebuild runs'),
    updatedAt: dateTime().describe('Last progress or sign of life of the build'),
    startedBy: JobStartedBySchema.nullable().describe('Null when nobody is recorded or their name is not known'),
    canCancel: z.boolean().describe('Always false: a build cannot be cancelled'),
    canRetry: z.boolean().describe('True when the build failed or is partial and the ontology is not being deleted: POST /ontologies/{id}/build/retry, which still needs its permission'),
  }).describe('`build` in the ontology responses.'),
);

export const OntologySchema = component(
  'Ontology',
  z.object({
    nodeCount: z.number(),
    relationshipCount: z.number(),
    errorMessage: z.string().nullable(),
    sourceModelVersion: z.number().nullable().describe('Version of the semantic model that the graph was last built from; null when it was never built, or before versions were recorded.'),
    build: OntologyBuildSchema.nullable().describe('Progress and outcome of the latest build; null for an ontology built before builds were recorded'),
    deletion: OntologyDeletionSchema.nullable().describe('Progress of the deletion; null unless the status is "deleting"'),
    createdByUserId: z.string().nullable(),
    createdAt: dateTime(),
    updatedAt: dateTime(),
    benchmarkSuiteKey: z.string().nullable().optional().describe('Benchmark suite that owns the ontology'),
    access: ItemAccessSchema,
    id: z.string(),
    name: z.string(),
    description: z.string().nullable(),
    semanticModelId: z.string().nullable().optional().describe('Absent when the semantic model is hidden. Null when the ontology has business concepts only: no data, no graph and no build.'),
    semanticModel: z.union([
      z.object({ id: z.string(), name: z.string(), status: z.enum(['draft', 'generating', 'ready', 'failed']) }),
      HiddenSemanticModelSchema,
    ]).nullable().describe('Null when the ontology has business concepts only.'),
    status: z.enum(['ready', 'failed', 'creating', 'deleting']),
    dataAgentEnabled: z.boolean(),
  }),
);

export const OntologyPageSchema = component(
  'OntologyPage',
  z.object({
    ...pageOf(OntologySchema),
  }),
);

const GraphStateSchema = z
  .enum(['current', 'out_of_date', 'unknown'])
  .describe('Whether the graph is the one of the stored semantic model, told by its hash and never by a version. `unknown`: no semantic model, or no hash recorded.');

export const OntologyDataLinkSchema = component(
  'OntologyDataLink',
  z.object({
    semanticModel: z
      .union([
        z.object({ id: z.string(), name: z.string(), version: z.number(), canEdit: z.boolean().describe('You may change it: level `edit` on it and `semantic_models:write`.') }),
        HiddenSemanticModelSchema,
      ])
      .nullable()
      .describe('Null when the ontology has business concepts only.'),
    graph: GraphStateSchema,
    sources: z
      .array(z.object({ key: z.string(), connectionName: z.string().nullable(), dbType: z.string(), databaseName: z.string().nullable() }))
      .describe('The connections of the semantic model, first first. Empty when the model is hidden or there is none.'),
    tables: z
      .array(
        z.object({
          name: z.string(),
          kind: z.enum(['table', 'query']),
          sourceKey: z.string().nullable().describe('Key in `sources`; null when it cannot be told, or the model is hidden.'),
          fieldCount: z.number(),
          inGraph: z.boolean(),
        }),
      )
      .describe('The tables of the stored semantic model; when the model is hidden, those of the graph only.'),
    notInGraph: z.number().describe('Tables of the stored model that the graph does not have yet; 0 when the model is hidden.'),
    truncated: z.boolean().describe('More than 5,000 tables: only the first 5,000 are listed.'),
  }),
);

export const SemanticModelOntologiesSchema = component(
  'SemanticModelOntologies',
  z.object({
    items: z
      .array(
        z.object({
          id: z.string(),
          name: z.string(),
          status: z.enum(['ready', 'failed', 'creating', 'deleting']),
          graph: GraphStateSchema,
          canEdit: z.boolean().describe('You may change it: level `edit` on it and `ontologies:write`.'),
          dataAgentEnabled: z.boolean(),
          concepts: z
            .object({ total: z.number(), withData: z.number() })
            .describe('Entity concepts that are not calculated, and those of them whose mapping status is `mapped` or `partial`.'),
        }),
      )
      .describe('The ontologies on the model that you can reach, by name.'),
    hidden: z.number().describe('How many more use the model that you cannot reach; all of them without `ontologies:read`.'),
    tables: z
      .array(
        z.object({
          dataset: z.string(),
          concepts: z.array(z.object({ ontologyId: z.string(), name: z.string(), displayName: z.string() })),
        }),
      )
      .describe('Every dataset of the stored model, with the concepts of the reachable ontologies whose mapping reads it. Empty without `ontologies:read`.'),
  }),
);

export const GraphNodeSchema = component(
  'GraphNode',
  z.object({
    id: z.string(),
    label: z.enum(['Dataset', 'Field', 'Metric']),
    name: z.string(),
    properties: z.record(z.unknown()),
  }),
);

export const GraphEdgeSchema = component(
  'GraphEdge',
  z.object({
    id: z.string(),
    source: z.string(),
    target: z.string(),
    type: z.string(),
    properties: z.record(z.unknown()),
  }),
);

export const OntologyGraphSchema = component(
  'OntologyGraph',
  z.object({
    nodes: z.array(GraphNodeSchema),
    edges: z.array(GraphEdgeSchema),
  }),
);

export const OntologyRdfSchema = component(
  'OntologyRdf',
  z.object({
    rdf: z.string(),
    name: z.string(),
  }),
);

export const GraphSearchItemSchema = component(
  'GraphSearchItem',
  z.object({
    type: z.enum(['dataset', 'field', 'metric']),
    name: z.string(),
    label: z.string(),
    dataset: z.string().nullable().describe('The dataset itself, the dataset of a field, or null for a metric.'),
    datasets: z.array(z.string()).optional().describe('Metrics only: the datasets the metric uses.'),
  }),
);

export const GraphSearchPageSchema = component(
  'GraphSearchPage',
  z.object({
    items: z.array(GraphSearchItemSchema),
    truncated: z.boolean(),
  }),
);

export const StarterQuestionSchema = component(
  'StarterQuestion',
  z.object({
    text: z.string(),
    source: z.enum(['verified_query', 'template']),
  }),
);

export const ValueIndexStatusSchema = component(
  'ValueIndexStatus',
  z.object({
    ontologyId: z.string(),
    enabled: z.boolean(),
    state: z.enum(['running', 'idle']),
    progress: z.object({
      fieldsDone: z.number(),
      fieldsTotal: z.number(),
      startedAt: z.string(),
    }).nullable().describe('Progress of the running refresh, whose total is 0 until the fields are counted; `refresh` has the same and its outcome.'),
    refresh: JobProgressSchema.nullable().describe('The last refresh, running or ended (completed, failed or cancelled), whichever API process runs it; null when there was none. Its kind is value_refresh, with one step, index_fields, counted in fields. errorCode of a failed one: interrupted, model_source_missing or internal.'),
    lastRefreshedAt: z.string().nullable(),
    fieldsIndexed: z.number(),
    fieldsSkipped: z.number(),
    valuesStored: z.number(),
    fields: z.array(z.object({
      dataset: z.string(),
      field: z.string(),
      indexed: z.boolean(),
      distinctCount: z.number().nullable(),
      reasonSkipped: z.string().nullable(),
      refreshedAt: z.string(),
      hasRange: z.boolean().describe('True when the earliest and latest date of a time field are stored; never the dates.'),
      rangeRefreshedAt: z.string().nullable(),
    })).describe("The last refresh's outcome per field."),
  }).describe("`GET /api/ontologies/:id/values`: the index's state, never its values."),
);

export const GraphOverviewSchema = component(
  'GraphOverview',
  z.object({
    ontologyId: z.string(),
    datasets: z.array(z.object({
      name: z.string(),
      label: z.string(),
      fieldCount: z.number(),
      sourceKey: z.string().optional(),
    })).describe('`sourceKey`: the source of the model the dataset is in; absent when unknown or until a rebuild.'),
    relationships: z.array(z.object({
      name: z.string(),
      from: z.number(),
      to: z.number(),
      crossSource: z.literal(true).optional(),
    })).describe('`from` and `to` are indices into `datasets`.'),
    metrics: z.array(z.object({
      name: z.string(),
      label: z.string(),
      datasets: z.array(z.number()),
    })).describe("`datasets` are indices into the overview's `datasets`, in model order."),
    totals: z.object({
      datasets: z.number(),
      fields: z.number(),
      relationships: z.number(),
      metrics: z.number(),
    }),
    truncated: z.boolean(),
  }),
);

export const GraphDatasetDetailSchema = component(
  'GraphDatasetDetail',
  z.object({
    dataset: GraphNodeSchema,
    fields: z.array(GraphNodeSchema),
    relationships: z.array(GraphEdgeSchema).describe('RELATES_TO edges in both directions.'),
    related: z.array(GraphNodeSchema).describe('The datasets at the other end of `relationships`, without their `yaml`.'),
    metrics: z.array(GraphNodeSchema),
    metricEdges: z.array(GraphEdgeSchema),
    truncated: z.boolean(),
  }),
);
