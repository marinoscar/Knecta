import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import * as yaml from 'js-yaml';
import { assertAiBudget, startAiUsage } from '../ai-usage/ai-usage-context';
import { ProviderNotAvailableException } from '../llm/provider-ref';
import { TokenBudgetExceededException } from '../ai-usage/token-budget.exception';
import { AccessService } from '../access/access.service';
import { toRequestUser } from '../auth/interfaces/authenticated-user.interface';
import { PrismaService } from '../prisma/prisma.service';
import { NeoOntologyService } from '../ontologies/neo-ontology.service';
import { DataAgentService } from '../data-agent/data-agent.service';
import { isOntologyAvailableForAgent } from '../data-agent/ontology-availability';
import {
  AgentStreamEvent,
  DataAgentAgentService,
} from '../data-agent/agent/agent.service';
import { DataAgentMessageMetadata } from '../data-agent/agent/types';
import { AGENT_MODES, AgentMode, ResearchReport } from '../data-agent/agent/research/types';
import type { PersonActor } from '../access/access-actor';
import type { AnswerModel } from '../llm/llm.service';
import { ModelChoiceService, ModelNotAvailableException } from '../llm/model-choice.service';
import { SystemSettingsService } from '../settings/system-settings/system-settings.service';
import { resolveDataAgentSettings } from '../common/schemas/settings.schema';
import { BusinessOntologyReadService } from '../ontologies/business/business-ontology-read.service';
import { McpAuthContext } from './mcp-auth.types';
import { McpMetricsService, McpToolOutcome } from './mcp-metrics.service';
import { McpSettingsService } from './mcp-settings.service';
import { insufficientScopeChallenge, McpScope } from './mcp-scopes';
import { knectaValue } from '../semantic-models/agent/osi/knecta-extensions';
import {
  capText,
  errorResult,
  fitArray,
  MCP_TEXT_LIMIT,
  McpToolResult,
  okResult,
} from './mcp-tool-results';
import {
  conceptListItem,
  conceptOutput,
  decodeCursor,
  encodeCursor,
  getConceptOutput,
  LIST_CONCEPTS_DEFAULT_LIMIT,
  LIST_CONCEPTS_MAX_LIMIT,
  listConceptsOutput,
} from './mcp-concept-tools';

/**
 * DRD.2 (#448): time a Deep research run gets after `maxDurationSeconds` to
 * write its report (the writer runs once the caps stop the research).
 */
export const MCP_RESEARCH_REPORT_GRACE_SECONDS = 60;

/**
 * DRD.2 (#448): longest wait of a Deep research `ask_question`. It must stay
 * under two limits: a hosted client that gives each tool call 240 s
 * (docs/MCP-CLIENTS.md), and the 300 s read timeout both nginx configurations
 * (`infra/deploy/knecta.conf`, `infra/nginx/nginx.conf`) set on
 * `/api/data-agent/mcp`. At 230 s the client still receives Knecta's `partial`
 * result with the chat id, 10 s before its own timeout would fire.
 */
export const MCP_RESEARCH_WAIT_CAP_SECONDS = 230;

/**
 * Seconds `ask_question` waits for the agent before it returns `partial`.
 * Standard mode: `askQuestionTimeoutSeconds`. Deep research:
 * `max(askQuestionTimeoutSeconds, min(maxDurationSeconds + grace, cap))`, so
 * a research run gets the time its own budget allows, up to the proxy limit,
 * and never less than the configured MCP timeout.
 */
export function askQuestionWaitSeconds(
  mode: AgentMode | undefined,
  askQuestionTimeoutSeconds: number,
  researchMaxDurationSeconds: number,
): number {
  if (mode !== 'deep_research') return askQuestionTimeoutSeconds;
  return Math.max(
    askQuestionTimeoutSeconds,
    Math.min(researchMaxDurationSeconds + MCP_RESEARCH_REPORT_GRACE_SECONDS, MCP_RESEARCH_WAIT_CAP_SECONDS),
  );
}

/** The parts of the SDK's RequestHandlerExtra the tools use */
export interface McpToolExtra {
  _meta?: { progressToken?: string | number };
  signal?: AbortSignal;
  sendNotification?: (notification: {
    method: 'notifications/progress';
    params: {
      progressToken: string | number;
      progress: number;
      total?: number;
      message?: string;
    };
  }) => Promise<void>;
}

/** Tool descriptors, exported so tests can assert on them */
export const MCP_TOOL_DEFINITIONS = {
  list_ontologies: {
    scope: 'ontologies:read' as McpScope,
    title: 'List ontologies',
    readOnly: true,
    description:
      'List the Knecta ontologies (business data models) the user can ask questions about. ' +
      'Use this first to find the ontology id for get_ontology, list_concepts, get_dataset_schema or ask_question. ' +
      'Returns ready ontologies unless includeAll is true. Ontologies switched off for the Data Agent are never listed.',
  },
  get_ontology: {
    scope: 'ontologies:read' as McpScope,
    title: 'Get ontology',
    readOnly: true,
    description:
      'Describe one ontology: its datasets (tables) with descriptions and column counts, the relationships between them, ' +
      'and the number of business concepts and their domains. ' +
      'Use it to see what an ontology covers before asking a question. Returns metadata only, never data rows.',
  },
  list_concepts: {
    scope: 'ontologies:read' as McpScope,
    title: 'List business concepts',
    readOnly: true,
    description:
      'List the business concepts of an ontology (Customer, Order, Product, ...): name, display name, domain, ' +
      'a one-sentence summary, data status and counts of attributes and links. Filter by domain or by a name fragment; ' +
      'page with limit and the returned nextCursor. Read-only: concepts are edited only in Knecta.',
  },
  get_concept: {
    scope: 'ontologies:read' as McpScope,
    title: 'Get business concept',
    readOnly: true,
    description:
      'Describe one business concept: its description, kinds (supertypes), identifiers, synonyms, attributes and ' +
      'relationships as plain sentences, rules, and whether it is mapped to data (status). Use list_concepts to find names. ' +
      'Read-only: concepts are edited only in Knecta.',
  },
  get_dataset_schema: {
    scope: 'ontologies:read' as McpScope,
    title: 'Get dataset schema',
    readOnly: true,
    description:
      'Describe the columns of one dataset in an ontology: names, types and descriptions. ' +
      'sourceKind says whether the dataset is a table or is built from a query (then sourceTables lists the tables it reads; the query is never returned). ' +
      'Use it when you need column-level detail. Returns metadata only, never sample values or data rows.',
  },
  ask_question: {
    scope: 'data_agent:write' as McpScope,
    title: 'Ask the Data Agent',
    readOnly: false,
    description:
      'Ask a natural-language question about the data in an ontology. The Knecta Data Agent plans and runs the queries ' +
      'and returns a narrative answer, chart specifications and data lineage. Creates a chat the user can open in Knecta. ' +
      'Long questions may return status "partial" with the chat id; the answer then appears in that chat. ' +
      'Relative periods such as "last quarter" are counted from today in your time zone (UTC when none is set); when the data has nothing for the period, ' +
      'the status is "cannot_answer" with reason "no_data_for_period" and the dates the data covers in "details". ' +
      'mode "deep_research" investigates the question in several checked steps and ' +
      'returns a report with findings, their status and evidence, and what could not be answered; ' +
      'it takes minutes and costs more than the default mode "standard". ' +
      '"model" asks one of the AI models the user may use, by its name or id; without it, the default model of the user\'s Knecta settings answers. ' +
      'Do not set it unless the user names a model. The result says which model answered.',
  },
} as const;

export type McpToolName = keyof typeof MCP_TOOL_DEFINITIONS;

const ontologySummary = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  status: z.string(),
  datasetCount: z.number(),
  relationshipCount: z.number(),
});

const listOntologiesOutput = {
  ontologies: z.array(ontologySummary),
  truncated: z.boolean().optional(),
};

const getOntologyOutput = {
  id: z.string(),
  name: z.string(),
  description: z.string(),
  status: z.string(),
  datasets: z.array(
    z.object({
      name: z.string(),
      description: z.string(),
      columnCount: z.number(),
    }),
  ),
  relationships: z.array(
    z.object({ from: z.string(), to: z.string(), name: z.string() }),
  ),
  truncated: z.boolean().optional(),
};

const getDatasetSchemaOutput = {
  ontologyId: z.string(),
  dataset: z.string(),
  description: z.string(),
  // What the dataset is read from (#674): a table, or a query of the semantic model. The query is never returned
  sourceKind: z.enum(['table', 'query']),
  sourceTables: z.array(z.string()).optional(),
  columns: z.array(
    z.object({
      name: z.string(),
      type: z.string(),
      description: z.string(),
      nullable: z.boolean().nullable(),
    }),
  ),
  truncated: z.boolean().optional(),
};

const askQuestionOutput = {
  chatId: z.string(),
  answer: z.string(),
  /** The display name of the model that answers (#1393). */
  model: z.string().optional(),
  /** The user's default model is no longer available to them: the name of it, and of the one that answered instead (#1393). */
  modelNotice: z.object({ from: z.string(), to: z.string() }).optional(),
  status: z.enum(['complete', 'partial', 'clarification_needed', 'cannot_answer']),
  missingConcepts: z.array(z.string()).optional(),
  /** Why it cannot answer, with status cannot_answer: a code such as `no_matching_data`, `no_data_yet` (BO.13), `source_changed` (OD.17), `read_only` (a request to change data, DA6.12) or, for data in several connections (#649), `connection_link_not_checked` or `input_truncated`. `no_data_for_period` (#855): the query ran, and the data has nothing for the period. */
  reason: z.string().optional(),
  /** With reason `no_data_for_period`: the period asked for and the dates the data covers (ISO days, null for an open or unknown end). */
  details: z
    .object({
      requested: z.object({ from: z.string().nullable(), to: z.string().nullable() }),
      covered: z.object({ dataset: z.string(), min: z.string().nullable(), max: z.string().nullable() }),
    })
    .optional(),
  charts: z.array(z.record(z.unknown())).optional(),
  lineage: z.record(z.unknown()).optional(),
  /** Evidence receipt of a data answer (DA4.4): built in code from the SQL that ran; `lineage` stays for compatibility. */
  evidence: z.record(z.unknown()).optional(),
  /** Next questions built in code from the evidence and the context pack (DA4.22): at most 3; absent when none. */
  followUps: z
    .array(z.object({ text: z.string(), kind: z.enum(['drill', 'compare', 'detail']) }))
    .optional(),
  caveats: z.array(z.string()).optional(),
  verifiedQueryUsed: z.object({ id: z.string(), question: z.string() }).optional(),
  clarificationQuestions: z
    .array(
      z.object({
        question: z.string(),
        assumption: z.string(),
        /** Deep research (DA4.15): one option per reading of the question. */
        options: z.array(z.object({ label: z.string(), interpretation: z.string() })).optional(),
      }),
    )
    .optional(),
  /** The mode that answered (DA4.15): absent for standard. */
  mode: z.enum(['standard', 'deep_research']).optional(),
  /**
   * Deep research only (DA4.15): the report. `findings` each with status
   * (confirmed, inconclusive, not_answerable), reason and evidence; `primary`
   * marks the finding whose result answers the question.
   */
  report: z
    .object({
      answer: z.string(),
      findings: z.array(
        z.object({
          id: z.string(),
          statement: z.string(),
          status: z.enum(['confirmed', 'inconclusive', 'not_answerable']),
          reason: z.string().optional(),
          primary: z.boolean(),
          columns: z.array(z.string()),
          rowCount: z.number().nullable(),
          evidence: z.record(z.unknown()).optional(),
        }),
      ),
      unanswered: z.array(z.object({ what: z.string(), reason: z.string() })),
      assumptions: z.array(z.string()),
      stoppedBy: z.string().nullable(),
    })
    .optional(),
  truncated: z.boolean().optional(),
};

/** Raised inside a tool to return a short error code */
class McpToolFailure extends Error {
  constructor(
    readonly code: string,
    readonly detail: string,
    readonly outcome: McpToolOutcome = 'error',
  ) {
    super(code);
  }
}

/** The person reached their daily token cap (#991). */
const budgetExceeded = ({ details }: TokenBudgetExceededException) =>
  new McpToolFailure('budget_exceeded', `Today's AI budget is used up. Try again after ${details.resetsAt}.`);

/** The model went off between the question and its answer. */
const providerNotAvailable = () =>
  new McpToolFailure(
    'provider_not_available',
    'The model of this question is switched off. No data was queried. Name another one in "model", or ask an administrator.',
  );

/** Most model names in one refusal. */
const MODEL_NAMES_LIMIT = 50;

const listed = (names: string[]) =>
  names.slice(0, MODEL_NAMES_LIMIT).join('; ') + (names.length > MODEL_NAMES_LIMIT ? `; and ${names.length - MODEL_NAMES_LIMIT} more` : '');

/** A model that does not exist and one the person may not use read the same (#1393). The text they sent is not repeated. */
const modelNotAvailable = (names: string[] = []) =>
  new McpToolFailure(
    'model_not_available',
    names.length
      ? `This model is not available to the user. Available: ${listed(names)}. Leave "model" out to use the default.`
      : 'This model is not available to the user. Leave "model" out to use the default.',
  );

const modelAmbiguous = (names: string[]) =>
  new McpToolFailure('model_ambiguous', `Several models have this name: ${listed(names)}. Name one of them, with its provider, or use its id.`);

interface ParsedField {
  name?: unknown;
  description?: unknown;
  label?: unknown;
  dimension?: { is_time?: unknown };
  ai_context?: unknown;
}

/**
 * The MCP tools (MCP.7): list_ontologies, get_ontology, get_dataset_schema
 * and ask_question, plus the read-only concept tools list_concepts and
 * get_concept (BO.14). No tool writes the business layer.
 *
 * Each checks its scope against the effective permissions,
 * returns structuredContent plus a text summary, audits `mcp.tool_called`
 * and counts `mcp.tool.calls`.
 */
@Injectable()
export class McpToolsService {
  private readonly logger = new Logger(McpToolsService.name);

  /** Interval of keep-alive progress notifications while ask_question runs */
  static progressHeartbeatMs = 15_000;

  constructor(
    private readonly prisma: PrismaService,
    private readonly neoOntologyService: NeoOntologyService,
    private readonly dataAgentService: DataAgentService,
    private readonly agentService: DataAgentAgentService,
    private readonly models: ModelChoiceService,
    private readonly systemSettingsService: SystemSettingsService,
    private readonly mcpSettings: McpSettingsService,
    private readonly metrics: McpMetricsService,
    private readonly configService: ConfigService,
    private readonly businessRead: BusinessOntologyReadService,
    private readonly access: AccessService,
  ) {}

  /** Registers the tools on a server bound to one caller */
  register(server: McpServer, auth: McpAuthContext): void {
    const reg = server.registerTool.bind(server) as (
      name: string,
      config: Record<string, unknown>,
      cb: (args: any, extra: any) => Promise<McpToolResult>,
    ) => unknown;

    const config = (
      name: McpToolName,
      inputSchema: Record<string, z.ZodTypeAny>,
      outputSchema: Record<string, z.ZodTypeAny>,
    ) => {
      const def = MCP_TOOL_DEFINITIONS[name];
      return {
        title: def.title,
        description: def.description,
        inputSchema,
        outputSchema,
        annotations: {
          title: def.title,
          readOnlyHint: def.readOnly,
          destructiveHint: false,
          openWorldHint: false,
          idempotentHint: def.readOnly,
        },
        _meta: {
          securitySchemes: [{ type: 'oauth2', scopes: [def.scope] }],
        },
      };
    };

    reg(
      'list_ontologies',
      config(
        'list_ontologies',
        {
          includeAll: z
            .boolean()
            .optional()
            .describe(
              'Also list ontologies that are not ready (still building or failed). Default false.',
            ),
        },
        listOntologiesOutput,
      ),
      (args) =>
        this.run('list_ontologies', auth, () => this.listOntologies(args, auth)),
    );

    reg(
      'get_ontology',
      config(
        'get_ontology',
        {
          ontologyId: z
            .string()
            .uuid()
            .describe('Ontology id, from list_ontologies.'),
        },
        getOntologyOutput,
      ),
      (args) => this.run('get_ontology', auth, () => this.getOntology(args, auth)),
    );

    reg(
      'get_dataset_schema',
      config(
        'get_dataset_schema',
        {
          ontologyId: z
            .string()
            .uuid()
            .describe('Ontology id, from list_ontologies.'),
          dataset: z
            .string()
            .min(1)
            .max(512)
            .describe('Dataset name, from get_ontology.'),
        },
        getDatasetSchemaOutput,
      ),
      (args) =>
        this.run('get_dataset_schema', auth, () => this.getDatasetSchema(args, auth)),
    );

    reg(
      'list_concepts',
      config(
        'list_concepts',
        {
          ontologyId: z
            .string()
            .uuid()
            .describe('Ontology id, from list_ontologies.'),
          domain: z
            .string()
            .min(1)
            .max(200)
            .optional()
            .describe('Only concepts of this domain (exact, case-insensitive), from get_ontology.'),
          query: z
            .string()
            .min(1)
            .max(200)
            .optional()
            .describe('Only concepts whose name or display name contains this text (case-insensitive).'),
          limit: z
            .number()
            .int()
            .min(1)
            .max(LIST_CONCEPTS_MAX_LIMIT)
            .optional()
            .describe(`Page size, 1 to ${LIST_CONCEPTS_MAX_LIMIT}. Default ${LIST_CONCEPTS_DEFAULT_LIMIT}.`),
          cursor: z
            .string()
            .min(1)
            .max(200)
            .optional()
            .describe('nextCursor of the previous page, to read the next one.'),
        },
        listConceptsOutput,
      ),
      (args) => this.run('list_concepts', auth, () => this.listConcepts(args, auth)),
    );

    reg(
      'get_concept',
      config(
        'get_concept',
        {
          ontologyId: z
            .string()
            .uuid()
            .describe('Ontology id, from list_ontologies.'),
          name: z
            .string()
            .min(1)
            .max(200)
            .describe('Concept name, from list_concepts (case-sensitive).'),
        },
        getConceptOutput,
      ),
      (args) =>
        this.run('get_concept', auth, () =>
          // A concept of a layer whose last projection failed embeds it again (#990): counted, never refused
          startAiUsage(
            { userId: auth.userId, feature: 'ontology_build', sourceType: 'ontology', sourceId: args.ontologyId, countOnly: true },
            () => this.getConcept(args, auth),
          ),
        ),
    );

    reg(
      'ask_question',
      config(
        'ask_question',
        {
          ontologyId: z
            .string()
            .uuid()
            .describe('Ontology to query, from list_ontologies.'),
          question: z
            .string()
            .min(1)
            .max(2000)
            .describe('The question about the data, in plain language.'),
          mode: z
            .enum(AGENT_MODES)
            .optional()
            .describe(
              'standard (default): one answer in seconds. deep_research: a report from several checked queries, ' +
                'in minutes and at a higher cost.',
            ),
          model: z
            .string()
            .min(1)
            .max(250)
            .optional()
            .describe('AI model to answer with: its name, "name (provider)" or id. Default: the user\'s own default model.'),
        },
        askQuestionOutput,
      ),
      (args, extra) =>
        this.run('ask_question', auth, () =>
          this.askQuestion(args, auth, extra as McpToolExtra),
        ),
    );
  }

  /**
   * Checks the caller's scope, runs the tool and records the outcome.
   * Never lets an exception (or its stack) reach the client.
   */
  async run(
    tool: McpToolName,
    auth: McpAuthContext,
    fn: () => Promise<{ result: McpToolResult; outcome?: McpToolOutcome }>,
  ): Promise<McpToolResult> {
    const scope = MCP_TOOL_DEFINITIONS[tool].scope;
    let outcome: McpToolOutcome = 'success';
    let result: McpToolResult;

    const scopeError = this.checkScope(auth, scope);
    if (scopeError) {
      outcome = scopeError.outcome;
      result = scopeError.result;
    } else {
      try {
        const out = await fn();
        result = out.result;
        outcome = out.outcome ?? (result.isError ? 'error' : 'success');
      } catch (thrown) {
        const error =
          thrown instanceof TokenBudgetExceededException
            ? budgetExceeded(thrown)
            : thrown instanceof ProviderNotAvailableException
              ? providerNotAvailable()
              : thrown instanceof ModelNotAvailableException
                ? modelNotAvailable()
                : thrown;
        if (error instanceof McpToolFailure) {
          outcome = error.outcome;
          result = errorResult(error.code, error.detail);
        } else if (error instanceof NotFoundException) {
          outcome = 'not_found';
          result = errorResult('not_found', 'The requested item does not exist.');
        } else {
          outcome = 'error';
          this.logger.error(
            `MCP tool ${tool} failed: ${error instanceof Error ? error.name : 'unknown error'}`,
          );
          result = errorResult('internal_error', 'The tool failed. Try again later.');
        }
      }
    }

    this.metrics.toolCalled(tool, outcome);
    await this.audit(auth, tool, outcome);
    return result;
  }

  /** Returns a tool error when the caller lacks the tool's scope */
  checkScope(
    auth: McpAuthContext,
    scope: McpScope,
  ): { result: McpToolResult; outcome: McpToolOutcome } | null {
    if (auth.permissions.includes(scope)) return null;

    if (auth.scopes.includes(scope)) {
      // The token carries the scope but the user's role does not allow it:
      // re-authorising cannot help, so no step-up challenge.
      return {
        outcome: 'forbidden',
        result: errorResult(
          'forbidden',
          `your Knecta role does not allow ${scope}`,
        ),
      };
    }

    const appUrl =
      this.configService.get<string>('appUrl') || 'http://localhost:8319';
    const challenge = insufficientScopeChallenge(appUrl, auth.scopes, [scope]);
    return {
      outcome: 'insufficient_scope',
      result: errorResult('insufficient_scope', `needs ${scope}`, {
        'mcp/www_authenticate': [challenge],
      }),
    };
  }

  // ─── list_ontologies ───

  private async listOntologies(args: { includeAll?: boolean }, auth: McpAuthContext) {
    const rows = await this.prisma.ontology.findMany({
      // Switched-off ontologies are never listed, includeAll or not (BM.2)
      where: {
        status: args.includeAll ? { not: 'deleting' } : 'ready',
        dataAgentEnabled: true,
        AND: [this.access.where(toRequestUser(auth.user), 'ontology')],
      },
      orderBy: { name: 'asc' },
      take: 500,
      include: {
        semanticModel: {
          select: { tableCount: true, relationshipCount: true },
        },
      },
    });

    const ontologies = (rows ?? []).map((o: any) => ({
      id: o.id,
      name: o.name,
      description: o.description || '',
      status: String(o.status),
      datasetCount: o.semanticModel?.tableCount ?? 0,
      relationshipCount: o.semanticModel?.relationshipCount ?? 0,
    }));

    const structured = fitArray({ ontologies }, 'ontologies');
    const summary =
      ontologies.length === 0
        ? 'No ontologies are available.'
        : `${ontologies.length} ontolog${ontologies.length === 1 ? 'y' : 'ies'}: ` +
          ontologies
            .slice(0, 20)
            .map((o) => `${o.name} (${o.id})`)
            .join(', ') +
          (ontologies.length > 20 ? ', …' : '');
    return { result: okResult(summary, structured) };
  }

  // ─── get_ontology ───

  /** The ontology a tool was asked for. The caller's access is read again on every call. */
  private async loadReadyOntology(ontologyId: string, auth: McpAuthContext) {
    // One without access and an unknown one take the same path (ACC.7, #1381)
    const level = await this.access.levelOf(toRequestUser(auth.user), 'ontology', ontologyId);
    const ontology = level && (await this.prisma.ontology.findUnique({ where: { id: ontologyId } }));
    // A switched-off ontology answers exactly like an unknown one (BM.2)
    if (!ontology || !isOntologyAvailableForAgent(ontology)) {
      throw new McpToolFailure(
        'not_found',
        'No ontology has this id. Use list_ontologies.',
        'not_found',
      );
    }
    if (ontology.status !== 'ready') {
      throw new McpToolFailure(
        'ontology_not_ready',
        `The ontology is ${ontology.status}, not ready.`,
      );
    }
    return ontology;
  }

  private async getOntology(args: { ontologyId: string }, auth: McpAuthContext) {
    const ontology = await this.loadReadyOntology(args.ontologyId, auth);
    const datasets = await this.neoOntologyService.listDatasets(ontology.id);
    const withYaml = datasets.length
      ? await this.neoOntologyService.getDatasetsByNames(
          ontology.id,
          datasets.map((d) => d.name),
        )
      : [];
    const columnCounts = new Map<string, number>();
    for (const d of withYaml) {
      columnCounts.set(d.name, this.parseFields(d.yaml).length);
    }
    const relationships = await this.neoOntologyService.getAllRelationships(
      ontology.id,
    );
    // Counted in the database: the business layer is never read whole here (#732)
    const overview = await this.businessRead.getConceptOverview(ontology.id);
    const { conceptCount } = overview;
    const domains = [...overview.domains].sort((a, b) => a.localeCompare(b));

    let structured: Record<string, unknown> = {
      id: ontology.id,
      name: ontology.name,
      description: ontology.description || '',
      status: String(ontology.status),
      datasets: datasets.map((d) => ({
        name: d.name,
        description: d.description || '',
        columnCount: columnCounts.get(d.name) ?? 0,
      })),
      relationships: relationships.map((r) => ({
        from: r.fromDataset,
        to: r.toDataset,
        name: r.name || '',
      })),
      conceptCount,
      domains,
    };
    structured = fitArray(structured, 'relationships');
    structured = fitArray(structured, 'datasets');

    const summary = `Ontology ${ontology.name}: ${datasets.length} dataset(s), ${relationships.length} relationship(s), ${conceptCount} concept(s).`;
    return { result: okResult(summary, structured) };
  }

  // ─── list_concepts / get_concept (BO.14, read-only) ───

  private async listConcepts(args: {
    ontologyId: string;
    domain?: string;
    query?: string;
    limit?: number;
    cursor?: string;
  }, auth: McpAuthContext) {
    const ontology = await this.loadReadyOntology(args.ontologyId, auth);
    const offset = args.cursor === undefined ? 0 : decodeCursor(args.cursor);
    if (offset === null) {
      throw new McpToolFailure(
        'invalid_cursor',
        'The cursor is not valid. Use the nextCursor of the previous page, or leave it out.',
      );
    }
    const limit = Math.min(
      args.limit ?? LIST_CONCEPTS_DEFAULT_LIMIT,
      LIST_CONCEPTS_MAX_LIMIT,
    );
    // Filters and pages first: only the concepts of this page are read and described.
    const { total, concepts } = await this.businessRead.listConcepts(ontology.id, {
      domain: args.domain,
      query: args.query,
      offset,
      limit,
    });
    const page = concepts.map(conceptListItem);
    const next = offset + limit < total ? encodeCursor(offset + limit) : null;

    const structured = fitArray(
      { ontologyId: ontology.id, concepts: page, total, nextCursor: next },
      'concepts',
    );
    const shown = (structured.concepts as unknown[]).length;
    const summary =
      total === 0
        ? 'No concepts match.'
        : `${shown} of ${total} concept(s): ` +
          page
            .slice(0, 30)
            .map((c) => c.name)
            .join(', ') +
          (page.length > 30 ? ', …' : '') +
          (next ? ' (more: pass nextCursor)' : '');
    return { result: okResult(summary, structured) };
  }

  private async getConcept(args: { ontologyId: string; name: string }, auth: McpAuthContext) {
    const ontology = await this.loadReadyOntology(args.ontologyId, auth);
    let detail;
    try {
      detail = await this.businessRead.getConcept(ontology.id, args.name);
    } catch (error) {
      if (error instanceof NotFoundException) {
        throw new McpToolFailure(
          'not_found',
          'No concept has this name in the ontology. Use list_concepts.',
          'not_found',
        );
      }
      throw error;
    }
    const structured = conceptOutput(ontology.id, detail);
    const label = detail.displayName ? `${detail.displayName} (${detail.name})` : detail.name;
    const summary =
      `Concept ${label}: ${(structured.attributes as unknown[]).length} attribute(s), ` +
      `${(structured.relationships as unknown[]).length} relationship(s)` +
      (structured.status ? `, status ${String(structured.status)}.` : '.');
    return { result: okResult(summary, structured) };
  }

  // ─── get_dataset_schema ───

  private async getDatasetSchema(args: { ontologyId: string; dataset: string }, auth: McpAuthContext) {
    const ontology = await this.loadReadyOntology(args.ontologyId, auth);
    const [dataset] = await this.neoOntologyService.getDatasetsByNames(
      ontology.id,
      [args.dataset],
    );
    if (!dataset) {
      throw new McpToolFailure(
        'not_found',
        'No dataset has this name in the ontology. Use get_ontology.',
        'not_found',
      );
    }

    // Built field by field from the model: sample values and expressions are
    // never copied out.
    const columns = this.parseFields(dataset.yaml).map((field) => {
      const ctx =
        field.ai_context && typeof field.ai_context === 'object'
          ? (field.ai_context as Record<string, unknown>)
          : {};
      const dataType = knectaValue(field, 'data_type');
      const type =
        typeof dataType === 'string' && dataType
          ? dataType
          : field.dimension?.is_time === true
            ? 'time'
            : 'unknown';
      const nullable =
        typeof ctx.is_nullable === 'boolean'
          ? ctx.is_nullable
          : typeof ctx.nullable === 'boolean'
            ? ctx.nullable
            : null;
      const description =
        typeof field.description === 'string' && field.description
          ? field.description
          : typeof field.label === 'string'
            ? field.label
            : '';
      return { name: String(field.name ?? ''), type, description, nullable };
    });

    const structured = fitArray(
      {
        ontologyId: ontology.id,
        dataset: dataset.name,
        description: dataset.description || '',
        sourceKind: dataset.sourceKind === 'query' ? 'query' : 'table',
        // The tables a query dataset reads; its query is never returned
        ...(dataset.sourceKind === 'query' ? { sourceTables: dataset.sourceTables ?? [] } : {}),
        columns,
      },
      'columns',
    );
    const summary = `Dataset ${dataset.name}: ${columns.length} column(s).`;
    return { result: okResult(summary, structured) };
  }

  private parseFields(datasetYaml: string): ParsedField[] {
    if (!datasetYaml) return [];
    try {
      const parsed = yaml.load(datasetYaml) as { fields?: unknown } | null;
      return Array.isArray(parsed?.fields)
        ? (parsed!.fields as ParsedField[]).filter(
            (f) => f && typeof f === 'object',
          )
        : [];
    } catch {
      return [];
    }
  }

  // ─── ask_question ───

  private async askQuestion(
    args: { ontologyId: string; question: string; mode?: AgentMode; model?: string },
    auth: McpAuthContext,
    extra: McpToolExtra = {},
  ): Promise<{ result: McpToolResult; outcome?: McpToolOutcome }> {
    const { ontologyId, question } = args;
    const deepResearch = args.mode === 'deep_research';
    const { userId } = auth;
    const person = toRequestUser(auth.user);
    const { askQuestionTimeoutSeconds } = await this.mcpSettings.get();

    // The ontology, the model, the budget: all before the chat exists, so a refusal leaves nothing behind
    await this.loadReadyOntology(ontologyId, auth);
    const modelId = args.model === undefined ? undefined : await this.modelIdOf(args.model, person);
    // `executeAgent` does not check again (#991)
    await assertAiBudget({ userId, feature: deepResearch ? 'deep_research' : 'data_agent' });

    const systemSettings = await this.systemSettingsService.getSettings();
    // DRD.2 (#448): a Deep research answer waits as long as its own time budget allows
    const waitSeconds = askQuestionWaitSeconds(
      args.mode,
      askQuestionTimeoutSeconds,
      resolveDataAgentSettings((systemSettings as { dataAgent?: unknown }).dataAgent).research.maxDurationSeconds,
    );

    // The chat records the client it came from (no column: a name prefix)
    const clientLabel = (auth.clientName || 'MCP client').slice(0, 60);
    const chatName = `[${clientLabel}] ${question}`.slice(0, 255);

    const chat = await this.dataAgentService.createChat({ name: chatName, ontologyId }, person);
    const { assistantMessage } = await this.dataAgentService.createMessagePair(chat.id, question, person, {
      mode: args.mode,
      ...(modelId ? { modelId } : {}),
    });
    const claimed = await this.dataAgentService.claimMessage(assistantMessage.id);
    if (!claimed) {
      throw new McpToolFailure('busy', 'The question could not be started. Try again.');
    }
    // As the web stream does: the model stored with the message, checked again (#1393)
    let model: AnswerModel;
    try {
      const choice = await this.dataAgentService.modelForAnswer(person, assistantMessage.id);
      model = await this.agentService.resolveAnswerModel(choice, systemSettings.agentConfigs?.dataAgent);
    } catch (error) {
      await this.dataAgentService.failAnswer(
        assistantMessage.id,
        error instanceof ProviderNotAvailableException ? 'provider_not_available' : 'setup_failed',
      );
      throw error;
    }

    // ── Progress notifications ──
    const progressToken = extra._meta?.progressToken;
    let progress = 0;
    let lastMessage = 'Starting the Data Agent';
    let finished = false;
    const sendProgress = (message: string) => {
      if (finished || progressToken === undefined || !extra.sendNotification) {
        return;
      }
      progress += 1;
      lastMessage = message;
      extra
        .sendNotification({
          method: 'notifications/progress',
          params: { progressToken, progress, message: message.slice(0, 200) },
        })
        .catch(() => undefined);
    };
    sendProgress(lastMessage);
    const heartbeat = setInterval(
      () => sendProgress(lastMessage),
      McpToolsService.progressHeartbeatMs,
    );

    // ── Run the agent; it keeps running after a timeout and finishes the chat ──
    const events: AgentStreamEvent[] = [];
    const agentRun = this.agentService
      .executeAgent(
        chat.id,
        assistantMessage.id,
        question,
        userId,
        (event) => {
          events.push(event);
          if (event.type === 'phase_start') {
            sendProgress(
              typeof event.description === 'string' && event.description
                ? event.description
                : `Working: ${String(event.phase ?? 'agent')}`,
            );
          }
        },
        model,
        // DA4.15: the options argument is passed only for Deep research, so a standard call is unchanged
        ...((deepResearch ? [false, { mode: 'deep_research' }] : []) as [boolean?, { mode: AgentMode }?]),
      )
      .then(() => 'done' as const)
      .catch((error: unknown) => {
        this.logger.error(
          `Data Agent run for MCP chat ${chat.id} failed: ${error instanceof Error ? error.name : 'unknown'}`,
        );
        return 'failed' as const;
      });

    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), waitSeconds * 1000);
    });

    let outcome: 'done' | 'failed' | 'timeout';
    try {
      outcome = await Promise.race([agentRun, timeout]);
    } finally {
      finished = true;
      clearInterval(heartbeat);
      if (timer) clearTimeout(timer);
    }

    if (outcome === 'timeout') {
      const structured = {
        chatId: chat.id,
        answer:
          `The Data Agent is still working on this question. The answer will appear in the Knecta chat "${chatName}" ` +
          `(id ${chat.id}). Tell the user to open it in Knecta, or ask again later.`,
        status: 'partial' as const,
        ...modelOutput(model),
      };
      return {
        result: okResult(`Partial result: the question is still running. ${modelLine(model)}`, structured),
        outcome: 'partial',
      };
    }

    return { result: this.buildAnswer(chat.id, events, outcome, model) };
  }

  /** The id of the model `ask_question` names. Refused with the names this person may use, never guessed. */
  private async modelIdOf(text: string, person: PersonActor): Promise<string> {
    const named = await this.models.named(person, text);
    if ('id' in named) return named.id;
    throw named.problem === 'ambiguous' ? modelAmbiguous(named.names) : modelNotAvailable(named.names);
  }

  private buildAnswer(
    chatId: string,
    events: AgentStreamEvent[],
    outcome: 'done' | 'failed',
    model: AnswerModel,
  ): McpToolResult {
    const completeEvent = events.find((e) => e.type === 'message_complete');
    const errorEvent = events.find((e) => e.type === 'message_error');

    if (errorEvent?.code === 'planning_failed') {
      return errorResult(
        'planning_failed',
        `The Data Agent could not plan an answer, even after a retry. No data was queried. See chat ${chatId} in Knecta.`,
      );
    }
    if (outcome === 'failed' || errorEvent) {
      return errorResult(
        'agent_error',
        `The Data Agent could not answer. See chat ${chatId} in Knecta.`,
      );
    }
    if (!completeEvent) {
      return errorResult('no_answer', `The Data Agent gave no answer (chat ${chatId}).`);
    }

    const metadata = (completeEvent.metadata || {}) as Partial<DataAgentMessageMetadata>;

    // #817: the chat of a question asked here can be opened in Knecta, and its answer stopped there
    if (completeEvent.status === 'cancelled') {
      return errorResult('stopped', `The answer was stopped in Knecta before it was finished. See chat ${chatId} in Knecta.`);
    }

    if (completeEvent.status === 'clarification_needed') {
      const questions = (metadata.clarificationQuestions || []).map((q) => ({
        question: String(q.question ?? ''),
        assumption: String(q.assumption ?? ''),
        // DA4.15: a research clarification lists the readings of the question
        ...(Array.isArray(q.options) && q.options.length
          ? { options: q.options.map((o) => ({ label: String(o.label ?? ''), interpretation: String(o.interpretation ?? '') })) }
          : {}),
      }));
      const answer =
        'The Data Agent needs clarification before answering:\n\n' +
        questions
          .map(
            (q, i) =>
              `${i + 1}. ${q.question}\n` +
              (q.options ? q.options.map((o) => `   - ${o.label}: ${o.interpretation}\n`).join('') : '') +
              `   Default assumption: ${q.assumption}`,
          )
          .join('\n\n') +
        '\n\nAnswer these and ask again with the clarifications.';
      return okResult(`${answer}\n\n${modelLine(model)}`, {
        chatId,
        answer,
        ...modelOutput(model),
        status: 'clarification_needed',
        clarificationQuestions: questions,
        ...(metadata.mode === 'deep_research' ? { mode: 'deep_research' } : {}),
      });
    }

    const charts = (metadata.stepResults || [])
      .filter((r: any) => r && r.chartSpec)
      .map((r: any) => r.chartSpec as Record<string, unknown>);
    // Same caveats as the chat message (repair, verification status, truncation,
    // assumptions). Messages stored before caveats existed fall back to failed checks.
    const caveats = Array.isArray(metadata.caveats)
      ? metadata.caveats.map((c) => String(c))
      : metadata.verificationReport && !metadata.verificationReport.passed
        ? metadata.verificationReport.checks
            .filter((c: any) => !c.passed)
            .map((c: any) => String(c.message))
        : [];

    // The agent answered that the ontology cannot answer the question (no
    // query was run): a normal answer with status cannot_answer. DA3.1 adds
    // the concepts the ontology does not hold, in the user's words.
    const cannotAnswer = metadata.cannotAnswer;
    const structured: Record<string, unknown> = {
      chatId,
      answer: String(completeEvent.content || ''),
      ...modelOutput(model),
      status: cannotAnswer ? 'cannot_answer' : 'complete',
    };
    // BO.13: the reason code, e.g. no_data_yet (the business model defines the concept, but no data is mapped yet)
    if (cannotAnswer && typeof cannotAnswer.reason === 'string' && cannotAnswer.reason) {
      structured.reason = cannotAnswer.reason;
    }
    if (cannotAnswer && Array.isArray(cannotAnswer.missingConcepts) && cannotAnswer.missingConcepts.length > 0) {
      structured.missingConcepts = cannotAnswer.missingConcepts.map((c) => String(c));
    }
    // #855: the query ran, but the data has nothing for the period. Never a zero to read as a result
    const noPeriod = !cannotAnswer && metadata.periodCoverage?.overlap === 'none'
      ? metadata.periodCoverage.filters.find((f) => f.overlap === 'none' && !f.assumed)
      : undefined;
    if (noPeriod) {
      structured.status = 'cannot_answer';
      structured.reason = 'no_data_for_period';
      structured.details = { requested: noPeriod.requested, covered: { dataset: noPeriod.dataset, ...noPeriod.covered } };
    }
    if (charts.length) structured.charts = charts;
    if (metadata.dataLineage) {
      structured.lineage = metadata.dataLineage as unknown as Record<string, unknown>;
    }
    // DA4.4: the evidence receipt (data answers only; absent on clarification and cannot-answer)
    if (metadata.evidence && typeof metadata.evidence === 'object' && !cannotAnswer) {
      structured.evidence = metadata.evidence as unknown as Record<string, unknown>;
    }
    // DA4.22: follow-up questions (data answers only; never written by a model)
    const followUps = Array.isArray(metadata.followUps) && !cannotAnswer
      ? metadata.followUps
          .filter((f: any) => f && typeof f.text === 'string' && ['drill', 'compare', 'detail'].includes(f.kind))
          .slice(0, 3)
          .map((f: any) => ({ text: f.text as string, kind: f.kind as 'drill' | 'compare' | 'detail' }))
      : [];
    if (followUps.length) structured.followUps = followUps;
    if (caveats.length) structured.caveats = caveats;
    // DA4.15: the Deep research report (findings with status and evidence, unanswered parts)
    const report = metadata.mode === 'deep_research' ? metadata.research?.report : undefined;
    if (metadata.mode === 'deep_research') structured.mode = 'deep_research';
    if (report) structured.report = mcpReport(report);
    // DA2.15: the answer's SQL matched a verified query of the ontology
    const verified = metadata.verifiedQueryUsed;
    if (verified && typeof verified.id === 'string') {
      structured.verifiedQueryUsed = { id: verified.id, question: String(verified.question ?? '') };
    }

    this.fitAnswer(structured);

    const text = [
      structured.answer as string,
      caveats.length ? `Caveats: ${caveats.join('; ')}` : '',
      structured.verifiedQueryUsed ? 'Based on a verified query.' : '',
      structured.charts ? JSON.stringify({ charts: structured.charts }) : '',
      structured.lineage ? JSON.stringify({ lineage: structured.lineage }) : '',
      structured.evidence ? JSON.stringify({ evidence: structured.evidence }) : '',
      structured.report ? JSON.stringify({ report: { ...(structured.report as Record<string, unknown>), answer: undefined } }) : '',
      followUps.length ? `Follow-up questions: ${followUps.map((f) => f.text).join(' | ')}` : '',
      modelLine(model),
      `Chat id: ${chatId}`,
    ]
      .filter(Boolean)
      .join('\n\n');

    return {
      content: [{ type: 'text', text: capText(text) }],
      structuredContent: structured,
    };
  }

  /** Keeps the structured answer under the size cap */
  private fitAnswer(structured: Record<string, unknown>): void {
    const size = () => JSON.stringify(structured).length;
    if (size() <= MCP_TEXT_LIMIT) return;
    structured.truncated = true;
    delete structured.charts;
    if (size() <= MCP_TEXT_LIMIT) return;
    // DA4.15: a report's per-finding evidence goes before the message evidence
    const report = structured.report as { findings?: Array<Record<string, unknown>> } | undefined;
    if (report?.findings) for (const f of report.findings) delete f.evidence;
    if (size() <= MCP_TEXT_LIMIT) return;
    delete structured.evidence;
    if (size() <= MCP_TEXT_LIMIT) return;
    delete structured.lineage;
    if (size() <= MCP_TEXT_LIMIT) return;
    const answer = structured.answer as string;
    const overflow = size() - MCP_TEXT_LIMIT;
    structured.answer = capText(answer, Math.max(0, answer.length - overflow - 200));
  }

  private async audit(
    auth: McpAuthContext,
    tool: string,
    outcome: McpToolOutcome,
  ): Promise<void> {
    try {
      await this.prisma.auditEvent.create({
        data: {
          actorUserId: auth.userId,
          action: 'mcp.tool_called',
          targetType: 'mcp_tool',
          targetId: tool,
          meta: { tool, clientId: auth.clientId, outcome },
        },
      });
    } catch {
      this.logger.warn(`Could not write the audit event for MCP tool ${tool}`);
    }
  }
}

/** Which model answers, for the structured result: names only. */
const modelOutput = ({ name, notice }: AnswerModel) => ({
  model: name,
  ...(notice ? { modelNotice: { from: notice.from, to: notice.to } } : {}),
});

const modelLine = ({ name, notice }: AnswerModel) =>
  `Model: ${name}${notice ? ` (${notice.from} is no longer available to the user)` : ''}`;

/**
 * The report of a Deep research answer for `ask_question` (DA4.15): the
 * answer, each finding's statement, status, reason, columns, row count and
 * evidence, the unanswered parts, assumptions and what stopped the run.
 * Never result rows.
 */
export function mcpReport(report: ResearchReport): Record<string, unknown> {
  return {
    answer: String(report.answer ?? ''),
    findings: (report.findings ?? []).map((f) => ({
      id: f.id,
      statement: f.statement,
      status: f.status,
      ...(f.reason ? { reason: f.reason } : {}),
      primary: f.primary === true,
      columns: Array.isArray(f.columns) ? f.columns : [],
      rowCount: typeof f.rowCount === 'number' ? f.rowCount : null,
      ...(f.evidence ? { evidence: f.evidence as unknown as Record<string, unknown> } : {}),
    })),
    unanswered: (report.unanswered ?? []).map((u) => ({ what: String(u.what), reason: String(u.reason) })),
    assumptions: (report.assumptions ?? []).map(String),
    stoppedBy: report.stoppedBy ?? null,
  };
}
