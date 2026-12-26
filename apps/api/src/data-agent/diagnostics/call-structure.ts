import { isRedacted, type DiagnosticCallStructure, type DiagnosticLlmCall, type ReplyShape } from './bundle.types';
import { isHeading, templateLines, templateOf, type TemplateLines, type TemplateName } from './template-lines';

/**
 * What is safe to say about a model call whose prompt or reply level
 * `shareable` removes (DIAG2.2, #544): lengths, roles, the lines proven to be
 * fixed text of the prompt template, and the shape of a structured reply.
 *
 * FAILS CLOSED. Every string of the result comes from code: a line or a
 * heading is written from the template's own set, a reply key and an enum
 * code from the schema below, a role from `ROLES`. Anything not recognised is
 * left out. Never throws: null means the call has its markers only.
 */

const ROLES = new Set(['system', 'human', 'user', 'ai', 'assistant', 'tool', 'function', 'developer']);

const EMPTY_LINES: TemplateLines = { headings: new Set(), instructions: new Set(), replyHeadings: new Set() };

/** A reply schema: what may be said about each key the code asks for. */
type Shape = 'text' | 'boolean' | { enum: readonly string[] } | { list: Shape } | { object: Record<string, Shape> };

/** Structured replies of the hidden calls. A test compares each with the zod schema of its node. */
export const REPLY_SCHEMAS: Partial<Record<TemplateName, Shape>> = {
  // `ReflectOutputSchema` (`research/reflect.node.ts`)
  research_reflect: {
    object: {
      decision: { enum: ['continue', 'add', 'drop', 'stop'] },
      reason: 'text',
      add: {
        list: { object: { text: 'text', purpose: 'text', dependsOn: { list: 'text' }, concepts: { list: 'text' }, substitutesFor: 'text', measure: 'text' } },
      },
      drop: { list: 'text' },
      // #1140: only that a sub-question was restated, never its id or text
      restate: { list: { object: { id: 'text', text: 'text' } } },
    },
  },
};

/** Most list items described one by one. */
const MAX_ITEMS = 20;

/** The shape of a value under its schema; undefined when the value does not have it. */
function shapeOf(value: unknown, schema: Shape): ReplyShape | undefined {
  if (schema === 'text') return typeof value === 'string' ? 'text' : undefined;
  if (schema === 'boolean') return typeof value === 'boolean' ? value : undefined;
  if ('enum' in schema) return schema.enum.find((code) => code === value);
  if ('list' in schema) {
    if (!Array.isArray(value)) return undefined;
    // A list of texts is its length; a list of objects also says which keys each has
    const items = typeof schema.list === 'object' ? value.slice(0, MAX_ITEMS).map((v) => shapeOf(v, schema.list)) : [];
    return { count: value.length, items: items.filter((v): v is ReplyShape => v !== undefined) };
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const out: { [key: string]: ReplyShape } = {};
  for (const [key, child] of Object.entries(schema.object)) {
    if (!Object.prototype.hasOwnProperty.call(value, key)) continue;
    const shape = shapeOf((value as Record<string, unknown>)[key], child);
    if (shape !== undefined) out[key] = shape;
  }
  return out;
}

function parseJson(text: string): unknown {
  const t = text.trim();
  if (!t.startsWith('{') && !t.startsWith('[')) return undefined;
  try {
    return JSON.parse(t);
  } catch {
    return undefined;
  }
}

const textOf = (value: unknown): string => (typeof value === 'string' ? value : '');

/** The lines of `text` that are in `fixed`, in order, each once. */
function linesIn(text: string, fixed: ReadonlySet<string>): string[] {
  if (fixed.size === 0) return [];
  const out = new Set<string>();
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (fixed.has(line)) out.add(line);
  }
  return [...out];
}

/** How many acceptance checks the verifier prompt lists: the numbered lines of its own section. */
function requestedChecks(prompt: string): number {
  const lines = prompt.split('\n');
  const from = lines.indexOf('## Acceptance Checks');
  if (from < 0) return 0;
  let count = 0;
  for (const line of lines.slice(from + 1)) {
    if (isHeading(line)) break;
    // The template numbers them from 1 without a gap
    if (line.startsWith(`${count + 1}. `)) count++;
  }
  return count;
}

/** Outcomes of a check: the codes of `CodeCheckOutcome` and the verdict of a check without one. */
export const CHECK_OUTCOMES: ReadonlySet<string> = new Set(['ok', 'finding', 'failed', 'not_applicable', 'inconclusive', 'passed', 'not_checked']);

/** `checkResults`: name (a code, or the placeholder of a model-named check) and outcome, already safe to show. */
export function describeCall(
  call: DiagnosticLlmCall,
  checkResults: ReadonlyArray<{ name: string; outcome: string | null }> = [],
): DiagnosticCallStructure | null {
  try {
    const template = templateOf(call.phase, call.purpose);
    let fixed = EMPTY_LINES;
    try {
      if (template) fixed = templateLines(template);
    } catch {
      // Without the template's lines the structure has lengths and roles only
    }
    const messages = call.promptMessages.map((m) => {
      const content = textOf(m.content);
      return {
        role: ROLES.has(m.role) ? m.role : 'unknown',
        chars: content.length,
        headings: linesIn(content, fixed.headings),
        instructions: linesIn(content, fixed.instructions),
      };
    });
    const reply = textOf(call.responseContent);
    // A structured call can answer through its tool call, with no reply text
    const args = call.toolCalls.map((t) => (isRedacted(t.args) ? '' : t.args)).find((a) => a.length > 0) ?? '';
    const json = parseJson(reply.trim() ? reply : args);
    const schema = template ? REPLY_SCHEMAS[template] : undefined;
    return {
      template,
      promptChars: messages.reduce((sum, m) => sum + m.chars, 0),
      replyChars: reply.length,
      messages,
      reply: {
        format: json !== undefined ? 'json' : reply.trim() ? 'text' : 'empty',
        headings: linesIn(reply, fixed.replyHeadings),
        shape: json !== undefined && schema ? (shapeOf(json, schema) ?? null) : null,
      },
      checks:
        template === 'verifier'
          ? {
              requested: requestedChecks(call.promptMessages.map((m) => textOf(m.content)).join('\n')),
              results: checkResults.map((c) => ({
                name: c.name,
                outcome: c.outcome !== null && CHECK_OUTCOMES.has(c.outcome) ? c.outcome : null,
              })),
            }
          : null,
    };
  } catch {
    return null;
  }
}
