/**
 * Every structured-output schema can be turned into an OpenAI response format
 * (#946). The OpenAI client refuses some Zod schemas before it sends the
 * request (`.optional()` without `.nullable()`), and a step that catches the
 * error then works on unchecked plain text for good.
 *
 * The second part reads the source, so that a new schema cannot miss the first.
 */
import * as fs from 'fs';
import * as path from 'path';
import * as ts from 'typescript';
import type { ZodTypeAny } from 'zod';
import { structuredReplySchema } from '../../src/llm/provider-test';
import { SuggestConceptDomainsOutputSchema } from '../../src/ontologies/business/domain-suggestion';
import { RelationshipSelectionSchema } from '../../src/semantic-models/agent/relationships/relationship-proposals';
import { CrossSourceSelectionSchema } from '../../src/semantic-models/agent/relationships/cross-source/selection';
import { ProposeMetricsOutputSchema } from '../../src/semantic-models/agent/metrics/propose-metrics-output';
import { RepairMetricsOutputSchema } from '../../src/semantic-models/agent/metrics/repair-metrics';
import { DescribeOutputSchema } from '../../src/semantic-models/agent/describe/describe-output';
import { RepairOutputSchema } from '../../src/semantic-models/agent/verify/repair-edits';
import { ReviewerOutputSchema } from '../../src/semantic-models/agent/verify/verify-findings';
import { SuggestDomainsOutputSchema } from '../../src/semantic-models/domains/suggest-domains-output';
import { BulkSynonymOutputSchema, SuggestionOutputSchema } from '../../src/semantic-models/suggestions/suggestion-output';
import { DraftRelationshipsOutputSchema } from '../../src/semantic-models/drafts/relationship-draft';
import { DraftMetricsOutputSchema } from '../../src/semantic-models/drafts/metric-draft';
import { QueryDraftOutputSchema } from '../../src/semantic-models/dataset-queries/dataset-query-draft.types';
import { QuerySpecSchema } from '../../src/data-agent/agent/nodes/sql-builder.node';
import { RouterQuerySchema, routerOutputSchemaFor } from '../../src/data-agent/agent/nodes/router.node';
import { planOutputSchemaFor } from '../../src/data-agent/agent/nodes/planner.node';
import { ReflectOutputSchema } from '../../src/data-agent/agent/research/reflect.node';
import { BusinessQuestionSchema } from '../../src/data-agent/agent/business-only/schema';
import { ResearchBriefOutputSchema } from '../../src/data-agent/agent/research/scope.node';

// The conversion `@langchain/openai` runs on a Zod schema; the package does not export it.
const { interopZodResponseFormat } = require(
  path.join(path.dirname(require.resolve('@langchain/openai')), 'utils', 'output.cjs'),
) as { interopZodResponseFormat: (schema: ZodTypeAny, name: string) => { json_schema: { schema: unknown } } };

/** By the name the source gives the schema at its call. */
const SCHEMAS: Record<string, ZodTypeAny> = {
  structuredReplySchema,
  SuggestConceptDomainsOutputSchema,
  RelationshipSelectionSchema,
  CrossSourceSelectionSchema,
  ProposeMetricsOutputSchema,
  RepairMetricsOutputSchema,
  DescribeOutputSchema,
  RepairOutputSchema,
  ReviewerOutputSchema,
  SuggestDomainsOutputSchema,
  SuggestionOutputSchema,
  BulkSynonymOutputSchema,
  DraftRelationshipsOutputSchema,
  DraftMetricsOutputSchema,
  QueryDraftOutputSchema,
  QuerySpecSchema,
  RouterQuerySchema,
  ReflectOutputSchema,
  ResearchBriefOutputSchema,
  BusinessQuestionSchema,
};

/** Schemas built per call from the guard switches: every combination is converted. */
const FACTORIES = { routerOutputSchemaFor, planOutputSchemaFor };

const GUARDS = [false, true].flatMap((conceptCoverage) =>
  [false, true].flatMap((requirementsCheck) =>
    [false, true].map((information) => ({ conceptCoverage, requirementsCheck, information })),
  ),
);

const CASES: [string, ZodTypeAny][] = [
  ...Object.entries(SCHEMAS),
  ...Object.entries(FACTORIES).flatMap(([name, build]) =>
    GUARDS.map((guards): [string, ZodTypeAny] => {
      const on = Object.entries(guards).filter(([, value]) => value).map(([key]) => key);
      return [`${name}(${on.join(', ')})`, build(guards)];
    }),
  ),
];

/** Keys of these hold names chosen by us, not JSON Schema keywords. */
const NAME_MAPS = new Set(['properties', '$defs', 'definitions']);

/** Pointers to every `not` and `default` keyword of a JSON Schema. */
function refusedKeywords(node: unknown, pointer = ''): string[] {
  if (Array.isArray(node)) return node.flatMap((item, i) => refusedKeywords(item, `${pointer}/${i}`));
  if (!node || typeof node !== 'object') return [];
  return Object.entries(node).flatMap(([key, value]) => {
    const at = `${pointer}/${key}`;
    if (key === 'not' || key === 'default') return [at];
    if (NAME_MAPS.has(key)) return Object.entries(value as object).flatMap(([name, sub]) => refusedKeywords(sub, `${at}/${name}`));
    return refusedKeywords(value, at);
  });
}

describe('structured-output schemas convert for OpenAI', () => {
  it.each(CASES)('%s', (_name, schema) => {
    const { json_schema } = interopZodResponseFormat(schema, 'answer');

    expect(refusedKeywords(json_schema.schema)).toEqual([]);
  });

  it('tells a keyword from a property of the same name', () => {
    expect(refusedKeywords({ properties: { not: { type: 'string' }, default: { type: 'string' } } })).toEqual([]);
    expect(refusedKeywords({ properties: { a: { not: {} } }, anyOf: [{ default: 1 }] })).toEqual([
      '/properties/a/not',
      '/anyOf/0/default',
    ]);
  });
});

// ─── No schema outside the list ──────────────────────────────────────────────

const SRC = path.join(__dirname, '../../src');

/** Where each function takes its schema. */
const SCHEMA_ARGUMENT: Record<string, number> = { withStructuredOutput: 0, invokeStructured: 1, tracedStructuredCall: 2 };

/** Calls that only hand on a schema of their caller, which is scanned itself. */
const HANDS_ON: Record<string, string[]> = {
  'llm/anthropic-chat.ts': ['schema'],
  'llm/openai-chat-factory.ts': ['schema'],
  'semantic-models/agent/nodes/verify-model.ts': ['schema'],
  'semantic-models/utils/traced-structured-call.ts': ['schema', '...args'],
};

/** Calls whose schema is a variable: every `...Schema` name in the file must be listed. */
const CHOSEN_IN_FILE = ['semantic-models/drafts/drafts.service.ts', 'semantic-models/suggestions/suggestions.service.ts'];

/** Another name a file gives a listed schema. */
const ALIASES: Record<string, string> = { RelationshipOutputSchema: 'RelationshipSelectionSchema' };

const HOW_TO_FIX =
  'Add the schema to SCHEMAS (or FACTORIES) in apps/api/test/architecture/structured-output-schemas.spec.ts, ' +
  'under the name used at the call, so it is converted for OpenAI. A field that may be missing uses nullAsDefault.';

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : sourceFiles(full);
    return full.endsWith('.ts') && !full.endsWith('.spec.ts') ? [full] : [];
  });
}

/** How a call names its schema: `Name`, the factory of `factory(...)`, or `...args`. */
function schemaName(call: ts.CallExpression, callee: string): string {
  let node: ts.Node | undefined = call.arguments[SCHEMA_ARGUMENT[callee]];
  if (node && ts.isObjectLiteralExpression(node)) {
    const property = node.properties.find((p) => p.name?.getText() === 'schema');
    node = property && ts.isPropertyAssignment(property) ? property.initializer : property?.name;
  }
  if (!node) return call.arguments.map((a) => a.getText()).join(', ');
  return ts.isCallExpression(node) ? node.expression.getText() : node.getText();
}

function structuredCalls(file: string): string[] {
  const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  const names: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node)) {
      const target = node.expression;
      const callee = ts.isPropertyAccessExpression(target) ? target.name.text : target.getText();
      if (Object.prototype.hasOwnProperty.call(SCHEMA_ARGUMENT, callee)) names.push(schemaName(node, callee));
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return names;
}

describe('every structured-output schema is in the list', () => {
  const listed = (name: string) => {
    const known = ALIASES[name] ?? name;
    return Object.prototype.hasOwnProperty.call(SCHEMAS, known) || Object.prototype.hasOwnProperty.call(FACTORIES, known);
  };

  const calls = sourceFiles(SRC)
    .map((full) => ({ full, file: path.relative(SRC, full).split(path.sep).join('/') }))
    .flatMap(({ full, file }) => structuredCalls(full).map((name) => ({ file, name })));

  it('finds the calls', () => {
    expect(calls.length).toBeGreaterThanOrEqual(15);
  });

  it('knows the schema of every call', () => {
    const unknown = calls
      .filter(({ file, name }) => !HANDS_ON[file]?.includes(name))
      .filter(({ file, name }) => !(CHOSEN_IN_FILE.includes(file) && name === 'schema'))
      .filter(({ name }) => !listed(name))
      .map(({ file, name }) => `${file}: ${name}. ${HOW_TO_FIX}`);

    expect(unknown).toEqual([]);
  });

  it('knows every schema of a file that picks one in a variable', () => {
    const unknown = CHOSEN_IN_FILE.flatMap((file) => {
      const text = fs.readFileSync(path.join(SRC, file), 'utf8');
      return [...new Set(text.match(/\b[A-Z]\w*Schema\b/g) ?? [])]
        .filter((name) => !listed(name))
        .map((name) => `${file}: ${name}. ${HOW_TO_FIX}`);
    });

    expect(unknown).toEqual([]);
  });
});
