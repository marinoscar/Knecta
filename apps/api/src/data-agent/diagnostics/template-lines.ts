import { buildAnswerRewritePrompt } from '../agent/prompts/answer-rewrite.prompt';
import { buildEmptyResultRepairPrompt } from '../agent/prompts/empty-result.prompt';
import { buildExecutorRepairPrompt, buildPythonGenerationPrompt } from '../agent/prompts/executor.prompt';
import { buildConversationalPrompt, buildExplainerPrompt } from '../agent/prompts/explainer.prompt';
import { buildVerifierPrompt } from '../agent/prompts/verifier.prompt';
import { buildCombinePrompt } from '../agent/research/combine';
import { buildReflectPrompt } from '../agent/research/prompts/reflect.prompt';
import { buildOutsideContextPrompt, buildReportPrompt, REPORT_HEADINGS } from '../agent/research/prompts/report.prompt';
import { buildInformationPrompt } from '../agent/utils/information';

/**
 * The fixed text of the prompt templates whose prompts level `shareable`
 * removes (DIAG2.2, #544). No prompt changes: each builder is rendered with
 * sentinel inputs, once, and only the lines without a sentinel are kept. A
 * line of a stored prompt is fixed text when it equals one of them.
 *
 * What the nodes write around the builders (a system message, a closing
 * request) is listed in `NODE_MESSAGES`; a test checks that each text stands
 * in the source of its node.
 */

/** In every sentinel, so a line that holds an input can be told. */
const MARK = 'zqxsentinelzqx';
const s = (name: string): string => `${MARK}${name}`;
/** Sentinel for a numeric input: long enough not to stand in a template. */
const NUM = 987123654;
const isInput = (line: string): boolean => line.includes(MARK) || line.includes(String(NUM));

/** Text the nodes send next to a built prompt, per template. */
export const NODE_MESSAGES = {
  python: 'You are a Python code generator. Output ONLY executable Python code. No markdown fences, no explanation.',
  verifier: 'You are a Python code generator. Output ONLY executable Python code. No markdown fences. The code must print a JSON object as its last output line.',
  sqlRepair: 'You are a SQL repair expert. Fix the broken SQL query and return ONLY the corrected SQL.',
  emptyResultRepair: 'You are a SQL repair expert. Change only the literal values you are told to change and return ONLY the SQL.',
  reflect: 'Decide what the research does next.',
  outsideContext: 'Give the outside context.',
  combineRepair: 'Return the corrected statement only, in a ```sql block.',
  simpleRepairIntro: 'The query was rejected by these checks:',
  simpleRepairOutro:
    'Return the corrected query for the same question. Fix every violation; join only through declared relationships, ' +
    'use only columns from the schemas, and report datasetsUsed, relationshipsUsed and measureDatasets exactly.',
} as const;

const plan: any = { intent: s('intent'), grain: s('grain'), acceptanceChecks: [s('check')] };
const data: any = { columns: [s('column')], rows: [[s('cell')]], rowCount: NUM, truncated: true };
const stepResult: any = {
  stepId: NUM,
  description: s('description'),
  strategy: s('strategy'),
  error: s('error'),
  sqlResult: { rowCount: NUM, columns: [s('column')], data: s('rows'), truncated: true },
  pythonResult: { stdout: s('stdout'), charts: [s('chart')] },
  chartSpec: { type: s('chartType'), title: s('title') },
};
const report = (status: string): any => ({
  status,
  passed: status === 'passed',
  diagnosis: s('diagnosis'),
  checks: [{ name: s('check'), passed: false, message: s('message') }],
});
const preferences = [{ key: s('key'), value: s('value') }];
const brief: any = {
  interpretation: s('interpretation'),
  population: s('population'),
  timeScope: s('timeScope'),
  concepts: [{ name: s('concept'), role: s('role'), status: s('status') }],
  noData: [s('noData')],
};
const pack: any = {
  modelContext: s('model'),
  datasets: [{ name: s('dataset'), description: s('description'), source: s('source'), yaml: '', role: s('role'), reasons: ['retrieved'] }],
  metrics: [],
  relationships: [],
  fieldValues: [],
  warnings: [],
};

interface Template {
  /** Every branch of the template that adds fixed text. */
  render: () => string[];
  /** Headings the template asks the reply for. */
  replyHeadings?: readonly string[];
}

const TEMPLATES = {
  verifier: {
    render: () => [
      NODE_MESSAGES.verifier,
      buildVerifierPrompt(plan, [stepResult], true, { resultFiles: { [NUM]: s('file') }, codeCheckSummary: [s('summary')] }),
      buildVerifierPrompt(plan, [stepResult], false, { acceptanceChecks: [] }),
    ],
  },
  sql_repair: {
    render: () => [NODE_MESSAGES.sqlRepair, buildExecutorRepairPrompt(s('step'), s('sql'), s('error'), s('dialect'), s('schemas'), s('names'))],
  },
  simple_query_repair: {
    render: () => [NODE_MESSAGES.simpleRepairIntro, NODE_MESSAGES.simpleRepairOutro],
  },
  empty_result_repair: {
    render: () => [NODE_MESSAGES.emptyResultRepair, buildEmptyResultRepairPrompt(s('sql'), [{ condition: s('condition'), column: s('column') }], s('dialect'))],
  },
  python: {
    render: () => [
      NODE_MESSAGES.python,
      buildPythonGenerationPrompt(s('step'), s('strategy'), s('data'), s('prior'), s('schemas'), true),
      buildPythonGenerationPrompt(s('step'), s('strategy'), null, ''),
    ],
  },
  explainer: {
    render: () => [
      ...['passed', 'skipped'].map((status) =>
        buildExplainerPrompt(s('question'), plan, [stepResult], report(status), s('context'), preferences, true, [s('caveat')], [
          { name: s('metric'), expression: s('expression'), usage: 'verbatim' },
        ]),
      ),
      buildExplainerPrompt(s('question'), plan, [stepResult], null, ''),
    ],
  },
  conversational: {
    render: () => [
      buildConversationalPrompt(
        s('question'),
        plan,
        s('context'),
        [{ name: s('dataset'), description: s('description'), source: s('source'), yaml: '' }],
        preferences,
        true,
      ),
      buildConversationalPrompt(s('question'), plan, ''),
    ],
  },
  information: {
    render: () => [
      buildInformationPrompt({ userQuestion: s('question'), pack, conversationContext: s('context') } as any),
      buildInformationPrompt({ userQuestion: s('question'), pack: null, conversationContext: '' } as any),
    ],
  },
  answer_rewrite: {
    render: () => [buildAnswerRewritePrompt(s('question'), plan, [{ stepId: NUM, description: s('description'), data }], [s('caveat')])],
  },
  research_reflect: {
    render: () => [
      NODE_MESSAGES.reflect,
      buildReflectPrompt({
        brief,
        findings: [{ subQuestionId: s('id'), text: s('text'), outcome: s('outcome') as any, rowCount: NUM, reason: s('reason') }],
        pending: [{ id: s('id'), text: s('text'), dependsOn: [s('dependency')] }],
        latest: [{ subQuestionId: s('id'), columns: [s('column')], rows: [[s('cell')]], rowCount: NUM }],
        remainingSubQuestions: NUM,
      }),
    ],
  },
  research_report: {
    render: () => {
      const input: any = {
        question: s('question'),
        brief,
        findings: [
          {
            id: s('finding'),
            subQuestionId: s('id'),
            text: s('text'),
            purpose: s('purpose'),
            status: 'inconclusive',
            reason: s('reason'),
            columns: [s('column')],
            rowCount: NUM,
            slots: null,
            caveats: [s('caveat')],
          },
        ],
        unanswered: [{ what: s('what'), reason: s('reason') }],
        assumptions: [s('assumption')],
        caveats: [s('caveat')],
        definitions: [{ name: s('name'), text: s('text'), source: 'business model', kind: 'concept' }],
        stoppedLine: s('stopped'),
      };
      return [buildReportPrompt(input, true), buildReportPrompt({ ...input, stoppedLine: null })];
    },
    replyHeadings: Object.values(REPORT_HEADINGS),
  },
  research_outside_context: {
    render: () => [NODE_MESSAGES.outsideContext, buildOutsideContextPrompt(s('question'), s('interpretation'))],
  },
  research_combine: {
    render: () => [
      NODE_MESSAGES.combineRepair,
      buildCombinePrompt([{ name: s('table'), text: s('text'), columns: [{ name: s('column'), type: s('type') }], data }]),
    ],
  },
} satisfies Record<string, Template>;

export type TemplateName = keyof typeof TEMPLATES;
export const TEMPLATE_NAMES = Object.keys(TEMPLATES) as TemplateName[];

/** The template of a call, from its phase and purpose; null when no template is known. */
export function templateOf(phase: string, purpose: string | null): TemplateName | null {
  const p = purpose ?? '';
  switch (phase) {
    case 'verifier':
      return p === 'verification_code' ? 'verifier' : null;
    case 'executor':
      if (/^sql_repair_step_\d+$/.test(p)) return 'sql_repair';
      if (/^python_gen_step_\d+$/.test(p)) return 'python';
      return p === 'empty_result_repair' ? 'empty_result_repair' : null;
    case 'validate':
      return p === 'simple_query_repair' ? 'simple_query_repair' : null;
    case 'explainer':
      if (p === 'narrative') return 'explainer';
      if (p === 'narrative_rewrite') return 'answer_rewrite';
      if (p === 'conversational_narrative') return 'conversational';
      return p === 'information_narrative' ? 'information' : null;
    case 'research_reflect':
      return p === 'research_reflect' || p === 'research_reflect_retry' ? 'research_reflect' : null;
    case 'research_report':
      return p === 'research_report' || p === 'research_report_rewrite' ? 'research_report' : null;
    case 'research_outside_context':
      return p === 'research_outside_context' ? 'research_outside_context' : null;
    case 'research_combine':
      return p === 'research_combine' || p === 'research_combine_repair' ? 'research_combine' : null;
    default:
      return null;
  }
}

export interface TemplateLines {
  headings: ReadonlySet<string>;
  instructions: ReadonlySet<string>;
  replyHeadings: ReadonlySet<string>;
}

const HEADING = /^#{1,6} \S/;
export const isHeading = (line: string): boolean => HEADING.test(line);

/**
 * A line long enough that data cannot plausibly equal it: at least four words
 * and 20 characters, and not a row of a table.
 */
export function isDistinctive(line: string): boolean {
  return line.length >= 20 && (line.match(/\p{L}{2,}/gu) ?? []).length >= 4 && !line.startsWith('|') && !line.includes(' | ');
}

const cache = new Map<TemplateName, TemplateLines>();

/** The fixed lines of a template, computed once. */
export function templateLines(name: TemplateName): TemplateLines {
  const known = cache.get(name);
  if (known) return known;
  const template: Template = TEMPLATES[name];
  const headings = new Set<string>();
  const instructions = new Set<string>();
  for (const line of template.render().join('\n').split('\n').map((l) => l.trim())) {
    if (!line || isInput(line)) continue;
    if (isHeading(line)) headings.add(line);
    else if (isDistinctive(line)) instructions.add(line);
  }
  const lines = { headings, instructions, replyHeadings: new Set((template.replyHeadings ?? []).map((h) => `## ${h}`)) };
  cache.set(name, lines);
  return lines;
}
