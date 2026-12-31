import { z } from 'zod';
import { JobProgressSchema } from '../common/jobs/job-progress.responses';
import { component, dateTime, pageOf } from '../openapi/response-schema';

export const SuiteInstallStatusSchema = component(
  'SuiteInstallStatus',
  z.object({
    key: z.string(),
    status: z.enum(['ready', 'failed', 'installing', 'restoring', 'reloading', 'uninstalling']),
    progress: JobProgressSchema.nullable().describe('The steps of the latest operation on the suite; null when none was recorded.'),
    install: z.object({
      id: z.string(),
      status: z.enum(['ready', 'failed', 'installing', 'restoring', 'reloading', 'uninstalling']),
      suiteVersion: z.string(),
      connectionId: z.string().nullable(),
      semanticModelId: z.string().nullable(),
      ontologyId: z.string().nullable(),
      databaseName: z.string().nullable(),
      dataFingerprint: z.string().nullable(),
      factoryModelHash: z.string().nullable(),
      factoryExamplesHash: z.string().nullable(),
      errorMessage: z.string().nullable(),
      adminSql: z.string().nullable(),
      retryable: z.boolean(),
      installedAt: dateTime().nullable(),
      restoredAt: dateTime().nullable(),
      updatedAt: dateTime(),
      generated: z.object({
        status: z.enum(['generating', 'ready', 'failed', 'none', 'uninstalling']),
        semanticModelId: z.string().nullable(),
        ontologyId: z.string().nullable(),
        generatedAt: dateTime().nullable(),
        errorMessage: z.string().nullable(),
      }),
    }),
  }),
);

export const PackCountsSchema = component(
  'PackCounts',
  z.object({
    questions: z.number(),
    categories: z.number(),
    verifiedQueries: z.number(),
    valuePhrases: z.number(),
    tables: z.number(),
    rows: z.number(),
    datasets: z.number(),
    relationships: z.number(),
    metrics: z.number(),
  }),
);

export const PackChangelogEntrySchema = component(
  'PackChangelogEntry',
  z.object({
    version: z.number(),
    date: z.string(),
    changes: z.string(),
  }),
);

export const OntologySuiteSchema = component(
  'OntologySuite',
  z.object({
    key: z.string(),
    kind: z.literal('ontology'),
    ontologyId: z.string(),
    title: z.string(),
    description: z.string(),
    version: z.string().describe('Hash of all active verified queries now (a run of a subset has its own version).'),
    category: z.literal('verified'),
    verifiedQueries: z.number(),
    minVerifiedQueries: z.number(),
    available: z.boolean(),
    state: z.enum(['available', 'too_few_verified_queries', 'ontology_out_of_date']),
    dataAgentEnabled: z.boolean().describe('Available in the Data Agent; a switched-off ontology can still be benchmarked.'),
  }).describe('One ontology in `GET /api/benchmarks/suites` (kind `ontology`).'),
);

export const BenchmarkSuiteSchema = component(
  'BenchmarkSuite',
  z.union([z.object({
    install: z.object({
      id: z.string(),
      status: z.enum(['ready', 'failed', 'installing', 'restoring', 'reloading', 'uninstalling']),
      suiteVersion: z.string(),
      connectionId: z.string().nullable(),
      semanticModelId: z.string().nullable(),
      ontologyId: z.string().nullable(),
      databaseName: z.string().nullable(),
      dataFingerprint: z.string().nullable(),
      factoryModelHash: z.string().nullable(),
      factoryExamplesHash: z.string().nullable(),
      errorMessage: z.string().nullable(),
      adminSql: z.string().nullable(),
      retryable: z.boolean(),
      installedAt: dateTime().nullable(),
      restoredAt: dateTime().nullable(),
      updatedAt: dateTime(),
      generated: z.object({
        status: z.enum(['generating', 'ready', 'failed', 'none', 'uninstalling']),
        semanticModelId: z.string().nullable(),
        ontologyId: z.string().nullable(),
        generatedAt: dateTime().nullable(),
        errorMessage: z.string().nullable(),
      }),
    }).nullable(),
    progress: JobProgressSchema.nullable().describe('The steps of the latest operation on the suite; null when none was recorded.'),
    state: z.enum(['ready', 'failed', 'installing', 'restoring', 'reloading', 'uninstalling', 'factory', 'modified', 'not_installed']),
    key: z.string(),
    version: z.number(),
    title: z.string(),
    description: z.string(),
    kind: z.enum(['public', 'built_in']).describe('`public` for a downloaded public pack.'),
    counts: PackCountsSchema,
    changelog: z.array(PackChangelogEntrySchema),
  }), OntologySuiteSchema]),
);

export const PublicPackSuiteInfoSchema = component(
  'PublicPackSuiteInfo',
  z.object({
    gradingRule: z.enum(['knecta', 'bird_ex', 'livesqlbench_soft_ex']).describe("The `rows` check's rule (`grading/pack-rules.ts`)."),
    hintsAvailable: z.boolean().describe('The pack ships per-question hints (`BenchmarkQuestion.hint`).'),
    publisher: z.string(),
    homepage: z.string(),
    licence: z.string(),
    sourceQuestions: z.number().describe('Questions in the pack, before exclusions and sampling.'),
    sampleSize: z.number().nullable().describe('Size of the stratified sample installed; null for all questions.'),
  }).describe('What a registered public pack carries.'),
);

export const BenchmarkSuiteDetailSchema = component(
  'BenchmarkSuiteDetail',
  z.object({
    key: z.string(),
    version: z.number(),
    title: z.string(),
    description: z.string(),
    kind: z.enum(['public', 'built_in']),
    publicPack: PublicPackSuiteInfoSchema.nullable().describe('Source, licence, grading rule and sample of a downloaded public pack.'),
    sources: z.array(z.object({
      key: z.string(),
      title: z.string(),
      tables: z.number(),
      databaseName: z.string().nullable(),
    })).nullable().describe('The connections of a suite whose model reads several; null for a suite of one.'),
    counts: PackCountsSchema,
    categories: z.object({
      information: z.number(),
      research: z.number(),
      metric: z.number(),
      time: z.number(),
      cannot_answer: z.number(),
      single_table: z.number(),
      join_2: z.number(),
      join_3_4: z.number(),
      join_5: z.number(),
      bridge: z.number(),
      filter_literal: z.number(),
      fan_out: z.number(),
      ambiguous_join: z.number(),
      follow_up: z.number(),
      follow_up_chain: z.number(),
      empty_result: z.number(),
      difficulty_simple: z.number(),
      difficulty_moderate: z.number(),
      difficulty_challenging: z.number(),
    }),
    changelog: z.array(PackChangelogEntrySchema),
    progress: JobProgressSchema.nullable().describe('The steps of the latest operation on the suite; null when none was recorded.'),
    state: z.enum(['ready', 'failed', 'installing', 'restoring', 'reloading', 'uninstalling', 'factory', 'modified', 'not_installed']),
    install: z.object({
      id: z.string(),
      status: z.enum(['ready', 'failed', 'installing', 'restoring', 'reloading', 'uninstalling']),
      suiteVersion: z.string(),
      connectionId: z.string().nullable(),
      semanticModelId: z.string().nullable(),
      ontologyId: z.string().nullable(),
      databaseName: z.string().nullable(),
      dataFingerprint: z.string().nullable(),
      factoryModelHash: z.string().nullable(),
      factoryExamplesHash: z.string().nullable(),
      errorMessage: z.string().nullable(),
      adminSql: z.string().nullable(),
      retryable: z.boolean(),
      installedAt: dateTime().nullable(),
      restoredAt: dateTime().nullable(),
      updatedAt: dateTime(),
      generated: z.object({
        status: z.enum(['generating', 'ready', 'failed', 'none', 'uninstalling']),
        semanticModelId: z.string().nullable(),
        ontologyId: z.string().nullable(),
        generatedAt: dateTime().nullable(),
        errorMessage: z.string().nullable(),
      }),
    }).nullable(),
    versionMismatch: z.boolean(),
    semantics: z.object({
      state: z.enum(['factory', 'modified']),
      factoryModelHash: z.string().nullable(),
      currentModelHash: z.string(),
      factoryExamplesHash: z.string().nullable(),
      currentExamplesHash: z.string(),
      changeCount: z.number(),
    }).nullable(),
    ontology: z.object({
      id: z.string(),
      name: z.string(),
      status: z.enum(['ready', 'failed', 'creating', 'deleting']),
      dataAgentEnabled: z.boolean(),
      outOfDate: z.enum(['model_changed', 'build_not_recorded']).nullable(),
      builtAt: dateTime(),
    }).nullable(),
    valueIndex: z.object({
      enabled: z.boolean(),
      state: z.enum(['running', 'idle']),
      lastRefreshedAt: z.string().nullable(),
      fieldsIndexed: z.number(),
      fieldsSkipped: z.number(),
      valuesStored: z.number(),
    }).nullable(),
    layers: z.object({
      data: z.object({
        editable: z.boolean(),
        databaseName: z.string().nullable(),
        dataFingerprint: z.string().nullable(),
      }),
      semanticModel: z.object({
        editable: z.boolean(),
        id: z.string().nullable(),
      }),
      ontology: z.object({
        editable: z.boolean(),
        id: z.string().nullable(),
      }),
      questions: z.object({
        editable: z.boolean(),
        count: z.number(),
      }),
    }),
  }),
);

export const SuiteChangeSchema = component(
  'SuiteChange',
  z.object({
    kind: z.enum(['model', 'dataset', 'field', 'relationship', 'metric', 'verified_example']),
    name: z.string().describe("Element name: `dataset`, `dataset.field`, relationship or metric name, or the example's question."),
    change: z.enum(['added', 'removed', 'changed']),
    factory: z.unknown().describe('Null when the element is not in the factory semantics.'),
    current: z.unknown().describe('Null when the element was removed.'),
  }),
);

export const SuiteChangesSchema = component(
  'SuiteChanges',
  z.object({
    key: z.string(),
    state: z.enum(['factory', 'modified']),
    ontologyOutOfDate: z.boolean(),
    ontologyOutOfDateReason: z.enum(['model_changed', 'build_not_recorded']).nullable(),
    changes: z.array(SuiteChangeSchema),
  }),
);

export const SuiteQuestionsSchema = component(
  'SuiteQuestions',
  z.object({
    key: z.string(),
    version: z.number(),
    categories: z.object({
      information: z.number(),
      research: z.number(),
      metric: z.number(),
      time: z.number(),
      cannot_answer: z.number(),
      single_table: z.number(),
      join_2: z.number(),
      join_3_4: z.number(),
      join_5: z.number(),
      bridge: z.number(),
      filter_literal: z.number(),
      fan_out: z.number(),
      ambiguous_join: z.number(),
      follow_up: z.number(),
      follow_up_chain: z.number(),
      empty_result: z.number(),
      difficulty_simple: z.number(),
      difficulty_moderate: z.number(),
      difficulty_challenging: z.number(),
    }),
    total: z.number(),
    questions: z.array(z.object({
      expectFindings: z.number().nullable().optional(),
      concepts: z.array(z.string()).optional(),
      unansweredConcepts: z.array(z.string()).optional(),
      id: z.string(),
      question: z.string(),
      category: z.enum(['information', 'research', 'metric', 'time', 'cannot_answer', 'single_table', 'join_2', 'join_3_4', 'join_5', 'bridge', 'filter_literal', 'fan_out', 'ambiguous_join', 'follow_up', 'follow_up_chain', 'empty_result', 'difficulty_simple', 'difficulty_moderate', 'difficulty_challenging']),
      referenceSql: z.string().nullable(),
      expect: z.enum(['information', 'partial', 'clarification', 'cannot_answer']).nullable(),
      followUpOf: z.string().nullable(),
      orderMatters: z.boolean(),
      tolerance: z.number().nullable(),
    })),
  }),
);

export const ElementScoreSchema = component(
  'ElementScore',
  z.object({
    gold: z.number().describe('Elements in the gold model.'),
    generated: z.number().describe('Elements in the generated model.'),
    matched: z.number(),
    precision: z.number().nullable().describe('Matched / generated; null when the generated model has none (and gold has some).'),
    recall: z.number().nullable().describe('Matched / gold; null when the gold model has none (and generated has some).'),
    f1: z.number().nullable(),
    missed: z.array(z.string()).describe('Gold elements the generated model lacks.'),
    extra: z.array(z.string()).describe('Generated elements gold does not have.'),
  }),
);

export const MetricScoreSchema = component(
  'MetricScore',
  z.object({
    status: z.enum(['inconclusive', 'scored']),
    reason: z.string().optional().describe('Why the metrics could not be scored (a gold metric did not evaluate).'),
    unevaluated: z.array(z.object({
      side: z.enum(['generated', 'gold']),
      name: z.string(),
      reason: z.string(),
    })).describe('Generated (or gold) metrics that could not be evaluated, with the reason.'),
    pairs: z.array(z.object({
      gold: z.string(),
      generated: z.string(),
    })).describe('Matched pairs: gold metric name → generated metric name.'),
    basis: z.enum(['value', 'structural']).optional().describe('How metrics were compared. `value`: each evaluated once on the suite data; `structural`: no runner, the normalised expressions compared. Absent on scores stored by an older version (they were all by value).'),
    matchedViaDefaultAggregation: z.array(z.object({
      gold: z.string(),
      field: z.string(),
      aggregation: z.string(),
    })).optional().describe("Gold plain single-column aggregates matched by the generated field's default aggregation (`gold metric → table.column:aggregation`). Counted in `matched`, recall and F1, not in precision."),
    gold: z.number().describe('Elements in the gold model.'),
    generated: z.number().describe('Elements in the generated model.'),
    matched: z.number(),
    precision: z.number().nullable().describe('Matched / generated; null when the generated model has none (and gold has some).'),
    recall: z.number().nullable().describe('Matched / gold; null when the gold model has none (and generated has some).'),
    f1: z.number().nullable(),
    missed: z.array(z.string()).describe('Gold elements the generated model lacks.'),
    extra: z.array(z.string()).describe('Generated elements gold does not have.'),
  }),
);

export const DatatypeScoreSchema = component(
  'DatatypeScore',
  z.object({
    status: z.enum(['inconclusive', 'scored']),
    reason: z.string().optional(),
    reference: z.enum(['schema', 'none', 'gold']).describe('Where the reference types came from.'),
    compared: z.number().describe('Generated fields that have a reference type.'),
    correct: z.number().describe('Of those, fields whose recorded type is in the reference type family.'),
    accuracy: z.number().nullable().describe('Correct / compared; null when inconclusive or nothing compared.'),
    mismatches: z.array(z.string()).describe('`table.column: generated → reference` (type names only), at most 50.'),
    missingType: z.array(z.string()).describe('Fields with a reference type but no recorded type, at most 50.'),
    unreferenced: z.number().describe('Generated fields with no reference type (not in the accuracy).'),
  }).describe('Datatype accuracy against the reference column types.'),
);

export const RejectedProposalsScoreSchema = component(
  'RejectedProposalsScore',
  z.object({
    total: z.number().nullable().describe('Null when no element rows were available (a model stored by an older version, or not asked).'),
    byKind: z.record(z.record(z.number())),
  }).describe('Rejected proposals (element rows outside the document) by kind and reason code.'),
);

export const SemanticModelScoreSchema = component(
  'SemanticModelScore',
  z.object({
    relationships: ElementScoreSchema,
    primaryKeys: ElementScoreSchema,
    metrics: MetricScoreSchema,
    uniqueKeys: ElementScoreSchema.optional(),
    timeDimensions: ElementScoreSchema.optional(),
    datatypes: DatatypeScoreSchema.optional(),
    rejected: RejectedProposalsScoreSchema.optional(),
  }),
);

export const GeneratedSemanticsSchema = component(
  'GeneratedSemantics',
  z.object({
    key: z.string(),
    status: z.enum(['generating', 'ready', 'failed', 'none', 'uninstalling']),
    progress: JobProgressSchema.nullable().describe('The steps of the latest generation or removal of the variant; null when none was recorded.'),
    semanticModelId: z.string().nullable(),
    ontology: z.object({
      id: z.string(),
      status: z.enum(['ready', 'failed', 'creating', 'deleting']),
      dataAgentEnabled: z.boolean(),
      builtAt: dateTime(),
    }).nullable(),
    run: z.object({
      id: z.string(),
      status: z.enum(['pending', 'failed', 'planning', 'executing', 'completed', 'cancelled']),
      llmProvider: z.string().nullable(),
      promptTokens: z.number().nullable(),
      completionTokens: z.number().nullable(),
      totalTokens: z.number().nullable(),
      llmCalls: z.number().nullable(),
      llmModel: z.string().nullable(),
      startedAt: dateTime().nullable(),
      completedAt: dateTime().nullable(),
    }).nullable(),
    generatedAt: dateTime().nullable(),
    errorMessage: z.string().nullable(),
    stale: z.boolean().describe('The settings the variant was generated with differ from the current ones: regenerate to use it.'),
    cacheKey: z.string().nullable(),
    currentCacheKey: z.string().nullable(),
    settings: z.object({
      suiteVersion: z.string(),
      dataFingerprint: z.string().nullable(),
      provider: z.string(),
      model: z.string(),
    }).nullable(),
    usage: z.object({
      promptTokens: z.number(),
      completionTokens: z.number(),
      totalTokens: z.number(),
      llmCalls: z.number(),
    }).nullable(),
    cost: z.object({
      usd: z.number(),
      known: z.boolean(),
      unpricedModels: z.array(z.string()),
    }).nullable(),
    score: SemanticModelScoreSchema.nullable(),
  }),
);

export const GeneratedSemanticsStartedSchema = component(
  'GeneratedSemanticsStarted',
  z.object({
    reused: z.boolean(),
    key: z.string(),
    status: z.enum(['generating', 'ready', 'failed', 'none', 'uninstalling']),
    progress: JobProgressSchema.nullable().describe('The steps of the latest generation or removal of the variant; null when none was recorded.'),
    semanticModelId: z.string().nullable(),
    ontology: z.object({
      id: z.string(),
      status: z.enum(['ready', 'failed', 'creating', 'deleting']),
      dataAgentEnabled: z.boolean(),
      builtAt: dateTime(),
    }).nullable(),
    run: z.object({
      id: z.string(),
      status: z.enum(['pending', 'failed', 'planning', 'executing', 'completed', 'cancelled']),
      llmProvider: z.string().nullable(),
      promptTokens: z.number().nullable(),
      completionTokens: z.number().nullable(),
      totalTokens: z.number().nullable(),
      llmCalls: z.number().nullable(),
      llmModel: z.string().nullable(),
      startedAt: dateTime().nullable(),
      completedAt: dateTime().nullable(),
    }).nullable(),
    generatedAt: dateTime().nullable(),
    errorMessage: z.string().nullable(),
    stale: z.boolean().describe('The settings the variant was generated with differ from the current ones: regenerate to use it.'),
    cacheKey: z.string().nullable(),
    currentCacheKey: z.string().nullable(),
    settings: z.object({
      suiteVersion: z.string(),
      dataFingerprint: z.string().nullable(),
      provider: z.string(),
      model: z.string(),
    }).nullable(),
    usage: z.object({
      promptTokens: z.number(),
      completionTokens: z.number(),
      totalTokens: z.number(),
      llmCalls: z.number(),
    }).nullable(),
    cost: z.object({
      usd: z.number(),
      known: z.boolean(),
      unpricedModels: z.array(z.string()),
    }).nullable(),
    score: SemanticModelScoreSchema.nullable(),
  }),
);

export const BenchmarkCheckRunSchema = component(
  'BenchmarkCheckRun',
  z.object({
    id: z.string(),
    suiteKey: z.string(),
    suiteVersion: z.string(),
    semanticsFingerprint: z.string().nullable(),
    status: z.enum(['failed', 'completed', 'running']),
    commit: z.string().nullable(),
    startedAt: dateTime(),
    completedAt: dateTime().nullable(),
    progress: JobProgressSchema.nullable().describe('The steps of the run, one per check; null for a run from before steps were recorded.'),
    results: z.object({
      checks: z.array(z.object({
        name: z.string(),
        passed: z.number(),
        outcome: z.enum(['failed', 'passed', 'inconclusive', 'skipped']),
        total: z.number(),
        perQuestion: z.array(z.object({
          outcome: z.enum(['failed', 'passed', 'inconclusive', 'skipped']),
          questionId: z.string(),
          data: z.record(z.unknown()).optional().describe('Structured detail: table names, edge keys, counts, timings.'),
          detail: z.string().optional(),
        })),
        metrics: z.record(z.number().nullable()).optional().describe('Check-level figures, e.g. `meanRecall`, `strictRecall`, `precision`.'),
        durationMs: z.number().optional(),
        reason: z.string().optional(),
      })),
      error: z.string().optional().describe('Why the whole run failed (an unexpected error or an API restart).'),
      durationMs: z.number().optional(),
      ontologyId: z.string().nullable().optional().describe('Ontology the checks ran on (null when the suite is not installed).'),
    }).nullable(),
  }),
);

export const BenchmarkArmSchema = component(
  'BenchmarkArm',
  z.object({
    ref: z.string(),
    label: z.string(),
    provider: z.string(),
    model: z.string().nullable().describe("The arm's model; else the provider model of the settings snapshot; null when neither names one."),
    modelId: z.string().nullable().describe('The registered model of the arm; null for an arm that names provider and model itself. `provider` and `model` are then its provider type and its name at the provider.'),
    modelName: z.string().nullable().describe('Its display name when the benchmark started.'),
    mode: z.enum(['ontology', 'schema_only']),
    semantics: z.enum(['generated', 'gold']).nullable().describe('Semantics of an ontology arm: gold unless set; null for schema-only.'),
    agentMode: z.literal('deep_research').optional().describe('Present only for a deep_research arm; absent means standard.'),
    trialTimeoutSeconds: z.number().optional().describe('The effective per-trial timeout of a deep_research arm, when recorded at start.'),
  }),
);

export const BenchmarkListItemSchema = component(
  'BenchmarkListItem',
  z.object({
    id: z.string(),
    name: z.string(),
    status: z.string(),
    suiteKey: z.string(),
    suiteVersion: z.string(),
    semanticsState: z.string().nullable(),
    arms: z.array(BenchmarkArmSchema),
    progress: z.object({
      total: z.number(),
      done: z.number(),
      byVerdict: z.object({
        pass: z.number(),
        fail: z.number(),
        error: z.number(),
        skipped: z.number(),
      }),
    }),
    budgetUsd: z.number().nullable(),
    spentUsd: z.number().nullable().describe('Null: unknown, since trials ran and no model of theirs has a price. With `costKnown` false, a lower bound.'),
    costKnown: z.boolean(),
    topArm: z.object({
      ref: z.string(),
      label: z.string(),
      accuracy: z.number().nullable(),
      interval: z.array(z.number()).length(2).nullable(),
      provisional: z.boolean(),
    }).nullable(),
    headlineWithheld: z.boolean(),
    headlineWithheldReason: z.string().nullable(),
    ontologyLift: z.object({
      points: z.number(),
    }).nullable(),
    startedAt: z.string().nullable(),
    completedAt: z.string().nullable(),
    createdAt: z.string(),
  }),
);

export const BenchmarkPageSchema = component(
  'BenchmarkPage',
  z.object({
    ...pageOf(BenchmarkListItemSchema),
  }),
);

export const BenchmarkTrialSchema = component(
  'BenchmarkTrial',
  z.object({
    id: z.string(),
    benchmarkId: z.string(),
    questionId: z.string(),
    category: z.string(),
    armRef: z.string(),
    armLabel: z.string(),
    armMode: z.enum(['ontology', 'schema_only']),
    trialIndex: z.number(),
    slot: z.number(),
    status: z.string(),
    verdict: z.string().nullable(),
    failureReason: z.string().nullable(),
    expectedOutcome: z.string().nullable(),
    outcome: z.string().nullable(),
    durationMs: z.number().nullable(),
    llmCalls: z.number().nullable(),
    costUsd: z.number().nullable(),
    costKnown: z.boolean(),
    startedAt: z.string().nullable(),
    completedAt: z.string().nullable(),
  }),
);

export const BenchmarkTrialPageSchema = component(
  'BenchmarkTrialPage',
  z.object({
    ...pageOf(BenchmarkTrialSchema),
  }),
);

export const TrialGroundingDatasetSchema = component(
  'TrialGroundingDataset',
  z.object({
    name: z.string(),
    needed: z.boolean().describe('One of the tables the reference SQL reads (false when `neededKnown` is false).'),
  }),
);

export const TrialGroundingJoinSchema = component(
  'TrialGroundingJoin',
  z.object({
    from: z.string().describe('Many side.'),
    to: z.string().describe('One side.'),
    relationship: z.string().describe('Declared relationship name.'),
  }),
);

export const TrialGroundingSchema = component(
  'TrialGrounding',
  z.object({
    datasets: z.array(TrialGroundingDatasetSchema).describe('Datasets of the context pack, in pack order.'),
    neededKnown: z.boolean().describe('False when the question has no reference SQL, so no dataset can be marked as needed.'),
    joinPath: z.array(TrialGroundingJoinSchema).nullable().describe("Joins the resolver returned, across the plan's steps (de-duplicated, in step order); `[]` when every step reads one dataset; null when no join plan was recorded."),
  }),
);

export const BenchmarkTrialDetailSchema = component(
  'BenchmarkTrialDetail',
  z.object({
    checks: z.array(z.object({
      name: z.string(),
      pass: z.boolean(),
      detail: z.string().nullable().optional(),
    })),
    finalSql: z.string().nullable(),
    resultSummary: z.object({
      research: z.object({
        findings: z.number(),
        subQuestions: z.number().nullable(),
        queries: z.number().nullable(),
        stoppedBy: z.string().nullable(),
        answeredFindings: z.number(),
        unanswered: z.number(),
      }).optional().describe('Figures of a Deep research answer (absent for a Standard answer).'),
      expectedRowCount: z.number().nullable().optional(),
      actualRowCount: z.number().nullable().optional(),
      mismatchKind: z.string().nullable().optional(),
    }).nullable().describe('Row counts and the kind of mismatch: never a row.'),
    metrics: z.object({
      durationMs: z.number().nullable(),
      timeToFirstTextMs: z.number().nullable(),
      llmCalls: z.number().nullable(),
      promptTokens: z.number().nullable(),
      completionTokens: z.number().nullable(),
      costUsd: z.number().nullable(),
      costKnown: z.boolean(),
      phaseDurationsMs: z.unknown().nullable(),
      revisionsUsed: z.number().nullable(),
      retrievalRecall: z.number().nullable(),
      guards: z.unknown().nullable(),
      caveatCount: z.number().nullable(),
      fallbackOccurred: z.boolean(),
      models: z.unknown().nullable(),
    }),
    question: z.object({
      expectFindings: z.number().nullable().optional(),
      unansweredConcepts: z.array(z.string()).optional(),
      text: z.string(),
      referenceSql: z.string().nullable(),
      expect: z.string(),
      followUpOf: z.string().nullable(),
      orderMatters: z.boolean(),
    }).nullable(),
    siblings: z.array(z.object({
      id: z.string(),
      armRef: z.string(),
      armLabel: z.string(),
      trialIndex: z.number(),
      status: z.string(),
      verdict: z.string().nullable(),
      failureReason: z.string().nullable(),
    })).describe('The same question across arms and attempts (ids and outcomes only).'),
    grounding: TrialGroundingSchema.nullable().describe("Context-pack datasets (needed ones marked from the reference SQL) and the resolver's join path: names only, never a value. Null when not recorded."),
    traceAvailable: z.boolean().describe('A chat and message were recorded for this trial.'),
    trace: z.object({
      chatId: z.string(),
      messageId: z.string(),
    }).nullable().describe('The chat and message of the full LLM trace: only for a caller who also has `data_agent:read`.'),
    id: z.string(),
    benchmarkId: z.string(),
    questionId: z.string(),
    category: z.string(),
    armRef: z.string(),
    armLabel: z.string(),
    armMode: z.enum(['ontology', 'schema_only']),
    trialIndex: z.number(),
    slot: z.number(),
    status: z.string(),
    verdict: z.string().nullable(),
    failureReason: z.string().nullable(),
    expectedOutcome: z.string().nullable(),
    outcome: z.string().nullable(),
    durationMs: z.number().nullable(),
    llmCalls: z.number().nullable(),
    costUsd: z.number().nullable(),
    costKnown: z.boolean(),
    startedAt: z.string().nullable(),
    completedAt: z.string().nullable(),
  }),
);

export const ScorecardArmSchema = component(
  'ScorecardArm',
  z.object({
    guards: z.unknown().nullable(),
    mode: z.enum(['ontology', 'schema_only']),
    skipped: z.number(),
    ref: z.string(),
    label: z.string(),
    categories: z.array(z.object({
      guards: z.unknown().nullable(),
      skipped: z.number(),
      trials: z.number().describe('Trial rows in the group, whatever their status.'),
      category: z.string(),
      questions: z.number().describe('Questions with at least one trial row.'),
      errors: z.number(),
      accuracy: z.object({
        judged: z.number().describe('Passes + fails. Only these two verdicts are in rate denominators.'),
        passes: z.number(),
        fails: z.number(),
        rate: z.number().nullable().describe('Passes / judged; null with no judged trial.'),
        interval: z.object({
          low: z.number(),
          high: z.number(),
        }).nullable().describe('Wilson 95% interval; null with no judged trial.'),
      }),
      allTrialsPass: z.object({
        questions: z.number().describe('Questions whose k trials were all judged and all passed.'),
        of: z.number(),
        share: z.number().nullable(),
      }),
      reliabilityScore: z.number().nullable().describe('Mean over judged trials: +1 pass, 0 abstained on an answerable question, -1 otherwise.'),
      cost: z.object({
        totalUsd: z.number().nullable().describe('Sum over every trial with a cost (pass, fail, error, skipped); null when the cost of none is known.'),
        medianPerTrialUsd: z.number().nullable(),
        perCorrectUsd: z.number().nullable().describe('totalUsd / passes; null with no pass, or without a known cost.'),
        atLeast: z.boolean().describe('A price was unknown (or a trial that ran has no cost): every figure is a lower bound.'),
      }),
      latency: z.object({
        medianMs: z.number().nullable(),
        p90Ms: z.number().nullable(),
        medianTimeToFirstTextMs: z.number().nullable(),
      }),
      medianLlmCalls: z.number().nullable(),
      meanRetrievalRecall: z.number().nullable().describe('Mean context-pack recall; null when no judged trial recorded one (a schema_only arm).'),
      failureReasons: z.array(z.object({
        reason: z.string(),
        count: z.number(),
      })).describe('Reasons of `fail` verdicts, most frequent first.'),
      errorReasons: z.array(z.object({
        reason: z.string(),
        count: z.number(),
      })).describe('Reasons of `error` verdicts, most frequent first (health, not accuracy).'),
      research: z.object({
        trials: z.number(),
        stoppedBy: z.array(z.object({
          reason: z.string(),
          count: z.number(),
        })).describe('Why the runs stopped (`ResearchReport.stoppedBy`), most frequent first.'),
        medianSubQuestions: z.number().nullable(),
        medianQueries: z.number().nullable(),
      }).optional().describe('Deep research figures of the judged trials that carry a research report; absent when none does (every Standard and schema-only group).'),
    })),
    trials: z.number().describe('Trial rows in the group, whatever their status.'),
    questions: z.number().describe('Questions with at least one trial row.'),
    errors: z.number(),
    accuracy: z.object({
      judged: z.number().describe('Passes + fails. Only these two verdicts are in rate denominators.'),
      passes: z.number(),
      fails: z.number(),
      rate: z.number().nullable().describe('Passes / judged; null with no judged trial.'),
      interval: z.object({
        low: z.number(),
        high: z.number(),
      }).nullable().describe('Wilson 95% interval; null with no judged trial.'),
    }),
    allTrialsPass: z.object({
      questions: z.number().describe('Questions whose k trials were all judged and all passed.'),
      of: z.number(),
      share: z.number().nullable(),
    }),
    reliabilityScore: z.number().nullable().describe('Mean over judged trials: +1 pass, 0 abstained on an answerable question, -1 otherwise.'),
    cost: z.object({
      totalUsd: z.number().nullable().describe('Sum over every trial with a cost (pass, fail, error, skipped); null when the cost of none is known.'),
      medianPerTrialUsd: z.number().nullable(),
      perCorrectUsd: z.number().nullable().describe('totalUsd / passes; null with no pass, or without a known cost.'),
      atLeast: z.boolean().describe('A price was unknown (or a trial that ran has no cost): every figure is a lower bound.'),
    }),
    latency: z.object({
      medianMs: z.number().nullable(),
      p90Ms: z.number().nullable(),
      medianTimeToFirstTextMs: z.number().nullable(),
    }),
    medianLlmCalls: z.number().nullable(),
    meanRetrievalRecall: z.number().nullable().describe('Mean context-pack recall; null when no judged trial recorded one (a schema_only arm).'),
    failureReasons: z.array(z.object({
      reason: z.string(),
      count: z.number(),
    })).describe('Reasons of `fail` verdicts, most frequent first.'),
    errorReasons: z.array(z.object({
      reason: z.string(),
      count: z.number(),
    })).describe('Reasons of `error` verdicts, most frequent first (health, not accuracy).'),
    control: z.boolean().describe('A schema_only arm, labelled "Control".'),
    ranking: z.object({
      rank: z.number(),
      tied: z.boolean().describe("The interval overlaps the leader's (the leader is tied when any other arm is)."),
      provisional: z.boolean().describe('Fewer than 30 judged trials.'),
      leader: z.boolean(),
      cheapestPerCorrect: z.boolean(),
    }),
    research: z.object({
      trials: z.number(),
      stoppedBy: z.array(z.object({
        reason: z.string(),
        count: z.number(),
      })).describe('Why the runs stopped (`ResearchReport.stoppedBy`), most frequent first.'),
      medianSubQuestions: z.number().nullable(),
      medianQueries: z.number().nullable(),
    }).optional().describe('Deep research figures of the judged trials that carry a research report; absent when none does (every Standard and schema-only group).'),
  }),
);

export const BenchmarkScorecardSchema = component(
  'BenchmarkScorecard',
  z.object({
    version: z.literal(2),
    progress: z.object({
      total: z.number(),
      byStatus: z.record(z.number()),
      byVerdict: z.object({
        error: z.number(),
        none: z.number().describe('No verdict yet.'),
        skipped: z.number(),
        pass: z.number(),
        fail: z.number(),
      }),
      judged: z.number(),
    }),
    format: z.literal('benchmark-scorecard'),
    categories: z.array(z.string()),
    arms: z.array(ScorecardArmSchema).describe('Arms in ranking order.'),
    trialsPerQuestion: z.number().nullable(),
    computedAt: z.string(),
    health: z.object({
      reason: z.string().nullable(),
      executedTrials: z.number().describe('Pass + fail + error: trials that ran.'),
      errorTrials: z.number(),
      errorRate: z.number().nullable(),
      maxErrorRate: z.number(),
      headlineWithheld: z.boolean(),
    }),
    matrix: z.array(z.object({
      questionId: z.string(),
      category: z.string(),
      cells: z.array(z.object({
        state: z.enum(['all', 'none', 'mixed', 'not_judged']),
        trials: z.number().describe('k: trials per question for this arm.'),
        armRef: z.string(),
        judged: z.number(),
        passes: z.number(),
      })),
    })),
    notAlwaysPassed: z.array(z.object({
      questionId: z.string(),
      category: z.string(),
      cells: z.array(z.object({
        state: z.enum(['all', 'none', 'mixed', 'not_judged']),
        trials: z.number().describe('k: trials per question for this arm.'),
        armRef: z.string(),
        judged: z.number(),
        passes: z.number(),
      })),
      mostCommonReason: z.string().nullable().describe('Most frequent `fail` reason (else `error` reason) across arms; ties broken alphabetically.'),
      sampleTrialId: z.string().nullable().describe('A trial with that reason, for the "Open trial" link; null when trial ids were not given.'),
    })),
    ontologyLift: z.array(z.object({
      controlArmRef: z.string(),
      ontologyArmRef: z.string(),
      accuracyDeltaPoints: z.number().nullable(),
      fixedQuestionIds: z.array(z.string()),
      brokenQuestionIds: z.array(z.string()),
    })).nullable().describe('One entry per pair; null ("Not measured") when the benchmark has no pair.'),
    hints: z.boolean().nullable().optional().describe('per-question hints given to every arm (true), to none (false); null when the suite has none.'),
    gradingRule: z.object({
      name: z.enum(['knecta', 'bird_ex', 'livesqlbench_soft_ex']),
      description: z.string(),
      title: z.string(),
    }).optional().describe("The rule of the `rows` check, named so a public pack's figure is read against its publisher's rule. Optional: summaries cached before it parse unchanged (Knecta's rule)."),
  }),
);

export const GradingRuleInfoSchema = component(
  'GradingRuleInfo',
  z.object({
    name: z.enum(['knecta', 'bird_ex', 'livesqlbench_soft_ex']),
    title: z.string(),
    description: z.string(),
  }),
);

export const TrialProfileSchema = component(
  'TrialProfile',
  z.object({
    promptTokens: z.number(),
    completionTokens: z.number(),
    llmCalls: z.number(),
    durationMs: z.number(),
  }),
);

export const ProfileRangeSchema = component(
  'ProfileRange',
  z.object({
    median: TrialProfileSchema.describe('Median per trial: the low end.'),
    p90: TrialProfileSchema.describe('90th percentile per trial: the high end.'),
    sampleTrials: z.number().describe('Trials the profile was computed from (0 for pack defaults).'),
  }),
);

export const ResearchEstimateBasisSchema = component(
  'ResearchEstimateBasis',
  z.object({
    source: z.enum(['last_benchmark', 'research_caps']).describe('`last_benchmark`: research-arm trials of a completed benchmark; `research_caps`: the caps.'),
    benchmarkId: z.string().nullable(),
    benchmarkName: z.string().nullable(),
    completedAt: z.string().nullable(),
    description: z.string().describe('In words, for the side panel.'),
    profile: ProfileRangeSchema,
    spendCeilingUsd: z.number().describe('`dataAgent.research.budgetUsd`: a research run stops there, so no trial is priced above it.'),
  }).describe('How Deep research arms are priced.'),
);

export const EstimateBasisSchema = component(
  'EstimateBasis',
  z.object({
    source: z.enum(['last_benchmark', 'pack_defaults']),
    benchmarkId: z.string().nullable().describe('The completed benchmark the profile came from.'),
    benchmarkName: z.string().nullable(),
    completedAt: z.string().nullable(),
    description: z.string().describe('In words, for the side panel.'),
    profile: ProfileRangeSchema,
    schemaOnlyProfile: ProfileRangeSchema.nullable().describe('Schema-only trials of that benchmark, when it had some.'),
    research: ResearchEstimateBasisSchema.optional().describe('How Deep research arms are priced; present only when an arm is `deep_research`.'),
  }),
);

export const EstimateGenerationLineSchema = component(
  'EstimateGenerationLine',
  z.object({
    arms: z.array(z.string()).describe('Refs of the arms that use the generated semantics.'),
    cached: z.boolean().describe('A ready variant matches the current settings: no generation needed, nothing spent.'),
    needsGeneration: z.boolean().describe('Generation must run (or run again) before a generated arm can answer.'),
    usd: z.number().nullable().describe('Expected USD of one generation; null when there is no basis for a figure.'),
    known: z.boolean().describe('False when the figure is a lower bound or there is none.'),
    basis: z.enum(['none', 'cached', 'last_generation']).describe("`cached`: nothing to spend; `last_generation`: the last run's tokens at today's prices; `none`: no run to base it on."),
    lastCost: z.object({
      usd: z.number(),
      known: z.boolean(),
    }).nullable().describe('What the cached (or last) generation cost when it ran.'),
  }).describe('The generation line: shown when an arm uses the generated semantics. It is not part of `spendUsd` nor of the budget: the generated variant is made by `POST /api/benchmarks/suites/:key/generated` before the benchmark starts (a start without a current variant is 409), and a cached variant costs nothing.'),
);

export const BenchmarkEstimateSchema = component(
  'BenchmarkEstimate',
  z.object({
    trials: z.number(),
    questions: z.number(),
    trialsPerQuestion: z.number(),
    spendUsd: z.object({
      low: z.number(),
      high: z.number(),
    }).nullable().describe('Null: unknown, no arm has a price.'),
    costKnown: z.boolean().describe('False when a model price is unknown: the range is a lower bound, or there is none.'),
    durationSeconds: z.object({
      low: z.number(),
      high: z.number(),
    }),
    budgetUsd: z.number(),
    mayExceedBudget: z.boolean().nullable().describe('The high end of the spend is above the budget: the run may stop early (`budget_reached`). Null: cannot be told, a price is unknown.'),
    perArm: z.array(z.object({
      ref: z.string(),
      label: z.string(),
      provider: z.string(),
      model: z.string().nullable(),
      modelId: z.string().nullable().describe('The registered model of the arm; null for an arm that names a provider.'),
      modelName: z.string().nullable().describe('Its display name.'),
      mode: z.enum(['ontology', 'schema_only']),
      semantics: z.enum(['generated', 'gold']).nullable(),
      agentMode: z.literal('deep_research').optional().describe('Present only for a Deep research arm.'),
      trials: z.number(),
      spendUsd: z.object({
        low: z.number(),
        high: z.number(),
      }).nullable().describe('Null: the model of the arm has no price.'),
      priced: z.boolean(),
    })),
    basis: EstimateBasisSchema,
    generation: EstimateGenerationLineSchema.nullable().describe('Null when no arm uses the generated semantics.'),
  }),
);

export const BenchmarkDetailSchema = component(
  'BenchmarkDetail',
  z.object({
    trialsPerQuestion: z.number(),
    questionFilter: z.object({
      categories: z.array(z.string()).optional(),
      questionIds: z.array(z.string()).optional(),
    }).nullable(),
    errorMessage: z.string().nullable(),
    cancelledAt: z.string().nullable(),
    trialTimeoutSeconds: z.number().nullable(),
    orderSeed: z.number().nullable(),
    hints: z.boolean().nullable().describe("a public pack's hints given to every arm (true) or none (false); null when the config does not record it."),
    commit: z.string().nullable(),
    semanticsFingerprint: z.string().nullable(),
    baselineId: z.string().nullable(),
    userId: z.string().nullable(),
    settingsSnapshot: z.unknown().describe('`dataAgent`, `agentConfigs.dataAgent`, prices (settings and registered models), health threshold, `llm` (the API OpenAI was called through), and `models`: by id, each registered model of the arms with its steps, `outputMode`, `contextWindow` and `prices`, all as at the start. No credential and no address.'),
    updatedAt: z.string(),
    id: z.string(),
    name: z.string(),
    status: z.string(),
    suiteKey: z.string(),
    suiteVersion: z.string(),
    semanticsState: z.string().nullable(),
    arms: z.array(BenchmarkArmSchema),
    progress: z.object({
      total: z.number(),
      done: z.number(),
      byVerdict: z.object({
        pass: z.number(),
        fail: z.number(),
        error: z.number(),
        skipped: z.number(),
      }),
    }),
    budgetUsd: z.number().nullable(),
    spentUsd: z.number().nullable().describe('Null: unknown, since trials ran and no model of theirs has a price. With `costKnown` false, a lower bound.'),
    costKnown: z.boolean(),
    topArm: z.object({
      ref: z.string(),
      label: z.string(),
      accuracy: z.number().nullable(),
      interval: z.array(z.number()).length(2).nullable(),
      provisional: z.boolean(),
    }).nullable(),
    headlineWithheld: z.boolean(),
    headlineWithheldReason: z.string().nullable(),
    ontologyLift: z.object({
      points: z.number(),
    }).nullable(),
    startedAt: z.string().nullable(),
    completedAt: z.string().nullable(),
    createdAt: z.string(),
  }),
);

export const CompareSideSchema = component(
  'CompareSide',
  z.object({
    headlineWithheld: z.boolean(),
    headlineWithheldReason: z.string().nullable(),
    id: z.string(),
    status: z.string(),
    name: z.string(),
    startedAt: z.string().nullable(),
    completedAt: z.string().nullable(),
    suiteKey: z.string(),
    suiteVersion: z.string(),
    semanticsFingerprint: z.string().nullable(),
    commit: z.string().nullable(),
    semanticsState: z.string().nullable(),
  }),
);

export const ConfidenceIntervalSchema = component(
  'ConfidenceInterval',
  z.object({
    low: z.number(),
    high: z.number(),
  }),
);

export const MetricDeltaSchema = component(
  'MetricDelta',
  z.object({
    kind: z.enum(['value', 'rate']).describe('`rate`: noise from the Wilson intervals; `value`: noise from the relative change.'),
    higherIsBetter: z.boolean(),
    baseline: z.number().nullable(),
    current: z.number().nullable(),
    delta: z.number().nullable().describe('Current − baseline; null when a side has no value.'),
    relativeChange: z.number().nullable().describe('Delta / |baseline|; null when a side has no value or the baseline is 0.'),
    direction: z.enum(['better', 'worse', 'same', 'not_comparable']),
    withinNoise: z.boolean(),
    baselineInterval: ConfidenceIntervalSchema.nullable().optional().describe('Rates only: the Wilson 95% intervals.'),
    currentInterval: ConfidenceIntervalSchema.nullable().optional(),
    atLeast: z.object({
      baseline: z.boolean(),
      current: z.boolean(),
    }).optional().describe("Cost only: a side's figure is a lower bound (a price was unknown)."),
  }),
);

export const GroupDeltasSchema = component(
  'GroupDeltas',
  z.object({
    accuracy: MetricDeltaSchema,
    allTrialsPass: MetricDeltaSchema,
    reliabilityScore: MetricDeltaSchema,
    medianLlmCalls: MetricDeltaSchema,
    costPerCorrectUsd: MetricDeltaSchema,
    latencyMedianMs: MetricDeltaSchema,
    contextPackRecall: MetricDeltaSchema,
  }),
);

export const CategoryComparisonSchema = component(
  'CategoryComparison',
  z.object({
    category: z.string(),
    inCurrent: z.boolean(),
    inBaseline: z.boolean(),
    deltas: GroupDeltasSchema,
  }),
);

export const FlippedQuestionSchema = component(
  'FlippedQuestion',
  z.object({
    questionId: z.string(),
    category: z.string(),
    currentTrialId: z.string().nullable().describe('A trial of this benchmark: a passing one for `fixed`, a failing (or erroring) one for `broken`.'),
    baselineTrialId: z.string().nullable().describe('A trial of the baseline: a failing (or erroring) one for `fixed`, a passing one for `broken`.'),
  }),
);

export const CompareArmIdentitySchema = component(
  'CompareArmIdentity',
  z.object({
    ref: z.string(),
    label: z.string(),
    mode: z.enum(['ontology', 'schema_only']),
  }),
);

export const ArmComparisonSchema = component(
  'ArmComparison',
  z.object({
    deltas: GroupDeltasSchema,
    categories: z.array(CategoryComparisonSchema),
    comparedQuestions: z.number().describe('Questions judged on both sides for this arm pair.'),
    flipped: z.object({
      fixed: z.array(FlippedQuestionSchema),
      broken: z.array(FlippedQuestionSchema),
    }),
    current: CompareArmIdentitySchema,
    baseline: CompareArmIdentitySchema,
    matchedBy: z.enum(['ref', 'label']),
  }),
);

export const BenchmarkComparisonSchema = component(
  'BenchmarkComparison',
  z.object({
    format: z.literal('benchmark-compare'),
    version: z.literal(1),
    current: CompareSideSchema,
    baseline: CompareSideSchema,
    sameCommit: z.boolean().nullable().describe('Null when either side has no recorded commit.'),
    sameSemantics: z.boolean().nullable().describe('Same semantics fingerprint (suite, model, examples, data); null when either is missing.'),
    settingsDifferences: z.array(z.string()).describe('Dotted keys of `settings_snapshot` whose values differ (keys only).'),
    arms: z.array(ArmComparisonSchema),
    unmatchedArms: z.object({
      current: z.array(CompareArmIdentitySchema),
      baseline: z.array(CompareArmIdentitySchema),
    }),
  }),
);
undefined
export const TrialTracesMetaSchema = z.object({
  timestamp: dateTime(),
  purged: z.literal(true).optional().describe('Retention deleted the traces: the list is empty.'),
  purgedAt: dateTime().optional(),
  retentionDays: z.number().nullable().optional(),
});

export const BenchmarkExportSchema = component(
  'BenchmarkExport',
  z.object({
    format: z.literal('benchmark-export'),
    version: z.literal(1),
    exportedAt: dateTime(),
    benchmark: BenchmarkDetailSchema,
    scorecard: BenchmarkScorecardSchema,
  }),
);
