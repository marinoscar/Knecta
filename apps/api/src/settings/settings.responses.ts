import { z } from 'zod';
import { PROVIDER_TYPES } from '../llm/types/provider-config.types';
import { component, dateTime } from '../openapi/response-schema';

export const UserSettingsSchema = component(
  'UserSettings',
  z.object({
    theme: z.enum(['light', 'dark', 'system']),
    profile: z.object({
      displayName: z.string().optional(),
      useProviderImage: z.boolean(),
      customImageUrl: z.string().nullable().optional(),
    }),
    defaultModelId: z.string().uuid().nullable().describe('The model you ask with by default, or null. It can be one you can no longer use: a question then runs on the default model, with a notice.'),
    notifications: z.object({
      browser: z.boolean().optional(),
      email: z.boolean().optional(),
      sms: z.boolean().optional(),
    }).optional(),
    dataAgent: z.object({
      activityLogOpen: z.boolean().optional(),
    }).optional(),
    timeZone: z.string().optional().describe('IANA time zone id or "UTC"; absent when not chosen'),
    updatedAt: dateTime(),
    version: z.number(),
  }),
);

export const AgentPhaseConfigSchema = component(
  'AgentPhaseConfig',
  z.object({
    model: z.string().optional(),
    reasoningLevel: z.string().optional(),
    temperature: z.number().optional(),
  }).describe('Per-phase override. Any field left out uses the provider-level value.'),
);

export const AgentProviderConfigSchema = component(
  'AgentProviderConfig',
  z.object({
    temperature: z.number().optional(),
    model: z.string().optional(),
    reasoningLevel: z.string().optional(),
    phases: z.object({
      repair: AgentPhaseConfigSchema.optional(),
      verifier: AgentPhaseConfigSchema.optional(),
      router: AgentPhaseConfigSchema.optional(),
      planner: AgentPhaseConfigSchema.optional(),
      sql: AgentPhaseConfigSchema.optional(),
      explainer: AgentPhaseConfigSchema.optional(),
      chart: AgentPhaseConfigSchema.optional(),
      research_scope: AgentPhaseConfigSchema.optional(),
      research_reflect: AgentPhaseConfigSchema.optional(),
      research_investigate: AgentPhaseConfigSchema.optional(),
    }).optional().describe('Per-phase model and effort (Data Agent)'),
  }).describe('Per-provider LLM tuning configuration for an agent'),
);

export const SemanticModelProviderConfigSchema = component(
  'SemanticModelProviderConfig',
  z.object({
    phases: z.object({
      repair: AgentPhaseConfigSchema.optional(),
      describe: AgentPhaseConfigSchema.optional(),
      metrics: AgentPhaseConfigSchema.optional(),
      verifier: AgentPhaseConfigSchema.optional(),
      domains: AgentPhaseConfigSchema.optional(),
      relationships: AgentPhaseConfigSchema.optional(),
      suggest: AgentPhaseConfigSchema.optional(),
      queryDraft: AgentPhaseConfigSchema.optional(),
    }).optional(),
    model: z.string().optional(),
    temperature: z.number().optional(),
    reasoningLevel: z.string().optional(),
  }).describe('Provider-level values plus the semantic model phases.'),
);

export const AgentConfigsSchema = component(
  'AgentConfigs',
  z.object({
    dataAgent: z.record(AgentProviderConfigSchema).optional(),
    semanticModel: z.record(SemanticModelProviderConfigSchema).optional(),
  }).describe('Agent-level configs: provider key → tuning config.'),
);

export const SystemSettingsSchema = component(
  'SystemSettings',
  z.object({
    ui: z.object({
      allowUserThemeOverride: z.boolean(),
    }),
    features: z.record(z.boolean()),
    agentConfigs: AgentConfigsSchema.optional(),
    notifications: z.object({
      email: z.object({
        enabled: z.boolean(),
      }).optional(),
      sms: z.object({
        enabled: z.boolean(),
      }).optional(),
    }).optional(),
    mcp: z.object({
      enabled: z.boolean(),
      allowDynamicRegistration: z.boolean(),
      acceptClientMetadataDocuments: z.boolean(),
      redirectHostAllowlist: z.array(z.string()).describe('Empty = any https host.'),
      sessionIdleMinutes: z.number(),
      askQuestionTimeoutSeconds: z.number().describe("Stays below Claude's 240 s tool limit."),
    }),
    dataAgent: z.object({
      grounding: z.object({
        maxDatasets: z.number(),
        schemaTokenBudget: z.number(),
      }),
      conversation: z.object({
        contextBudgetTokens: z.number(),
        historyMessages: z.number(),
      }),
      valueIndex: z.object({
        enabled: z.boolean(),
        maxValuesPerField: z.number(),
        maxFieldsPerOntology: z.number(),
        denyPatterns: z.array(z.string()),
      }),
      verifiedQueries: z.object({
        threshold: z.number(),
        maxExamples: z.number(),
      }),
      evidence: z.object({
        inPrompt: z.boolean(),
      }),
      suggestions: z.object({
        enabled: z.boolean(),
      }),
      fastPath: z.object({
        enabled: z.boolean(),
      }),
      guards: z.object({
        conceptCoverage: z.object({
          enabled: z.boolean(),
          lookAgain: z.object({
            enabled: z.boolean(),
          }),
        }),
        competingMeasures: z.object({
          enabled: z.boolean(),
        }),
        ambiguousDate: z.object({
          enabled: z.boolean(),
        }),
        emptyResultProbe: z.object({
          enabled: z.boolean(),
          maxFilters: z.number(),
        }),
        requirementsCheck: z.object({
          enabled: z.boolean(),
        }),
        answerNumbers: z.object({
          enabled: z.boolean(),
        }),
        information: z.object({
          enabled: z.boolean(),
        }),
        metricConformance: z.object({
          enabled: z.boolean(),
          repair: z.boolean(),
        }),
        periodCoverage: z.object({
          enabled: z.boolean(),
        }),
        sourceChanges: z.object({
          enabled: z.boolean(),
          maxAgeHours: z.number(),
        }),
        datasetsOnly: z.object({
          enabled: z.boolean(),
        }),
        partialAnswer: z.object({
          mode: z.enum(['off', 'observe', 'on']),
        }),
      }),
      research: z.object({
        maxSubQuestions: z.number(),
        maxQueries: z.number(),
        maxLlmCalls: z.number(),
        maxConceptToolCalls: z.number(),
        maxDurationSeconds: z.number(),
        maxParallel: z.number(),
        budgetUsd: z.number(),
        intermediateRowCap: z.number(),
        investigation: z.object({
          mode: z.enum(['pipeline', 'tools']),
          maxToolCallsPerSubQuestion: z.number(),
          maxProbesPerSubQuestion: z.number(),
          probeRowCap: z.number(),
        }),
      }),
      activity: z.object({
        enabled: z.boolean(),
        slowCallSeconds: z.number(),
        reasoningSummary: z.object({
          enabled: z.boolean(),
        }),
      }),
      llm: z.object({
        callTimeoutSeconds: z.number().describe('Time of one attempt; for a streamed call, time without a new fragment. 0 = no limit.'),
        callMaxSeconds: z.number().describe('Total time of one request, streamed or not; 0 = no limit.'),
        degenerateOutputChars: z.number().describe('Blank characters in a row after which a streamed reply is stopped; 0 = off.'),
        maxOutputTokens: z.number().describe('Most output tokens of one model call, reasoning included; 0 means no limit.'),
      }),
      diagnostics: z.object({
        enabled: z.boolean().describe('Answers for administrators and the diagnostics downloads.'),
        retentionDays: z.number().describe('Days the traces are kept and Answers goes back; 0 keeps and shows everything.'),
      }),
      feedback: z.object({
        enabled: z.boolean().describe('Whether an answer can be rated in a chat.'),
      }),
      usage: z.object({
        enabled: z.boolean().describe('Whether what each answer used is recorded and shown.'),
        retentionDays: z.number().describe('Days usage records are kept; 0 keeps everything.'),
      }),
    }),
    benchmarks: z.object({
      enabled: z.boolean(),
      defaultTrials: z.number(),
      defaultBudgetUsd: z.number(),
      trialTimeoutSeconds: z.number(),
      healthMaxErrorRate: z.number().describe('Share of errored trials above which a run is reported unhealthy (0 to 1).'),
      maxArms: z.number(),
      prices: z.array(z.object({
        provider: z.enum(PROVIDER_TYPES),
        model: z.string(),
        inputPerMTok: z.number(),
        outputPerMTok: z.number(),
        cachedInputPerMTok: z.number().optional(),
        effectiveDate: z.string().optional(),
      })).optional().describe('Price overrides; the built-in price table covers the rest.'),
    }),
    auth: z.object({
      password: z.object({
        enabled: z.boolean().describe('Email and password sign-in switch. Effective state is this OR no single sign-on provider configured (PasswordSignInService).'),
        minLength: z.number().describe('Shortest password accepted (the hard maximum is 128).'),
        blockCommon: z.boolean().describe('Refuse passwords on the bundled common-password list.'),
        lockoutThreshold: z.number().describe('Failed sign-ins in a row that lock the account.'),
        lockoutMinutes: z.number().describe('How long a locked account stays locked.'),
      }),
    }),
    semanticModel: z.object({
      profiling: z.object({
        sampleRows: z.number(),
        maxSampleValues: z.number(),
        randomSample: z.boolean(),
      }),
      describe: z.object({
        columnsPerCall: z.number(),
      }),
      proveRelationships: z.object({
        enabled: z.boolean(),
      }),
      metrics: z.object({
        maxPerModel: z.number(),
        dryRun: z.object({
          enabled: z.boolean(),
        }),
      }),
      verifier: z.object({
        enabled: z.boolean(),
        tokenBudget: z.number(),
      }),
      domains: z.object({
        enabled: z.boolean(),
        max: z.number(),
      }),
      queryDatasets: z.object({
        enabled: z.boolean(),
        maxQueryLength: z.number(),
        testRowLimit: z.number(),
        testTimeoutSeconds: z.number(),
        ai: z.object({
          enabled: z.boolean(),
        }),
      }),
      crossSource: z.object({
        enabled: z.boolean(),
        sampleKeys: z.number(),
        maxCandidates: z.number(),
      }),
      llm: z.object({
        callTimeoutSeconds: z.number().describe('Time of one model request of a suggestion or a draft; 0 = no limit.'),
        maxOutputTokens: z.number().describe('Most output tokens of one model call, reasoning included; 0 means no limit.'),
      }),
      traces: z.object({
        retentionDays: z.number(),
      }),
      context: z.object({
        files: z.object({
          maxPdfMb: z.number().describe('Largest PDF that can be added as context, in MB.'),
          maxPages: z.number().describe('Most pages of such a PDF.'),
        }),
        wholeShare: z.number().describe('Up to this part of the window of a model, the context goes whole into every call.'),
        callShare: z.number().describe('The most of the window that the context of one call takes when it does not go whole.'),
      }),
      evidence: z.object({
        enabled: z.boolean().describe('A run also learns from the SQL people wrote: views, SQL files and, when switched on, query history.'),
        views: z.object({
          enabled: z.boolean().describe('Read the definitions of the views in the schemas of the tables.'),
        }),
        minFingerprints: z.number().describe('Distinct queries that must join two columns before the join is tried as a relationship. One join in a view or a SQL file is enough.'),
        queryHistory: z.object({
          enabled: z.boolean().describe('Query history can be read, for the connections that have it switched on. Off: none is read.'),
          defaultDays: z.number().describe('Days a connection starts with.'),
          maxStatements: z.number().describe('Most past queries a run reads of one connection.'),
        }),
      }),
    }),
    ontologyDoctor: z.object({
      enabled: z.boolean(),
      schedule: z.object({
        enabled: z.boolean(),
        quickTime: z.string().describe('HH:mm in quickTimeZone.'),
        quickTimeZone: z.string(),
        fullWeekday: z.number().describe('0 is Sunday; a weekday in fullTimeZone.'),
        fullTime: z.string().describe('HH:mm in fullTimeZone.'),
        fullTimeZone: z.string(),
        quickChangedByUserId: z.string().optional(),
        quickChangedAt: z.string().optional(),
        fullChangedByUserId: z.string().optional(),
        fullChangedAt: z.string().optional(),
      }),
      quick: z.object({
        timeoutSeconds: z.number(),
        maxQueryDatasets: z.number(),
      }),
      full: z.object({
        timeoutSeconds: z.number(),
        maxRelationships: z.number(),
        maxMetrics: z.number(),
        maxVerifiedQueries: z.number(),
        concurrency: z.number(),
        orphanWarnPercent: z.number(),
      }),
      retention: z.object({
        runsPerOntology: z.number(),
      }),
      renameSuggestion: z.object({
        enabled: z.boolean(),
      }),
    }),
    apiDocs: z.object({
      enabled: z.boolean().describe('Off: /api/docs and the OpenAPI document answer 404.'),
    }),
    aiUsage: z.object({
      defaultDailyTokenCap: z.number().nullable().describe('Daily token cap of everyone without one of their own; null: no limit.'),
      warnAtPercent: z.number(),
      retentionDays: z.number().describe('Days AI usage is kept; 0 keeps everything.'),
    }),
    changeHistory: z.object({
      retentionDays: z.number().describe('Days a version of a semantic model or of a business ontology is kept; 0 keeps everything.'),
      fullCopyEvery: z.number().describe('A full copy every this many versions.'),
    }),
    access: z.object({
      publicChatLinks: z.object({
        enabled: z.boolean().describe('Off: no new public link to a chat, and existing links answer 410.'),
      }),
      contributorsCreateConnections: z.boolean().describe('On: Contributors create connections and test new settings, not only administrators.'),
    }),
    llm: z.object({
      openaiResponsesApi: z.object({
        enabled: z.boolean().describe('On: every chat call to OpenAI uses the Responses API. Off: only what needs it does, such as web search; the rest goes through Chat Completions. The other providers do not read it.'),
      }),
      azureOpenaiResponsesApi: z.object({
        enabled: z.boolean().describe('On: every chat call to Azure OpenAI uses the Responses API at `<endpoint>/openai/v1`, whatever API version is saved. Off: calls go to the address of the deployment with the saved API version; only web search and, where that version has the Responses API, function tools with a reasoning effort use it.'),
      }),
    }),
    updatedAt: dateTime(),
    updatedBy: z.object({
      id: z.string(),
      email: z.string(),
    }).nullable(),
    version: z.number(),
  }),
);
