/**
 * Business-first safety net (BF.0, #1227): the MCP tool `ask_question`, one
 * answer and one refusal. The real tool service over the real agent service:
 * the tool result, and with it everything the run itself captures. What is
 * protected, what is compared and the rule that NO ISSUE OF EPIC #1226 MAY
 * WRITE THESE SNAPSHOTS AGAIN are in the header of
 * `business-first-unchanged.spec.ts`.
 */
import { openAccess } from '../../../../test/helpers/open-access';
import { McpToolsService } from '../../../mcp/mcp-tools.service';
import { makeMcpAuth } from '../../../../test/helpers/mcp-test-utils';
import { FIXTURE_MODEL, ONTOLOGY_ID, settingsOf, shop, silenceAndFix, wire, type Case } from './business-first-unchanged.fixture';
import { ENVIRONMENT_CHOICE, fixedModelChoice } from '../../../../test/helpers/model-choice';

silenceAndFix();

const SQL =
  'SELECT r.region_name, SUM(o.amount) AS revenue FROM public.orders o JOIN public.customers c ON o.customer_id = c.id JOIN public.regions r ON c.region_id = r.id GROUP BY r.region_name';

const concept = (phrase: string, kind: string, mappedTo: string | null) => ({ phrase, kind, mappedTo, derivedFrom: [] });

const route = (requiredConcepts: unknown[]) => ({
  route: 'simple',
  intent: 'Revenue by region',
  ambiguities: [],
  confidenceLevel: 'high',
  clarificationQuestions: [],
  followUpOf: null,
  requiredConcepts,
  query: {
    sql: SQL,
    description: 'Revenue by region',
    assumptions: [],
    timeWindow: null,
    filters: [],
    relationshipsUsed: ['orders_customers', 'customers_regions'],
    datasetsUsed: ['orders', 'customers', 'regions'],
    measureDatasets: ['orders'],
    groupByColumns: ['region_name'],
    reconcileSql: null,
    chart: null,
    expectedColumns: ['region_name', 'revenue'],
  },
});

const ask = (question: string, requiredConcepts: unknown[]): Case => ({
  world: shop,
  question,
  script: { structured: { route_question: [route(requiredConcepts)] } },
});

const CASES: Array<[string, Case]> = [
  [
    '14a. ask_question: an answer',
    ask('What is the revenue of clients by region?', [concept('revenue', 'measure', 'revenue'), concept('clients', 'entity', 'customers')]),
  ],
  [
    '14b. ask_question: a refusal',
    ask('What is the revenue by supplier?', [concept('revenue', 'measure', 'revenue'), concept('supplier', 'entity', null)]),
  ],
];

async function askThroughMcp(spec: Case, coverage: boolean) {
  const w = wire(spec, coverage);
  // The events the agent streams to the tool are captured on the way
  const execute = w.service.executeAgent.bind(w.service);
  w.service.executeAgent = ((chatId, messageId, question, userId, onEvent, ...rest) =>
    execute(chatId, messageId, question, userId, (e) => {
      w.events.push(e);
      onEvent(e);
    }, ...rest)) as typeof w.service.executeAgent;

  w.service.resolveAnswerModel = async () => FIXTURE_MODEL;
  w.dataAgentService.modelForAnswer = async () => ENVIRONMENT_CHOICE;

  const tools = new McpToolsService(
    w.prisma as any,
    {} as any,
    w.dataAgentService,
    w.service,
    fixedModelChoice(),
    { getSettings: async () => ({ agentConfigs: {}, ...settingsOf(coverage) }) } as any,
    { get: async () => ({ askQuestionTimeoutSeconds: 30 }) } as any,
    { toolCalled: () => undefined } as any,
    { get: () => 'https://knecta.example.com' } as any,
    { getConceptOverview: async () => ({ conceptCount: 0, domains: [] }) } as any,
    openAccess(w.prisma),
  );
  const handlers: Record<string, (args: any, extra?: any) => Promise<any>> = {};
  tools.register({ registerTool: (name: string, _c: unknown, cb: any) => void (handlers[name] = cb) } as any, makeMcpAuth());

  const result = await handlers.ask_question({ ontologyId: ONTOLOGY_ID, question: spec.question }, {});
  return { result, audit: w.prisma.auditEvent.create.mock.calls, ...w.captured() };
}

describe.each([
  ['default settings', true],
  ['concept coverage off', false],
])('business-first safety net, MCP: %s', (_label, coverage) => {
  it.each(CASES)('%s', async (_name, spec) => {
    expect(await askThroughMcp(spec, coverage)).toMatchSnapshot();
  });
});
